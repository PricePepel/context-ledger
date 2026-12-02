// X1: the Fable to Astra mediator pilot (docs/evals/X1.md, "X1 — Fable to Astra mediator pilot").
//
//   node evals/bridge/run.mjs --stage calibrate          3 empty calls per CLI: each CLI's fixed overhead
//   node evals/bridge/run.mjs --stage formats            one 12k context in 4 formats, both models
//   node evals/bridge/run.mjs --stage pilot [--limit N]  the receiver pilot (resumable)
//   node evals/bridge/run.mjs --report                   gates and verdicts from the saved rows, no calls
//   add --dry-run to print the calls without starting a process; --fake-cli for tests
//
// Rows (with answers) go to the Git-ignored .context-ledger/benchmarks/ folder; only
// aggregates go into docs/evals/X1.md. Synthetic data only.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { call, isLimit } from './cli.mjs';
import { ESCALATE, gradeReply } from './grade.mjs';
import { makeContext, plan, renderAs, renderLog, rng } from './items.mjs';
import { benchDir, insideBench, jsonLine, terminalJson, terminalLine } from './safe.mjs';
import { select } from './select.mjs';
import { gates, modelledCost, pairedInterval, verdict } from './stats.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const DIR = join(ROOT, '.context-ledger', 'benchmarks');
const BUDGET = 0.10;
const ARMS = ['full', 'goal', 'oracle', 'cascade'];
const NONE_CONTEXTS = 6;            // per receiver: the no-context floor
const FUTILITY_AFTER = 10;          // contexts per receiver before the futility look
export const USAGE_LIMIT = /usage limit|rate limit|quota|credits|you[’']ve hit your/iu;  // see isLimit in cli.mjs

export const SYSTEM = 'You are the receiving agent in a hand-off between two AI agents. Answer only from the shared ' +
  'context in the message. Do not use outside knowledge and do not run any command or tool. Reply with exactly one ' +
  'JSON object whose keys are the question ids (q1, q2, ...) and whose values are short answers, and nothing else. ' +
  'Write "unknown" when the shared context does not say.';
export const CASCADE = ` The shared context is an excerpt. If the evidence for a question may be missing from it, write "${ESCALATE}" for that question instead of guessing.`;

export function message(context, arm) {
  let shared;
  if (arm === 'none') shared = '(none)';
  else if (arm === 'full') shared = renderLog(context);
  else {
    const queries = arm === 'goal' ? [context.goal] : context.questions.map(q => q.question);
    shared = renderLog(context, select(context.lines, queries, BUDGET));
  }
  const questions = context.questions.map(q => `${q.id}: ${q.question}`).join('\n');
  return `Shared context (agent work log${arm === 'full' ? '' : arm === 'none' ? '' : ', excerpt'}):\n${shared}\n\nQuestions:\n${questions}\n`;
}

function load(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function baselineOf(dir) {
  const path = join(dir, 'bridge-baseline.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function callCounted(receiver, system, text, options, state) {
  const expected = (text.length / 4) * 10 / 1e6 + 0.05;
  const result = await call(receiver, { system, message: text, maxUsd: Math.max(0.5, 3 * expected), cli: options.cli });
  const gross = result.cliCostUsd ?? modelledCost(receiver, { netInput: result.input, output: result.output });
  state.spent += gross;
  return result;
}

export async function calibrate(options) {
  const out = {};
  for (const receiver of ['fable', 'astra']) {
    const inputs = [];
    for (let k = 0; k < 3; k += 1) {
      const r = await call(receiver, { system: SYSTEM, message: 'Shared context: (none)\n\nQuestions:\n(none)\nReply with {}.\n',
        maxUsd: 0.5, cli: options.cli });
      if (!r.ok) throw new Error(`${receiver} calibration call failed: ${r.error ?? r.infra}`);
      inputs.push(r.input);
      if (receiver === 'fable' && (r.cliCostUsd ?? 0) > 0.05) throw new Error(`Fable empty call cost $${r.cliCostUsd}: the CLI is not stripped.`);
      if (receiver === 'astra' && r.input > 30000) throw new Error(`Astra empty call used ${r.input} input tokens: more overhead than measured.`);
    }
    out[receiver] = { inputs, baseline: median(inputs) };
  }
  mkdirSync(options.dir, { recursive: true });
  writeFileSync(join(options.dir, 'bridge-baseline.json'), JSON.stringify({ date: new Date().toISOString(), ...out }, null, 1));
  return out;
}

export async function formats(options) {
  const base = baselineOf(options.dir);
  if (!base) throw new Error('Run --stage calibrate first.');
  const context = makeContext(9001, 12000);
  const rows = [];
  for (const format of ['log', 'markdown', 'jsonl', 'kv']) {
    const body = renderAs(context, format);
    for (const receiver of ['fable', 'astra']) {
      const r = await call(receiver, { system: SYSTEM, message: `Shared context:\n${body}\n\nQuestions:\n(none)\nReply with {}.\n`,
        maxUsd: 1, cli: options.cli });
      const net = r.input - base[receiver].baseline;
      rows.push({ format, receiver, chars: body.length, netInput: net, charsPerToken: +(body.length / Math.max(1, net)).toFixed(3), ok: r.ok });
    }
  }
  writeFileSync(join(options.dir, 'bridge-formats.json'), JSON.stringify(rows, null, 1));
  return rows;
}

export async function pilot(options) {
  const base = baselineOf(options.dir);
  if (!base) throw new Error('Run --stage calibrate first.');
  const path = join(options.dir, 'bridge-rows.jsonl');
  // An infrastructure failure is not done: a resumed run tries that call again.
  const done = new Set(load(path).filter(r => !r.infra).map(r => `${r.context}|${r.arm}`));
  // `chargedUsd` is every attempt's charge, retries included; older rows only have the last attempt's.
  const state = { spent: load(path).reduce((s, r) => s + (r.chargedUsd ?? r.grossUsd ?? 0), 0), calls: 0 };
  let items = plan();
  if (options.receivers) items = items.filter(i => options.receivers.includes(i.receiver));
  if (options.limit) {
    const per = {};
    items = items.filter(i => { per[i.receiver] = (per[i.receiver] ?? 0) + 1; return per[i.receiver] <= options.limit; });
  }
  const sample = futilitySample(items);
  const seen = {};
  let goalStopped = new Set();
  for (const item of items) {
    const context = makeContext(item.seed, item.tokens);
    seen[item.receiver] = (seen[item.receiver] ?? 0) + 1;
    if (seen[item.receiver] === FUTILITY_AFTER + 1) goalStopped = futility(load(path), goalStopped, sample);
    const arms = [...ARMS].filter(a => !(a === 'goal' && goalStopped.has('all')));
    if (seen[item.receiver] <= NONE_CONTEXTS) arms.push('none');
    const r = rng(item.seed ^ 0x5eed);
    arms.sort(() => r() - 0.5);  // interleave arms so drift does not line up with one arm
    for (const arm of arms) {
      if (done.has(`${context.id}|${arm}`)) continue;
      if (state.spent > options.maxUsd) throw new Error(`Spend cap reached: $${state.spent.toFixed(2)} list-equivalent.`);
      if (options.dryRun) { console.log(`${item.receiver} ${context.id} ${arm} ${message(context, arm).length} chars`); continue; }
      const before = state.spent;
      const row = { ...(await runArm(item.receiver, context, arm, base, options, state)) };
      row.chargedUsd = state.spent - before;
      appendFileSync(path, jsonLine(row) + '\n');
      // A usage limit fails every later call too: stop instead of recording them all.
      if (isLimit(row.infra)) {
        throw new Error(`${item.receiver} hit its usage limit; resume later with the same command. ${row.infra}`);
      }
      console.log(terminalLine(`${item.receiver} ${context.id} ${arm} acc=${row.accuracy?.toFixed(2) ?? '-'} $${row.cost?.toFixed(4) ?? '-'} ${row.ms}ms${row.infra ? ' INFRA ' + row.infra : ''} total≈$${state.spent.toFixed(2)}`));
    }
  }
  return state;
}

/** The contexts the futility look may use: each receiver's first FUTILITY_AFTER planned contexts. */
export function futilitySample(items) {
  const per = {};
  const ids = new Set();
  for (const item of items) {
    per[item.receiver] = (per[item.receiver] ?? 0) + 1;
    if (per[item.receiver] <= FUTILITY_AFTER) ids.add(`${item.receiver}|${makeContext(item.seed, item.tokens).id}`);
  }
  return ids;
}

/** Whether to stop the goal arm: both receivers clearly below on their first ten contexts, nothing later. */
export function futility(rows, stopped, sample) {
  const counted = rows.filter(r => !r.infra && sample.has(`${r.receiver}|${r.context}`));
  const fable = verdict(counted.filter(r => r.receiver === 'fable'), 'goal');
  const astra = verdict(counted.filter(r => r.receiver === 'astra'), 'goal');
  const bothBelow = [fable, astra].every(v => v.accuracy && v.accuracy.high < -0.05);
  return bothBelow ? new Set(['all']) : stopped;
}

async function runArm(receiver, context, arm, base, options, state) {
  const system = arm === 'cascade' ? SYSTEM + CASCADE : SYSTEM;
  const text = message(context, arm === 'cascade' ? 'oracle' : arm);
  let attempt = 0;
  let first;
  do { first = await callCounted(receiver, system, text, options, state); attempt += 1; } while (first.infra && !isLimit(first.infra) && attempt < 3);
  const row = { receiver, context: context.id, seed: context.seed, tokens: context.tokens, arm, payloadChars: text.length };
  if (first.infra) return { ...row, infra: first.infra, ms: first.ms, grossUsd: first.cliCostUsd ?? 0 };
  let graded = gradeReply(context, first.reply);
  let calls = [first];
  let escalated = graded.escalated;
  if (arm === 'cascade' && escalated.length) {
    let second;
    attempt = 0;
    do { second = await callCounted(receiver, SYSTEM, message(context, 'full'), options, state); attempt += 1; } while (second.infra && !isLimit(second.infra) && attempt < 3);
    if (second.infra) return { ...row, infra: second.infra, ms: first.ms + second.ms };
    calls = [first, second];
    graded = gradeReply(context, second.reply);
  }
  const netInput = calls.reduce((s, c) => s + Math.max(0, c.input - base[receiver].baseline), 0);
  const output = calls.reduce((s, c) => s + c.output, 0);
  return {
    ...row,
    accuracy: graded.accuracy, criticalAccuracy: graded.criticalAccuracy, abstained: graded.abstained, byKind: graded.byKind,
    failed: !graded.parsed, escalated, calls: calls.length,
    input: calls.reduce((s, c) => s + c.input, 0), cached: calls.reduce((s, c) => s + c.cached, 0), output, netInput,
    cost: modelledCost(receiver, { netInput, output }),
    grossUsd: calls.reduce((s, c) => s + (c.cliCostUsd ?? modelledCost(receiver, { netInput: c.input, output: c.output })), 0),
    ms: calls.reduce((s, c) => s + c.ms, 0), tools: calls.reduce((s, c) => s + (c.tools ?? 0), 0),
    replies: calls.map(c => c.reply.slice(0, 4000)),
  };
}

export function report(dir) {
  const all = load(join(dir, 'bridge-rows.jsonl'));
  // A call that failed for infrastructure and later succeeded on resume counts once, as the success.
  const succeeded = new Set(all.filter(r => !r.infra).map(r => `${r.context}|${r.arm}`));
  const rows = all.filter(r => !r.infra || !succeeded.has(`${r.context}|${r.arm}`));
  const counted = rows.filter(r => !r.infra);
  // Usage-limit stops are the provider's quota, not a fault of the arm: reported, not gated.
  const failures = rows.filter(r => r.infra && !isLimit(r.infra)).map(r => ({ arm: r.arm, receiver: r.receiver }));
  const out = { rows: rows.length, gates: gates(counted, failures), pooled: {}, byReceiver: {} };
  for (const arm of ['goal', 'oracle', 'cascade']) {
    out.pooled[arm] = verdict(counted, arm);
    for (const receiver of ['fable', 'astra']) {
      (out.byReceiver[receiver] ??= {})[arm] = verdict(counted.filter(r => r.receiver === receiver), arm);
    }
  }
  const cascade = counted.filter(r => r.arm === 'cascade');
  out.cascade = { contexts: cascade.length, escalatedContexts: cascade.filter(r => r.escalated.length).length,
    escalatedQuestions: cascade.reduce((s, r) => s + r.escalated.length, 0) };
  const mean = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
  out.means = Object.fromEntries(['full', 'goal', 'oracle', 'cascade', 'none'].map(arm => {
    const xs = counted.filter(r => r.arm === arm);
    return [arm, { n: xs.length, accuracy: mean(xs.map(r => r.accuracy)), abstained: mean(xs.map(r => r.abstained)),
      cost: mean(xs.map(r => r.cost)), ms: mean(xs.map(r => r.ms)), netInput: mean(xs.map(r => r.netInput)) }];
  }));
  out.spentListUsd = rows.reduce((s, r) => s + (r.grossUsd ?? 0), 0);
  return out;
}

export { pairedInterval };

async function main() {
  const args = process.argv.slice(2);
  const flag = name => args.includes(name);
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  // Real model replies stay in the Git-ignored benchmark folder; only a fake-CLI run may write elsewhere.
  const dir = flag('--fake-cli') ? (value('--dir') ?? DIR) : benchDir(value('--dir'), DIR);
  if (!flag('--fake-cli')) for (const name of ['bridge-rows.jsonl', 'bridge-baseline.json']) insideBench(join(dir, name), DIR);
  const options = { dir, dryRun: flag('--dry-run'), limit: value('--limit') ? Number(value('--limit')) : undefined,
    maxUsd: Number(value('--max-usd') ?? 75), receivers: value('--receivers')?.split(','), cli: undefined };
  if (flag('--fake-cli')) {
    const fake = fileURLToPath(new URL('./fake-cli.mjs', import.meta.url));
    options.cli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
      astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };
  }
  mkdirSync(dir, { recursive: true });
  if (flag('--report')) { console.log(terminalJson(report(dir))); return; }
  const stage = value('--stage');
  if (stage === 'calibrate') console.log(terminalJson(await calibrate(options)));
  else if (stage === 'formats') console.log(terminalJson(await formats(options)));
  else if (stage === 'pilot') { const s = await pilot(options); console.log(`done, ≈$${s.spent.toFixed(2)} list-equivalent`); }
  else throw new Error('Use --stage calibrate|formats|pilot or --report.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => { console.error(terminalLine(String(error.message))); process.exitCode = 1; });
}
