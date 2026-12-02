// O1: grade the open-model rows with X1's own grader and print the tables for docs/evals.md.
//
//   node evals/openbench/grade.mjs --x1 <X1 worktree> [--rows a.jsonl,b.jsonl] [--inputs inputs.json]
//                                  [--summary out.json] [--dev]
//
// Each row's free-text replies are coerced to their items' types (score.mjs) and the object is
// graded by gradeReply2 against the context X1 regenerates from its seed. Only aggregates are
// printed or written; replies stay in the Git-ignored rows.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { TOKENS, loadX1 } from './export.mjs';
import { ARM_ORDER, asReply, coerce, compare, summarize, wellFormed } from './score.mjs';

const BENCH = '.context-ledger/benchmarks/openbench';

export function gradeRows(x1mod, inputs, rows, { dev = false } = {}) {
  const byKey = new Map(inputs.contexts.map(c => [c.key, c]));
  const graded = [], errors = [];
  for (const row of rows) {
    const input = byKey.get(row.key);
    if (!input || Boolean(input.dev) !== dev) continue;
    if (row.error) { errors.push({ key: row.key, arm: row.arm, error: row.error }); continue; }
    const context = x1mod.makeContext2(input.seed, TOKENS);
    if (context.id !== row.context) throw new Error(`row ${row.key} is for ${row.context}, seed gives ${context.id}`);
    const g = x1mod.gradeReply2(context, asReply(input.questions, row.replies));
    const formed = input.questions.filter(q => wellFormed(q.format, coerce(q.format, row.replies?.[q.id]))).length;
    graded.push({ key: row.key, writer: row.writer, arm: row.arm, accuracy: g.accuracy, fabricated: g.fabricated,
      items: g.items, parseRate: formed / input.questions.length, buildMs: row.buildMs, answerMs: row.answerMs,
      peakGiB: row.peakGiB, kvMiB: row.kvMiB, memoryTokens: row.memoryTokens, gpuUsedMiB: row.gpuUsedMiB });
  }
  return { graded, errors };
}

const f2 = x => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(2) : '—');
const f0 = x => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(0) : '—');
const s1 = ms => (typeof ms === 'number' ? (ms / 1000).toFixed(1) : '—');

export function tables(summary, comparisons) {
  const arms = ARM_ORDER.filter(a => summary[a]);
  const lines = ['| Arm | Contexts | Accuracy | Fabricated | Parse rate | Build (s) | Answer (ms) | Peak GPU (GiB) | KV (MiB) | Memory tokens |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const a of arms) {
    const s = summary[a];
    const peak = s.peakGiB > 0 ? f2(s.peakGiB) : (s.gpuUsedMiB ? `${(s.gpuUsedMiB / 1024).toFixed(1)} used (vLLM)` : '—');
    lines.push(`| \`${a}\` | ${s.contexts} | ${f2(s.accuracy)} | ${f2(s.fabricated)} | ${f2(s.parseRate)} | ${s1(s.buildMs)} | ${f0(s.answerMs)} | ${peak} | ${f0(s.kvMiB)} | ${f0(s.memoryTokens)} |`);
  }
  lines.push('', '| Comparison | Contexts | Mean difference | 95% interval | Reading |', '| --- | --- | --- | --- | --- |');
  for (const c of comparisons) {
    const i = c.interval;
    lines.push(`| \`${c.arm}\` − \`${c.against}\` | ${i ? i.n : 0} | ${i ? f2(i.mean) : '—'} | ${i ? `${f2(i.low)} to ${f2(i.high)}` : '—'} | ${c.word} |`);
  }
  const kinds = [...new Set(arms.flatMap(a => Object.keys(summary[a].byKind)))].sort();
  lines.push('', `| Kind (items) | ${arms.map(a => `\`${a}\``).join(' | ')} |`, `| --- |${arms.map(() => ' --- |').join('')}`);
  for (const k of kinds) {
    const n = Math.max(...arms.map(a => summary[a].byKind[k]?.n ?? 0));
    lines.push(`| ${k} (${n}) | ${arms.map(a => f2(summary[a].byKind[k]?.accuracy)).join(' | ')} |`);
  }
  return lines.join('\n');
}

async function main() {
  const { values } = parseArgs({ options: {
    x1: { type: 'string' }, rows: { type: 'string' },
    inputs: { type: 'string', default: `${BENCH}/inputs.json` }, summary: { type: 'string' }, dev: { type: 'boolean', default: false },
  } });
  if (!values.x1) throw new Error('--x1 <X1 worktree> is required');
  const x1mod = await loadX1(values.x1);
  const inputs = JSON.parse(readFileSync(values.inputs, 'utf8'));
  // run-wsl.sh writes rows-<backend>-<dev|test>.jsonl
  const tag = values.dev ? 'dev' : 'test';
  const paths = values.rows ?? `${BENCH}/rows-torch-${tag}.jsonl,${BENCH}/rows-vllm-${tag}.jsonl`;
  const rows = paths.split(',').filter(Boolean).flatMap(path => {
    try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  });
  const { graded, errors } = gradeRows(x1mod, inputs, rows, { dev: values.dev });
  const summary = summarize(graded);
  const comparisons = compare(graded);
  console.log(tables(summary, comparisons));
  if (errors.length) console.log(`\n${errors.length} rows failed: ${errors.map(e => `${e.key}/${e.arm}`).join(', ')}`);
  if (values.summary) {
    const perContext = graded.map(({ key, writer, arm, accuracy, fabricated, parseRate }) => ({ key, writer, arm, accuracy, fabricated, parseRate }));
    writeFileSync(values.summary, JSON.stringify({ x1Commit: inputs.x1Commit, summary, comparisons, perContext,
      failed: errors.map(({ key, arm }) => ({ key, arm })) }, null, 1) + '\n');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
