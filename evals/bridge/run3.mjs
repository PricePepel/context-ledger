// X1 v3: held-out questions for the shared memory (docs/evals.md, "X1 v3").
//
//   node evals/bridge/run3.mjs --run [--dry-run] [--max-usd 20]   Fable writes (named | broad), Astra reads all of it
//   node evals/bridge/run3.mjs --report                            accuracy by brief and the pass rule
//
// Rows and memories stay in the Git-ignored .context-ledger/benchmarks/ folder. Resumable: a row
// that answered is not run again, and a usage limit stops the run.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { call, isLimit } from './cli.mjs';
import { parseReply } from './grade.mjs';
import { gradeOne, gradeReply2 } from './grade2.mjs';
import { WRITER_BROAD, heldOut } from './heldout3.mjs';
import { makeContext2, renderLog2 } from './items2.mjs';
import { MIN_RECORDS, WRITER_SYSTEM, loadMemory, parseMemory, renderRecord, saveMemory, usableRecords } from './memory.mjs';
import { DIR } from './run.mjs';
import { SYSTEM2 } from './run2.mjs';
import { benchDir, insideBench, jsonLine, terminalJson, terminalLine } from './safe.mjs';
import { modelledCost } from './stats.mjs';

export const SEEDS3 = [61000, 61001, 61002];
const BRIEFS = { named: { writer: 'fable', system: WRITER_SYSTEM }, broad: { writer: 'fable-broad', system: WRITER_BROAD } };
const ROWS = 'bridge3-rows.jsonl';
const load = path => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const charge = (who, r, base) => modelledCost(who, { netInput: Math.max(0, r.input - base[who].baseline), output: r.output });

/** The reader's message: the whole memory, then the checklist with the held-out questions after it. */
export function message3(context, memory, held) {
  const list = [...context.questions, ...held].map(q => `${q.id} (${q.format}): ${q.question}`).join('\n');
  const shared = memory.records.map((r, i) => renderRecord(r, i)).join('\n');
  return `${context.task}\n\nShared work log (shared project memory, every record):\n${shared}\n\nRelease checklist:\n${list}\n`;
}

/** One brief on one context: build its memory if needed (Fable), then Astra answers. Returns the row. */
export async function runOne(context, brief, base, options) {
  const { writer, system } = BRIEFS[brief];
  const row = { context: context.id, seed: context.seed, tokens: context.tokens, brief, charged: 0 };
  let memory = loadMemory(options.dir, writer, context.id);
  if (!memory) {
    const built = await call('fable', { system, message: `Work log:\n${renderLog2(context)}\n`, maxUsd: 8, cli: options.cli });
    if (built.infra) return { ...row, infra: built.infra, charged: built.input > 0 ? charge('fable', built, base) : 0 };
    const records = parseMemory(built.reply);
    const cost = charge('fable', built, base);
    if (usableRecords(records) < MIN_RECORDS) return { ...row, infra: `failed: memory build gave ${usableRecords(records)} usable records`, charged: cost };
    memory = { records, rawLines: built.reply.split('\n').length, buildCost: cost, buildMs: built.ms, buildOutput: built.output };
    saveMemory(options.dir, writer, context.id, memory);
    Object.assign(row, { builtMemory: `${writer}-${context.id}`, charged: cost });
  }
  const { questions: held, missing } = heldOut(context);
  const text = message3(context, memory, held);
  const answer = await call('astra', { system: SYSTEM2, message: text, maxUsd: 3, cli: options.cli });
  const readCost = answer.input > 0 ? charge('astra', answer, base) : 0;
  row.charged += readCost;
  Object.assign(row, { records: memory.records.length, memoryTokens: Math.round(text.length / 4), buildCost: memory.buildCost ?? null,
    buildOutput: memory.buildOutput ?? null, missing });
  if (answer.infra) return { ...row, infra: answer.infra };
  const checklist = gradeReply2(context, answer.reply);
  const parsed = parseReply(answer.reply) ?? {};
  const heldScores = Object.fromEntries(held.map(q => [q.id, gradeOne(q.grade, parsed[q.id])]));
  const heldVals = Object.values(heldScores);
  return { ...row, accuracy: checklist.accuracy, byKind: checklist.byKind, failed: !checklist.parsed,
    heldOut: heldVals.length ? heldVals.reduce((s, x) => s + x, 0) / heldVals.length : null, heldScores,
    heldAnswers: Object.fromEntries(held.map(q => [q.id, { want: q.grade.answer, got: parsed[q.id] ?? null }])),
    readCost, ms: answer.ms, reply: answer.reply.slice(0, 6000) };
}

/** Every context and brief, in order, resumable, with a list-price cap. */
export async function run3(options) {
  const base = JSON.parse(readFileSync(join(options.dir, 'bridge-baseline.json'), 'utf8'));
  const path = join(options.dir, ROWS);
  const prior = load(path);
  const done = new Set(prior.filter(r => !r.infra).map(r => `${r.context}|${r.brief}`));
  let spent = prior.reduce((s, r) => s + (r.charged ?? 0), 0);
  for (const seed of options.seeds ?? SEEDS3) {
    const context = makeContext2(seed, options.tokens ?? 48000);
    for (const brief of options.briefs ?? ['named', 'broad']) {
      if (done.has(`${context.id}|${brief}`)) continue;
      if (spent > options.maxUsd) return { spent, stopped: `Spend cap reached: $${spent.toFixed(2)}` };
      if (options.dryRun) { console.log(`${context.id} ${brief}`); continue; }
      const row = await runOne(context, brief, base, options);
      spent += row.charged;
      appendFileSync(path, jsonLine(row) + '\n');
      console.log(terminalLine(`${context.id} ${brief} ${row.infra ? 'INFRA ' + row.infra.slice(0, 80)
        : `checklist=${row.accuracy.toFixed(2)} heldOut=${row.heldOut?.toFixed(2)} records=${row.records}`} total=$${spent.toFixed(2)}`));
      if (isLimit(row.infra)) return { spent, stopped: row.infra };
    }
  }
  return { spent, stopped: null };
}

/** Per brief means, per context pairs, and the pass rule from docs/evals.md. */
export function report3(dir) {
  const last = new Map();
  for (const r of load(join(dir, ROWS))) if (!r.infra) last.set(`${r.context}|${r.brief}`, r);
  const rows = [...last.values()];
  const mean = xs => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  const by = brief => rows.filter(r => r.brief === brief);
  const out = {};
  for (const brief of ['named', 'broad']) {
    const xs = by(brief);
    out[brief] = { contexts: xs.length, checklist: mean(xs.map(r => r.accuracy)), heldOut: mean(xs.map(r => r.heldOut)),
      records: mean(xs.map(r => r.records)), memoryTokens: mean(xs.map(r => r.memoryTokens)), buildCost: mean(xs.map(r => r.buildCost ?? 0)) };
  }
  const pairs = by('broad').map(b => [b, by('named').find(n => n.context === b.context)]).filter(([, n]) => n);
  const heldWins = pairs.filter(([b, n]) => b.heldOut > n.heldOut).length;
  const checklistHeld = pairs.every(([b, n]) => b.accuracy >= n.accuracy - 0.05);
  out.pass = { pairs: pairs.length, heldWins, checklistWithin005: checklistHeld, passes: pairs.length === 3 && heldWins >= 2 && checklistHeld };
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const dir = benchDir(value('--dir'), DIR);
  mkdirSync(dir, { recursive: true });
  for (const name of [ROWS, 'memory']) insideBench(join(dir, name), DIR);
  if (args.includes('--report')) { console.log(terminalJson(report3(dir))); return; }
  if (args.includes('--run')) {
    console.log(terminalJson(await run3({ dir, dryRun: args.includes('--dry-run'), maxUsd: Number(value('--max-usd') ?? 20) })));
    return;
  }
  throw new Error('Use --run or --report.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => { console.error(terminalLine(String(error.message))); process.exitCode = 1; });
}
