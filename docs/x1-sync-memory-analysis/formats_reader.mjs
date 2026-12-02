// Does the reader answer as well from entity blocks as from X1's rows? One reader call per context and
// arm, on the saved X1 v2 memories, with X1's own task, checklist, system prompt, CLI call and grader.
// It spends Fable and Astra subscription limits: run it only with Ruslan's yes.
//
//   node formats_reader.mjs <rows file> --dry-run              payload sizes only, no model call
//   node formats_reader.mjs <rows file> --run [--only fable|astra] [--limit N] [--arms blocks,blocks-nosrc]
//                                                              paid reader calls; nothing is called without --run
//   node formats_reader.mjs <rows file> --verify               regrade X1's stored replies with this X1 code
//   node formats_reader.mjs <rows file> --report               aggregate table, with X1's memory-all as "rows"
//
// The rows file holds replies, so it stays outside Git (use the scratchpad). The "rows" arm is X1's
// memory-all (memory.mjs renderRecord); its results are read from X1's own bridge2-test-rows.jsonl.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { BENCH, BRIDGE as root } from './x1paths.mjs';
const { call, isLimit, LIMIT_REPLY } = await import(root + 'cli.mjs');
const { gradeReply2 } = await import(root + 'grade2.mjs');
const { makeContext2 } = await import(root + 'items2.mjs');
const { loadMemory, renderRecord } = await import(root + 'memory.mjs');
const { SYSTEM2 } = await import(root + 'run2.mjs');
const { modelledCost, pairedInterval } = await import(root + 'stats.mjs');

const val = v => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
function blocks(records, withSources) {
  const by = new Map();
  for (const r of records) (by.get(String(r.entity)) ?? by.set(String(r.entity), []).get(String(r.entity))).push(r);
  return [...by].map(([entity, list]) => `## ${entity}\n` + list.map(r => {
    const tags = [(r.scope ?? 'none') === 'none' ? '' : r.scope, (r.status ?? 'current') === 'current' ? '' : r.status].filter(Boolean).join(', ');
    const was = Array.isArray(r.history) && r.history.length ? ` [was ${r.history.map(val).join(' -> ')}]` : '';
    const src = withSources && Array.isArray(r.source) && r.source.length ? ` {${r.source.join(',')}}` : '';
    return `- ${r.attribute}: ${val(r.value)}${tags ? ` (${tags})` : ''}${was}${src}`;
  }).join('\n')).join('\n');
}
const KEY = 'grouped by entity; a fact is current and unscoped unless round brackets say otherwise; earlier values follow "was"';
const ARMS = {
  rows: { label: 'shared project memory, every record', render: rs => rs.map((r, i) => renderRecord(r, i)).join('\n') },
  blocks: { label: `shared project memory, every record, ${KEY}; source lines in braces`, render: rs => blocks(rs, true) },
  'blocks-nosrc': { label: `shared project memory, every record, ${KEY}`, render: rs => blocks(rs, false) },
};
const checklist = context => context.questions.map(q => `${q.id} (${q.format}): ${q.question}`).join('\n');
const message = (context, records, arm) =>
  `${context.task}\n\nShared work log (${ARMS[arm].label}):\n${ARMS[arm].render(records)}\n\nRelease checklist:\n${checklist(context)}\n`;

// Fable reads Astra's memories of seeds 60000-60005; Astra reads Fable's memories of 61000-61004 (as in X1 v2).
const PLAN = [...[0, 1, 2, 3, 4, 5].map(k => ['fable', 'astra', 60000 + k]), ...[0, 1, 2, 3, 4].map(k => ['astra', 'fable', 61000 + k])];
const load = path => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const good = r => !r.infra && !LIMIT_REPLY.test(String(r.reply ?? ''));

const args = process.argv.slice(2);
const file = args[0];
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
if (!file) throw new Error('Give the rows file as the first argument.');

if (args.includes('--report')) {
  const mine = load(file).filter(good);
  const x1 = load(`${BENCH}/bridge2-test-rows.jsonl`).filter(r => r.arm === 'memory-all' && good(r)).map(r => ({ ...r, arm: 'rows' }));
  const last = new Map();
  for (const r of [...x1, ...mine]) last.set(`${r.receiver}|${r.context}|${r.arm}`, r);
  const rows = [...last.values()];
  const mean = xs => xs.reduce((s, x) => s + x, 0) / xs.length;
  console.log('| Reader | Arm | Contexts | Accuracy | Net input tokens | Cost per hand-off | Mean time | Accuracy against rows (paired) |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const receiver of ['fable', 'astra']) {
    for (const arm of Object.keys(ARMS)) {
      const rs = rows.filter(r => r.receiver === receiver && r.arm === arm);
      if (!rs.length) continue;
      const base = new Map(rows.filter(r => r.receiver === receiver && r.arm === 'rows').map(r => [r.context, r]));
      const diffs = rs.filter(r => base.has(r.context)).map(r => r.accuracy - base.get(r.context).accuracy);
      const iv = arm === 'rows' || diffs.length < 2 ? null : pairedInterval(diffs);
      // Every context the same is no variance at all, not a tight interval: say so instead of printing [0, 0].
      const pair = !iv ? '–' : diffs.every(d => d === 0) ? 'no difference in any context' : `${iv.mean.toFixed(3)} [${iv.low.toFixed(3)}, ${iv.high.toFixed(3)}]`;
      console.log(`| ${receiver} | ${arm} | ${rs.length} | ${mean(rs.map(r => r.accuracy)).toFixed(3)} | ${mean(rs.map(r => r.netInput)).toFixed(0)} | $${mean(rs.map(r => r.cost)).toFixed(3)} | ${(mean(rs.map(r => r.ms)) / 1000).toFixed(1)} s | ${pair} |`);
    }
  }
  const missed = rows.filter(r => r.arm !== 'rows' && r.accuracy < 1);
  for (const r of missed) console.log(`miss: ${r.receiver} ${r.context} ${r.arm} ${r.accuracy.toFixed(2)} ${JSON.stringify(Object.fromEntries(Object.entries(r.byKind).filter(([, v]) => v < 1)))}`);
} else if (args.includes('--verify')) {
  // The snapshot must be the code that made the saved rows: regrade X1's stored memory-all replies with it.
  let same = 0, n = 0;
  for (const r of load(`${BENCH}/bridge2-test-rows.jsonl`).filter(r => r.arm === 'memory-all' && good(r))) {
    const g = gradeReply2(makeContext2(r.seed, r.tokens), r.reply);
    n += 1;
    same += Math.abs(g.accuracy - r.accuracy) < 1e-9 ? 1 : 0;
  }
  console.log(`regraded ${n} stored memory-all replies, ${same} match their stored accuracy`);
} else {
  if (!args.includes('--run') && !args.includes('--dry-run')) throw new Error('Nothing run. Add --run to make the paid reader calls, or use --dry-run, --report or --verify.');
  // The fixed input overhead of each CLI, measured by X1; a dry run makes no call and needs none.
  const base = args.includes('--dry-run') ? null : JSON.parse(readFileSync(`${BENCH}/bridge-baseline.json`, 'utf8'));
  const arms = (flag('--arms') ?? 'blocks,blocks-nosrc').split(',');
  const only = flag('--only');
  const limit = Number(flag('--limit') ?? 99);
  const done = new Set(load(file).filter(good).map(r => `${r.receiver}|${r.context}|${r.arm}`));
  let spent = 0;
  const seen = {};
  outer: for (const [receiver, sender, seed] of PLAN) {
    if (only && receiver !== only) continue;
    seen[receiver] = (seen[receiver] ?? 0) + 1;
    if (seen[receiver] > limit) continue;
    const context = makeContext2(seed, 48000);
    const memory = loadMemory(BENCH, sender, context.id);
    for (const arm of arms) {
      const text = message(context, memory.records, arm);
      if (args.includes('--dry-run')) { console.log(`${receiver} ${context.id} ${arm} ${text.length} chars`); continue; }
      if (done.has(`${receiver}|${context.id}|${arm}`)) continue;
      const result = await call(receiver, { system: SYSTEM2, message: text, maxUsd: 0.5 });
      const row = { receiver, sender, context: context.id, arm, payloadChars: text.length, ms: result.ms };
      if (result.infra) {
        appendFileSync(file, JSON.stringify({ ...row, infra: result.infra }) + '\n');
        console.log(`${receiver} ${context.id} ${arm} INFRA ${String(result.infra).slice(0, 100)}`);
        if (isLimit(result.infra)) { console.log('stopped: usage limit'); break outer; }
        continue;
      }
      const netInput = Math.max(0, result.input - base[receiver].baseline);
      const cost = modelledCost(receiver, { netInput, output: result.output });
      const g = gradeReply2(context, result.reply);
      spent += cost;
      appendFileSync(file, JSON.stringify({ ...row, accuracy: g.accuracy, byKind: g.byKind, fabricated: g.fabricated,
        failed: !g.parsed, netInput, output: result.output, cost, reply: result.reply.slice(0, 6000) }) + '\n');
      console.log(`${receiver} ${context.id} ${arm} acc=${g.accuracy.toFixed(2)} net=${netInput} $${cost.toFixed(3)} ${result.ms}ms total=$${spent.toFixed(2)}`);
    }
  }
}
