// X1 v2: the hand-off checklist pilot (docs/evals.md, "X1 v2: the hand-off data set").
//
//   node evals/bridge/run2.mjs --smoke [--receivers fable] [--dry-run]   dev seeds, arms full / none / oracle
//   node evals/bridge/run2.mjs --report                                   per-arm and per-kind accuracy
//
// Arms in this file: full (the whole log), none (checklist only), oracle (BM25 keyed on the
// paraphrased checklist, 10%), lexical (BM25 keyed on the lexical twins, 10%). The pull and
// packet arms come next and are defined in docs/evals.md before they run. Rows (with
// answers) stay in the Git-ignored .context-ledger/benchmarks/ folder.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { call } from './cli.mjs';
import { FORMAT_HELP, gradeReply2 } from './grade2.mjs';
import { DEV_SEEDS, makeContext2, renderLog2 } from './items2.mjs';
import { DIR, USAGE_LIMIT } from './run.mjs';
import { select } from './select.mjs';
import { modelledCost, pairedInterval } from './stats.mjs';

export const SYSTEM2 = 'You are an AI agent taking over a project from another agent. Use only the shared work log in ' +
  'the message; do not use outside knowledge and do not run any command or tool. Reply with exactly one JSON object ' +
  'whose keys are the checklist ids (q1, q2, ...) and whose values have the requested type, and nothing else. ' + FORMAT_HELP;

export function message2(context, arm) {
  let shared;
  if (arm === 'none') shared = '(none)';
  else if (arm === 'full') shared = renderLog2(context);
  else {
    const queries = context.questions.map(q => (arm === 'lexical' ? q.lexical : q.question));
    shared = renderLog2(context, select(context.lines, queries, 0.10));
  }
  const list = context.questions.map(q => `${q.id} (${q.format}): ${q.question}`).join('\n');
  const label = arm === 'full' ? 'complete' : arm === 'none' ? 'none' : 'excerpt';
  return `${context.task}\n\nShared work log (${label}):\n${shared}\n\nRelease checklist:\n${list}\n`;
}

const load = path => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

export async function smoke(options) {
  const base = JSON.parse(readFileSync(join(options.dir, 'bridge-baseline.json'), 'utf8'));
  const path = join(options.dir, 'bridge2-rows.jsonl');
  const done = new Set(load(path).filter(r => !r.infra).map(r => `${r.receiver}|${r.context}|${r.arm}`));
  const plan = options.plan ?? [[DEV_SEEDS[0], 12000], [DEV_SEEDS[1], 12000], [DEV_SEEDS[2], 48000], [DEV_SEEDS[3], 48000]];
  for (const receiver of options.receivers ?? ['fable']) {
    for (const [seed, tokens] of plan) {
      const context = makeContext2(seed, tokens);
      for (const arm of options.arms ?? ['full', 'oracle', 'lexical', 'none']) {
        if (done.has(`${receiver}|${context.id}|${arm}`)) continue;
        const text = message2(context, arm);
        if (options.dryRun) { console.log(`${receiver} ${context.id} ${arm} ${text.length} chars`); continue; }
        const result = await call(receiver, { system: SYSTEM2, message: text, maxUsd: Math.max(0.5, 3 * ((text.length / 2.6) * 10 / 1e6 + 0.05)), cli: options.cli });
        const row = { receiver, context: context.id, seed, tokens, arm, payloadChars: text.length, ms: result.ms };
        if (result.infra) {
          appendFileSync(path, JSON.stringify({ ...row, infra: result.infra }) + '\n');
          if (USAGE_LIMIT.test(result.infra)) throw new Error(`${receiver} hit its usage limit: ${result.infra}`);
          continue;
        }
        const g = gradeReply2(context, result.reply);
        const netInput = Math.max(0, result.input - base[receiver].baseline);
        const out = { ...row, accuracy: g.accuracy, byKind: g.byKind, fabricated: g.fabricated, failed: !g.parsed,
          input: result.input, netInput, output: result.output, cost: modelledCost(receiver, { netInput, output: result.output }),
          cliCostUsd: result.cliCostUsd, reply: result.reply.slice(0, 6000) };
        appendFileSync(path, JSON.stringify(out) + '\n');
        console.log(`${receiver} ${context.id} ${arm} acc=${g.accuracy.toFixed(2)} fab=${g.fabricated} $${out.cost.toFixed(3)} ${result.ms}ms`);
      }
    }
  }
}

export function report2(dir) {
  const rows = load(join(dir, 'bridge2-rows.jsonl')).filter(r => !r.infra);
  const out = {};
  for (const arm of ['full', 'oracle', 'lexical', 'none']) {
    const xs = rows.filter(r => r.arm === arm);
    if (!xs.length) continue;
    const kinds = {};
    for (const r of xs) for (const [k, v] of Object.entries(r.byKind)) (kinds[k] ??= []).push(v);
    out[arm] = { n: xs.length, accuracy: +(xs.reduce((s, r) => s + r.accuracy, 0) / xs.length).toFixed(3),
      cost: +(xs.reduce((s, r) => s + r.cost, 0) / xs.length).toFixed(4),
      fabricated: xs.reduce((s, r) => s + (r.fabricated ?? 0), 0),
      byKind: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2)])) };
  }
  const pair = (a, b) => {
    const by = new Map();
    for (const r of rows) by.set(`${r.receiver}|${r.context}|${r.arm}`, r);
    const diffs = rows.filter(r => r.arm === a).map(r => by.get(`${r.receiver}|${r.context}|${b}`) && r.accuracy - by.get(`${r.receiver}|${r.context}|${b}`).accuracy).filter(x => x !== undefined);
    return pairedInterval(diffs);
  };
  out['oracle-full'] = pair('oracle', 'full');
  out['oracle-lexical'] = pair('oracle', 'lexical');
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const dir = value('--dir') ?? DIR;
  mkdirSync(dir, { recursive: true });
  if (args.includes('--report')) { console.log(JSON.stringify(report2(dir), null, 1)); return; }
  if (args.includes('--smoke')) {
    const plan = value('--plan')?.split(',').map(p => p.split(':').map(Number));
    await smoke({ dir, dryRun: args.includes('--dry-run'), receivers: value('--receivers')?.split(','),
      arms: value('--arms')?.split(','), plan });
    return;
  }
  throw new Error('Use --smoke or --report.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
