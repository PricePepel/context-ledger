// X1 v2: the hand-off checklist pilot (docs/evals/X1.md, "X1 v2: the hand-off data set").
//
//   node evals/bridge/run2.mjs --smoke [--receivers fable] [--dry-run]   dev seeds, arms full / none / oracle
//   node evals/bridge/run2.mjs --report                                   per-arm and per-kind accuracy
//
// Arms in this file: full (the whole log), none (checklist only), oracle (BM25 keyed on the
// paraphrased checklist, 10%), lexical (BM25 keyed on the lexical twins, 10%). The pull and
// packet arms come next and are defined in docs/evals/X1.md before they run. Rows (with
// answers) stay in the Git-ignored .context-ledger/benchmarks/ folder.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMIT_REPLY, call, isLimit } from './cli.mjs';
import { parseReply } from './grade.mjs';
import { FORMAT_HELP, gradeReply2 } from './grade2.mjs';
import { DEV_SEEDS, TEST_SEED_BASE, makeContext2, renderLog2 } from './items2.mjs';
import { MIN_RECORDS, WRITER_SYSTEM, loadMemory, memoryIndex, memoryKey, parseMemory, renderRecord, saveMemory, savedMemories, searchMemory, usableRecords } from './memory.mjs';
import { benchDir, benchFile, insideBench, jsonLine, terminalJson, terminalLine } from './safe.mjs';
import { DIR } from './run.mjs';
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
          appendFileSync(path, jsonLine({ ...row, infra: result.infra }) + '\n');
          if (isLimit(result.infra)) throw new Error(`${receiver} hit its usage limit: ${result.infra}`);
          continue;
        }
        const g = gradeReply2(context, result.reply);
        const netInput = Math.max(0, result.input - base[receiver].baseline);
        const out = { ...row, accuracy: g.accuracy, byKind: g.byKind, fabricated: g.fabricated, failed: !g.parsed,
          input: result.input, netInput, output: result.output, cost: modelledCost(receiver, { netInput, output: result.output }),
          cliCostUsd: result.cliCostUsd, reply: result.reply.slice(0, 6000) };
        appendFileSync(path, jsonLine(out) + '\n');
        console.log(`${receiver} ${context.id} ${arm} acc=${g.accuracy.toFixed(2)} fab=${g.fabricated} $${out.cost.toFixed(3)} ${result.ms}ms`);
      }
    }
  }
}

// ---- Pull and packet (docs/evals/X1.md, "X1 v2: arms for the test-seed run"). ----

const PULL_SYSTEM = 'You are an AI agent taking over a project from another agent. You cannot see the shared work log ' +
  'yet; you can search it. Reply with exactly one JSON object {"queries": [...]} holding up to 8 short search queries ' +
  'that will find the log lines you need for the checklist, and nothing else.';
const PACKET_SYSTEM = 'You are an AI agent handing your project over to another agent who has not seen your work log. ' +
  'Write the hand-off note from the log in the message, in plain text, at most 1,500 tokens, with these sections: ' +
  'Current values (production and staging), Constraints and limits, Decisions and reasons, Failed attempts, Open items ' +
  'and blockers, Contacts and vendors, Identifiers, Other state. Copy values, names and identifiers exactly. Do not run ' +
  'any command or tool.';

const MEMORY_QUERY_SYSTEM = 'You are an AI agent taking over a project from another agent. The project state is kept ' +
  'in a shared memory of fact records; you see its index (entities and their attributes) and can search it. Reply with ' +
  'exactly one JSON object {"queries": [...]} holding up to 8 short search queries for the records you need for the ' +
  'checklist, and nothing else.';

/** The index a pull receiver starts from: the log's own glossary of services, and its shape. */
export function pullIndex(context) {
  const notes = context.lines.map((l, i) => ({ l, i })).filter(({ l }) => l.text.startsWith('note: '));
  return `The shared work log has ${context.lines.length} lines over days 1 to 5, written by the agents planner, ` +
    `builder, reviewer, ops and lead. Its glossary:\n${notes.map(({ l, i }) => `L${i + 1} ${l.text}`).join('\n')}`;
}

function checklist(context) {
  return context.questions.map(q => `${q.id} (${q.format}): ${q.question}`).join('\n');
}

function costOf(receiver, result, base) {
  const netInput = Math.max(0, result.input - base[receiver].baseline);
  return { netInput, output: result.output, cost: modelledCost(receiver, { netInput, output: result.output }) };
}

const cap = text => Math.max(0.5, 3 * ((text.length / 2.6) * 10 / 1e6 + 0.1));

/** Up to 8 search queries from a receiver's reply; [] when the reply has no list of strings. */
export function queriesOf(reply) {
  const queries = parseReply(reply)?.queries;
  return Array.isArray(queries) ? queries.filter(q => typeof q === 'string' && q.trim()).slice(0, 8) : [];
}

/** The memory build: one writer call, rejected unless it holds a real memory. Returns the memory or { infra }. */
async function buildMemory(sender, context, base, options) {
  const result = await call(sender, { system: WRITER_SYSTEM, message: `Work log:\n${renderLog2(context)}\n`,
    maxUsd: cap(renderLog2(context)) + 1, cli: options.cli });
  if (result.infra) return { infra: result.infra, charged: result.input > 0 ? costOf(sender, result, base).cost : 0 };
  const built = costOf(sender, result, base);
  const records = parseMemory(result.reply);
  if (usableRecords(records) < MIN_RECORDS) return { infra: `failed: memory build gave ${usableRecords(records)} usable records`, charged: built.cost };
  const memory = { records, rawLines: result.reply.split('\n').length, buildCost: built.cost, buildMs: result.ms,
    buildOutput: built.output };
  saveMemory(options.dir, sender, context.id, memory);
  return memory;
}

/**
 * One arm on one context. sender is the model that writes the packet (the other model in a
 * hand-off). Returns the row to save; infra marks an infrastructure failure.
 */
export async function runArm2(receiver, context, arm, base, options, sender) {
  const calls = [];
  const once = async (who, system, text) => {
    const result = await call(who, { system, message: text, maxUsd: cap(text), cli: options.cli });
    // A failed call that reports usage was billed: it counts toward charged.
    calls.push({ who, ...result, ...(result.infra && !(result.input > 0) ? {} : costOf(who, result, base)) });
    return result;
  };
  // Everything this arm was billed, failed calls and a memory build included: the spend cap counts it.
  // `cost` (the per-hand-off cost reported) leaves the one-off build out.
  let buildCharge = 0;
  const charged = () => buildCharge + calls.reduce((s, c) => s + (c.cost ?? 0), 0);
  const stop = infra => ({ infra, calls: calls.length, charged: charged() });
  let shared;
  let label;
  let extra = {};
  if (arm === 'pull') {
    const ask = `${context.task}\n\n${pullIndex(context)}\n\nRelease checklist:\n${checklist(context)}\n`;
    const first = await once(receiver, PULL_SYSTEM, ask);
    if (first.infra) return stop(first.infra);
    const queries = queriesOf(first.reply);
    shared = renderLog2(context, select(context.lines, queries.length ? queries : [context.task], 0.10));
    label = 'search results';
    extra = { queries, queriesFallback: !queries.length };
  } else if (arm === 'memory' || arm === 'memory-all') {
    // The memory is built once per context by the sending model and reused; its cost is the build cost,
    // charged to the arm that started the build. Two memory arms of one context may run at once: they share one build.
    options.building ??= new Map();
    const key = `${sender}|${context.id}`;
    let mine = false;
    if (!loadMemory(options.dir, sender, context.id) && !options.building.has(key)) {
      options.building.set(key, buildMemory(sender, context, base, options));
      mine = true;
    }
    const pending = options.building.has(key) ? await options.building.get(key) : null;
    if (mine) buildCharge = pending?.buildCost ?? pending?.charged ?? 0;
    if (mine && !pending?.infra) extra.builtMemory = memoryKey(sender, context.id);
    if (pending?.infra) { options.building.delete(key); return stop(pending.infra); }
    const memory = loadMemory(options.dir, sender, context.id);
    Object.assign(extra, { sender, records: memory.records.length, buildCost: memory.buildCost, buildMs: memory.buildMs });
    if (arm === 'memory-all') {
      shared = memory.records.map((r, i) => renderRecord(r, i)).join('\n');
      label = 'shared project memory, every record';
    } else {
      const ask = `${context.task}\n\nShared project memory index (entity: attributes):\n${memoryIndex(memory.records)}\n\n` +
        `Release checklist:\n${checklist(context)}\n`;
      const first = await once(receiver, MEMORY_QUERY_SYSTEM, ask);
      if (first.infra) return stop(first.infra);
      const queries = queriesOf(first.reply);
      shared = searchMemory(memory.records, queries.length ? queries : [context.task], 40).join('\n');
      label = 'shared project memory, records matching your queries';
      Object.assign(extra, { queries, queriesFallback: !queries.length });
    }
  } else if (arm === 'packet') {
    const writer = await once(sender, PACKET_SYSTEM, `Shared work log:\n${renderLog2(context)}\n`);
    if (writer.infra) return stop(writer.infra);
    shared = writer.reply;
    label = `hand-off note from the previous agent`;
    extra = { packetChars: writer.reply.length, sender };
  }
  const text = shared === undefined ? message2(context, arm)
    : `${context.task}\n\nShared work log (${label}):\n${shared}\n\nRelease checklist:\n${checklist(context)}\n`;
  const answer = await once(receiver, SYSTEM2, text);
  if (answer.infra) return stop(answer.infra);
  const g = gradeReply2(context, answer.reply);
  return {
    accuracy: g.accuracy, byKind: g.byKind, fabricated: g.fabricated, failed: !g.parsed, ...extra,
    netInput: calls.reduce((s, c) => s + (c.netInput ?? 0), 0), output: calls.reduce((s, c) => s + (c.output ?? 0), 0),
    cost: calls.reduce((s, c) => s + (c.cost ?? 0), 0), charged: charged(), ms: calls.reduce((s, c) => s + c.ms, 0),
    calls: calls.length, reply: answer.reply.slice(0, 6000),
  };
}

async function pool(tasks, size) {
  let next = 0;
  const workers = Array.from({ length: Math.min(size, tasks.length) }, async () => {
    while (next < tasks.length) { const task = tasks[next++]; await task(); }
  });
  await Promise.all(workers);
}

/** The test-seed run: contexts x arms, run in parallel, resumable, with a list-price cap. */
export async function pilot2(options) {
  const base = JSON.parse(readFileSync(join(options.dir, 'bridge-baseline.json'), 'utf8'));
  const path = join(options.dir, 'bridge2-test-rows.jsonl');
  // A limit notice that was once graded as an answer is not done either: it runs again.
  const done = new Set(countedRows(load(path)).map(r => `${r.receiver}|${r.context}|${r.arm}`));
  // Rows written before `charged` existed count their per-hand-off cost. A memory whose build no row
  // carries (an interrupted run, or rows from before `builtMemory`) is charged here, once.
  const prior = load(path);
  const carried = new Set(prior.map(r => r.builtMemory).filter(Boolean));
  let spent = prior.reduce((s, r) => s + (r.charged ?? r.cost ?? 0), 0) +
    savedMemories(options.dir).filter(m => !carried.has(m.key)).reduce((s, m) => s + (m.buildCost ?? 0), 0);
  let stopped = null;
  const tasks = [];
  for (const receiver of options.receivers) {
    const sender = receiver === 'fable' ? 'astra' : 'fable';
    for (let k = 0; k < options.contexts; k += 1) {
      const context = makeContext2(TEST_SEED_BASE + (receiver === 'fable' ? 0 : 1000) + k, options.tokens);
      for (const arm of options.arms) {
        if (arm === 'none' && k >= 6) continue;
        if (done.has(`${receiver}|${context.id}|${arm}`)) continue;
        tasks.push(async () => {
          if (stopped) return;
          if (spent > options.maxUsd) { stopped = `Spend cap reached: $${spent.toFixed(2)}`; return; }
          if (options.dryRun) { console.log(`${receiver} ${context.id} ${arm}`); return; }
          const row = { receiver, context: context.id, seed: context.seed, tokens: context.tokens, arm,
            ...(await runArm2(receiver, context, arm, base, options, sender)) };
          spent += row.charged ?? row.cost ?? 0;
          appendFileSync(path, jsonLine(row) + '\n');
          console.log(terminalLine(`${receiver} ${context.id} ${arm} ${row.infra ? 'INFRA ' + row.infra.slice(0, 80) : `acc=${row.accuracy.toFixed(2)} $${row.cost.toFixed(3)} ${row.ms}ms`} total=$${spent.toFixed(2)}`));
          if (isLimit(row.infra)) stopped = row.infra;
        });
      }
    }
  }
  await pool(tasks, options.parallel);
  if (stopped) console.log(terminalLine(`stopped: ${stopped}`));
  return { spent, stopped };
}

/** Rows that count: no infrastructure failure, no limit notice in place of an answer, the last run of each arm. */
export function countedRows(all) {
  const last = new Map();
  for (const r of all) {
    if (r.infra || LIMIT_REPLY.test(String(r.reply ?? ''))) continue;
    last.set(`${r.receiver}|${r.context}|${r.arm}`, r);
  }
  return [...last.values()];
}

export function report2(dir, file = 'bridge2-rows.jsonl') {
  const rows = countedRows(load(join(dir, file)));
  const out = {};
  for (const arm of ['full', 'pull', 'packet', 'memory', 'memory-all', 'oracle', 'lexical', 'none']) {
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
  for (const arm of ['pull', 'packet', 'memory', 'memory-all', 'oracle']) out[`${arm}-full`] = pair(arm, 'full');
  out['oracle-lexical'] = pair('oracle', 'lexical');
  const costPair = arm => {
    const by = new Map(rows.map(r => [`${r.receiver}|${r.context}|${r.arm}`, r]));
    return pairedInterval(rows.filter(r => r.arm === arm).map(r => by.get(`${r.receiver}|${r.context}|full`) && r.cost - by.get(`${r.receiver}|${r.context}|full`).cost).filter(x => x !== undefined));
  };
  for (const arm of ['pull', 'packet', 'memory', 'memory-all', 'oracle']) out[`${arm}-full cost`] = costPair(arm);
  return out;
}

const RECEIVERS = ['fable', 'astra'];
const ARMS2 = ['full', 'pull', 'packet', 'memory', 'memory-all', 'oracle', 'lexical', 'none'];

/** A comma list from the command line, every item one of `allowed`; undefined when absent. */
export function listArg(text, allowed, flag) {
  if (text === undefined) return undefined;
  const items = String(text).split(',');
  const bad = items.find(item => !allowed.includes(item));
  if (bad !== undefined) throw new Error(`${flag}: unknown value ${terminalLine(bad)} (allowed: ${allowed.join(', ')})`);
  return items;
}

async function main() {
  const args = process.argv.slice(2);
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const dir = benchDir(value('--dir'), DIR);
  mkdirSync(dir, { recursive: true });
  // Every file the run writes must stay inside the benchmark folder, links and junctions followed.
  for (const name of ['bridge2-rows.jsonl', 'bridge2-test-rows.jsonl', 'memory']) insideBench(join(dir, name), DIR);
  const receivers = listArg(value('--receivers'), RECEIVERS, '--receivers');
  const arms = listArg(value('--arms'), ARMS2, '--arms');
  if (args.includes('--report')) { console.log(terminalJson(report2(dir, benchFile(value('--file') ?? 'bridge2-rows.jsonl')))); return; }
  if (args.includes('--pilot')) {
    const r = await pilot2({ dir, dryRun: args.includes('--dry-run'), receivers: receivers ?? RECEIVERS,
      arms: arms ?? ['full', 'pull', 'packet', 'oracle', 'none'], contexts: Number(value('--contexts') ?? 30),
      tokens: Number(value('--tokens') ?? 48000), parallel: Number(value('--parallel') ?? 8), maxUsd: Number(value('--max-usd') ?? 130) });
    console.log(terminalJson(r));
    return;
  }
  if (args.includes('--smoke')) {
    const plan = value('--plan')?.split(',').map(p => p.split(':').map(Number));
    await smoke({ dir, dryRun: args.includes('--dry-run'), receivers, arms, plan });
    return;
  }
  throw new Error('Use --smoke or --report.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => { console.error(terminalLine(String(error.message))); process.exitCode = 1; });
}
