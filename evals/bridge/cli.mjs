// X1: one receiver call through a stripped CLI. Fable runs through the desktop app's
// Claude Code (2.1.290 or newer is needed for claude-fable-5-2); every source of extra
// context is turned off, because an unstripped call loaded 662k tokens of tools and was
// billed $10.59 at list price. Astra runs through codex exec with user config and rules
// ignored, in an empty read-only folder. Each CLI's fixed overhead is measured with
// empty calls and subtracted (docs/evals/X1.md, "X1: metrics"). Nothing runs on import.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../handoff/agents.mjs';
import { terminalLine } from './safe.mjs';

export const DEFAULT_CLAUDE = process.env.BRIDGE_CLAUDE ??
  'C:/Users/Asus/AppData/Local/Claude-Data/claude_pzs8sxrjxfjjc/claude-code/2.1.330/9424831ad51c/claude.exe';

/** A subscription limit notice in place of an answer ("You've hit your 5-hour limit"). */
// Only the notice itself: a real answer can contain "rate limit" (a setting in the logs).
export const LIMIT_REPLY = /^\s*You[’']ve hit your [\w -]*limit/i;

let scratch;
function workDir() {
  if (!scratch) {
    scratch = mkdtempSync(join(tmpdir(), 'bridge-'));
    writeFileSync(join(scratch, 'empty-mcp.json'), '{"mcpServers":{}}');
  }
  return scratch;
}

export function claudeArgs({ model = 'claude-fable-5-2', system, maxUsd, effort = 'low', mcpConfig }) {
  return ['-p', '--model', model, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
    '--mcp-config', mcpConfig, '--setting-sources', '', '--disable-slash-commands', '--no-chrome',
    '--no-session-persistence', '--effort', effort, '--max-budget-usd', String(maxUsd), '--system-prompt', system];
}

export function codexArgs({ model = 'gpt-6.2-astra', effort = 'low', cwd }) {
  return ['exec', '-m', model, '--sandbox', 'read-only', '--skip-git-repo-check', '--ignore-user-config',
    '--ignore-rules', '--ephemeral', '--json', '-C', cwd, '-c', `model_reasoning_effort=${effort}`, '-'];
}

/** Claude's --output-format json: one result object. */
export function parseClaude(stdout) {
  let result;
  try { result = JSON.parse(stdout); } catch { result = undefined; }
  const usage = result?.usage ?? {};
  return {
    reply: String(result?.result ?? ''),
    ok: Boolean(result) && !result.is_error,
    error: result?.is_error ? String(result.result ?? result.subtype ?? 'error').slice(0, 300) : (result ? null : 'unparseable CLI output'),
    input: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    cached: usage.cache_read_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cliCostUsd: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
    apiMs: result?.duration_api_ms ?? null,
  };
}

/** codex exec --json events: the last agent message, usage summed over turns. */
export function parseCodex(stdout) {
  let reply = '';
  let error = null;
  const tokens = { input: 0, cached: 0, output: 0 };
  let tools = 0;
  let completed = false;
  for (const line of String(stdout).split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type === 'item.completed' && event.item?.type === 'agent_message') reply = String(event.item.text ?? '');
    if (event?.type === 'item.started' && event.item && !['agent_message', 'reasoning'].includes(event.item.type)) tools += 1;
    if (event?.type === 'turn.completed') {
      completed = true;
      const u = event.usage ?? {};
      tokens.input += u.input_tokens ?? 0;
      tokens.cached += u.cached_input_tokens ?? 0;
      tokens.output += (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0);
    }
    if (event?.type === 'error' || event?.type === 'turn.failed') error = String(event.message ?? event.error?.message ?? 'error').slice(0, 300);
  }
  return { reply, ok: completed && !error, error: error ?? (completed ? null : 'no completed turn'), ...tokens,
    cliCostUsd: null, apiMs: null, tools };
}

/**
 * One call. receiver 'fable' | 'astra'. system: the instructions; message: the user turn.
 * cli: { fable: {command, prefix, shell}, astra: {...} } (the fake CLI in tests).
 * Returns the parsed call plus { ms, infra } where infra marks an infrastructure failure.
 */
export async function call(receiver, { system, message, maxUsd = 2, timeoutMs = 600000, cli } = {}) {
  const dir = workDir();
  if (receiver === 'fable') {
    const tool = cli?.fable ?? { command: DEFAULT_CLAUDE, prefix: [], shell: false };
    const res = await run(tool, claudeArgs({ system, maxUsd, mcpConfig: join(dir, 'empty-mcp.json') }),
      { cwd: dir, input: message, timeoutMs });
    const parsed = parseClaude(res.stdout);
    return { ...parsed, ...failure(parsed, res) };
  }
  const tool = cli?.astra ?? { command: 'codex', prefix: [], shell: process.platform === 'win32' };
  // Codex has no system-prompt flag: the instructions lead the message.
  const res = await run(tool, codexArgs({ cwd: dir }), { cwd: dir, input: `${system}\n\n${message}`, timeoutMs });
  const parsed = parseCodex(res.stdout);
  return { ...parsed, ...failure(parsed, res) };
}

/**
 * { ok, ms, infra } for one call. Any call that did not complete is an infrastructure failure, never
 * an answer to grade: a timeout, a provider error, an empty or unparseable output, and a limit notice
 * in place of the reply. A limit notice keeps the "infra: " prefix the runners stop on.
 */
export function failure(parsed, res) {
  const limit = [parsed.reply, parsed.error ?? ''].find(text => LIMIT_REPLY.test(text));
  let infra = null;
  if (res.timedOut) infra = 'timeout';
  else if (limit) infra = `infra: ${limit.trim().slice(0, 200)}`;
  else if (!parsed.ok || res.code !== 0 || !String(parsed.reply ?? '').trim()) {
    // A completed envelope is not enough: the process must exit 0 and leave a reply.
    const why = `${parsed.error ?? (String(parsed.reply ?? '').trim() ? 'failed' : 'empty reply')} ${res.stderr ?? ''}`;
    infra = /limit|rate|quota|network|connect/i.test(why) ? `infra: ${why.slice(0, 200)}` : `failed: exit ${res.code}: ${why.slice(-200)}`;
  }
  return { ok: parsed.ok && !infra, ms: res.ms, infra: infra && terminalLine(infra) };
}

/** Whether an infrastructure failure is a subscription or quota limit: every later call would fail too. */
export const isLimit = infra => Boolean(infra) && (LIMIT_REPLY.test(String(infra).replace(/^infra: /u, '')) ||
  /usage limit|rate limit|quota|credits|you[’']ve hit your/iu.test(String(infra)));
