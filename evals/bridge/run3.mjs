// X1 v3: held-out questions for the shared memory (docs/evals.md, "X1 v3").
//
//   node evals/bridge/run3.mjs --run [--dry-run] [--max-usd 20] [--seeds 61001,61002] [--briefs broad]
//                                                                  Fable writes (named | broad), Astra reads all of it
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

/** The memory as the reader sees it: every record, one per line. */
const memoryText = memory => memory.records.map((r, i) => renderRecord(r, i)).join('\n');
const tokensOf = text => Math.round(text.length / 4);

/** The reader's message: the whole memory, then the checklist with the held-out questions after it. */
export function message3(context, memory, held) {
  const list = [...context.questions, ...held].map(q => `${q.id} (${q.format}): ${q.question}`).join('\n');
  return `${context.task}\n\nShared work log (shared project memory, every record):\n${memoryText(memory)}\n\nRelease checklist:\n${list}\n`;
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
  // memoryTokens is the memory alone; messageTokens is the whole reader message (task, memory, questions).
  Object.assign(row, { records: memory.records.length, memoryTokens: tokensOf(memoryText(memory)), messageTokens: tokensOf(text),
    buildCost: memory.buildCost ?? null,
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
  // Rows written before messageTokens existed stored the whole message as memoryTokens; for those the
  // memory alone is measured from the saved memory file.
  const sizes = r => {
    if (r.messageTokens !== undefined) return { memory: r.memoryTokens, message: r.messageTokens };
    const memory = loadMemory(dir, BRIEFS[r.brief].writer, r.context);
    return { memory: memory ? tokensOf(memoryText(memory)) : null, message: r.memoryTokens ?? null };
  };
  const rows = [...last.values()].map(r => ({ ...r, sizes: sizes(r) }));
  const mean = xs => (xs.length && xs.every(x => typeof x === 'number') ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  const by = brief => rows.filter(r => r.brief === brief);
  const out = {};
  for (const brief of ['named', 'broad']) {
    const xs = by(brief);
    out[brief] = { contexts: xs.length, checklist: mean(xs.map(r => r.accuracy)), heldOut: mean(xs.map(r => r.heldOut)),
      records: mean(xs.map(r => r.records)), memoryTokens: mean(xs.map(r => r.sizes.memory)),
      messageTokens: mean(xs.map(r => r.sizes.message)), buildCost: mean(xs.map(r => r.buildCost ?? 0)),
      perContext: Object.fromEntries(xs.map(r => [r.context, { checklist: r.accuracy, heldScores: r.heldScores, records: r.records }])) };
  }
  const pairs = by('broad').map(b => [b, by('named').find(n => n.context === b.context)]).filter(([, n]) => n);
  const heldWins = pairs.filter(([b, n]) => b.heldOut > n.heldOut).length;
  // "Within 0.05" is one-sided (clarified in docs/evals.md): broad may score higher, but not more than 0.05 lower.
  // The 1e-9 keeps an exact 0.05 drop from failing on floating-point error.
  const checklistHeld = pairs.every(([b, n]) => b.accuracy >= n.accuracy - 0.05 - 1e-9);
  out.pass = { pairs: pairs.length, heldWins, checklistNotLowerBy005: checklistHeld,
    passes: pairs.length === 3 && heldWins >= 2 && checklistHeld };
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
    const maxUsd = Number(value('--max-usd') ?? 20);
    if (!Number.isFinite(maxUsd) || maxUsd < 0) throw new Error('--max-usd must be a number of dollars, 0 or more.');
    const list = (name, ok) => {
      const raw = value(name);
      if (raw === undefined) return undefined;
      const xs = raw.split(',').map(s => s.trim()).filter(Boolean);
      if (!xs.length || !xs.every(ok)) throw new Error(`${name} has a value it does not accept.`);
      return xs;
    };
    const seeds = list('--seeds', s => /^\d+$/u.test(s))?.map(Number);
    const briefs = list('--briefs', b => Object.hasOwn(BRIEFS, b));
    console.log(terminalJson(await run3({ dir, dryRun: args.includes('--dry-run'), maxUsd, seeds, briefs })));
    return;
  }
  throw new Error('Use --run or --report.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => { console.error(terminalLine(String(error.message))); process.exitCode = 1; });
}
