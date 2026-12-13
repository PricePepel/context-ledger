// Card CR1: run one Codex CLI review with the ledger's MCP adapter from this checkout, pointed
// at a scratch ledger, without touching ~/.codex/config.toml: every setting is a -c override.
// Returns Codex's final message, its token usage and the MCP tool calls it made.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const adapter = fileURLToPath(new URL('../../src/mcp.mjs', import.meta.url)).replaceAll('\\', '/');
const toml = value => JSON.stringify(value);
export const ledgerTools = ['code_review_brief', 'code_review_record', 'code_review_resolve'];

/** The -c overrides that give Codex this checkout's adapter on a scratch ledger. */
export function ledgerOverrides({ port, database, ledger = true, lean = false }) {
  if (!ledger) return ['-c', 'mcp_servers.context-ledger.enabled=false'];
  return [
    // lean: only the three code-review tools are offered, not all of the ledger's tools.
    ...(lean ? ['-c', `mcp_servers.context-ledger.enabled_tools=[${ledgerTools.map(toml).join(',')}]`] : []),
    '-c', `mcp_servers.context-ledger.command=${toml(process.execPath.replaceAll('\\', '/'))}`,
    '-c', `mcp_servers.context-ledger.args=[${toml(adapter)}]`,
    '-c', `mcp_servers.context-ledger.env.PORT=${toml(String(port))}`,
    '-c', `mcp_servers.context-ledger.env.CONTEXT_LEDGER_DB=${toml(database.replaceAll('\\', '/'))}`,
    ...ledgerTools.flatMap(name => ['-c', `mcp_servers.context-ledger.tools.${name}.approval_mode="approve"`]),
  ];
}

/**
 * Runs `codex exec` read-only in cwd with the prompt on stdin, and reads its JSON events.
 * Resolves { final, usage, toolCalls, events, code, stderr }.
 */
export function codexReview({ cwd, prompt, port, database, ledger = true, lean = false, timeoutMs = 20 * 60 * 1000 }) {
  const args = ['exec', '--sandbox', 'read-only', '--json', '--skip-git-repo-check', '-C', cwd,
    ...ledgerOverrides({ port, database, ledger, lean }), '-'];
  // No shell: cmd.exe would strip the quotes the -c values need. On Windows the npm shim is a
  // .cmd file, so its codex.js runs under this node instead (CODEX_JS overrides the path).
  const [command, prefix] = process.platform === 'win32'
    ? [process.execPath, [process.env.CODEX_JS ?? join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js')]]
    : ['codex', []];
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefix, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      const events = stdout.split('\n').filter(Boolean).flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
      resolve({ ...summarize(events), events, code, stderr });
    });
    child.stdin.end(prompt);
  });
}

/**
 * What a run's log may keep: tool names and outcomes, token usage, exit code and event counts.
 * Never arguments, messages or command output, which hold the raw review text before the
 * ledger redacts it (Codex CR1 round 1, r1.3).
 */
export function evidenceOf(run) {
  const eventTypes = {};
  for (const event of run.events) {
    const type = `${event.type}${event.item?.type ? `:${event.item.type}` : ''}`;
    eventTypes[type] = (eventTypes[type] ?? 0) + 1;
  }
  return { exitCode: run.code, usage: run.usage, toolCalls: run.toolCalls.map(({ tool, ok }) => ({ tool, ok })), eventTypes };
}

/**
 * The round a review run recorded: exactly one new round since before, for this head commit
 * and reviewer, and for baseCommit when one is given, or null (Codex CR1 rounds 1 and 2, r1.2 and r2.3:
 * a failed run printed the previous round; a round recorded for another diff base counted).
 */
export function newRoundOf(before, after, { headCommit, reviewer, baseCommit }) {
  if (after.rounds.length !== before.rounds.length + 1) return null;
  const round = after.rounds.at(-1);
  if (baseCommit !== undefined && round.baseCommit !== baseCommit) return null;
  return round.headCommit === headCommit && round.reviewer === reviewer ? round : null;
}

/** The final agent message, summed token usage and MCP tool calls of a Codex JSON event stream. */
export function summarize(events) {
  let final = '';
  const usage = { input: 0, cachedInput: 0, output: 0 };
  const toolCalls = [];
  for (const event of events) {
    const item = event.item ?? event.msg ?? {};
    if (event.type === 'item.completed' && item.type === 'agent_message') final = item.text ?? final;
    if (event.type === 'item.completed' && item.type === 'mcp_tool_call') {
      toolCalls.push({ server: item.server, tool: item.tool, ok: item.status === 'completed' && !item.error && !item.result?.isError });
    }
    if (event.type === 'turn.completed' && event.usage) {
      usage.input += event.usage.input_tokens ?? 0;
      usage.cachedInput += event.usage.cached_input_tokens ?? 0;
      usage.output += event.usage.output_tokens ?? 0;
    }
  }
  return { final, usage, toolCalls };
}
