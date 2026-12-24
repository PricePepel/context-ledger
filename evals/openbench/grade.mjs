// O1: grade the open-model rows with X1's own grader and print the tables for docs/evals.md.
//
//   node evals/openbench/grade.mjs --x1 <X1 worktree> [--rows a.jsonl,b.jsonl] [--inputs inputs.json]
//                                  [--summary out.json] [--dev]
//
// Each row's free-text replies are coerced to their items' types (score.mjs) and the object is
// graded by gradeReply2 against the context X1 regenerates from its seed. --dev reports parse
// rates only and never calls the grader: the dev context shares a test context's questions.
// Only aggregates are printed or written; replies stay in the Git-ignored rows.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { visibleText } from '../../src/text.mjs';
import { TOKENS, loadX1 } from './export.mjs';
import { ARM_ORDER, COMPARISONS, CONTROLS, EXPLORATORY, asReply, coerce, compare, summarize, wellFormed } from './score.mjs';

const BENCH = '.context-ledger/benchmarks/openbench';

/**
 * X1's grading code must be the code the contexts were exported with: grading regenerates each
 * context from its seed, and the X1 worktree moves on (it held three branches in one day).
 */
export function checkX1(x1, commit, run = execFileSync) {
  try {
    run('git', ['-C', x1, 'diff', '--quiet', commit, '--', 'evals/bridge'], { stdio: 'ignore' });
  } catch {
    throw new Error(`X1's evals/bridge in ${x1} differs from ${commit}, the commit the contexts were exported from; ` +
      `grade from a worktree at that commit (git worktree add --detach <folder> ${commit})`);
  }
}

/** The input's fingerprint, as latent_bench.run writes it into every row. */
export const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

/**
 * One outcome per (context, arm): the last successful row for this input, else the last failure.
 * Rows made from another input are counted and left out.
 */
export function current(rows, inputs) {
  const best = new Map();
  let stale = 0;
  for (const row of rows) {
    if (inputs && row.inputs !== inputs) { stale += 1; continue; }
    const id = `${row.key}|${row.arm}`;
    if (!row.error || !best.has(id) || best.get(id).error) best.set(id, row);
  }
  return { rows: [...best.values()], stale };
}

/** Rows of a JSONL text; a torn last line (a run killed mid-write) is dropped, as latent_bench.run does. */
export function parseRows(text) {
  const lines = text.split('\n').filter(l => l.trim());
  return lines.flatMap((line, i) => {
    try { return [JSON.parse(line)]; } catch (e) {
      if (i === lines.length - 1) return [];
      throw e;
    }
  });
}

const parseRate = (questions, replies) =>
  questions.filter(q => wellFormed(q.format, coerce(q.format, replies?.[q.id]))).length / questions.length;

export function gradeRows(x1mod, inputs, rows, { dev = false } = {}) {
  const byKey = new Map(inputs.contexts.map(c => [c.key, c]));
  const graded = [], errors = [];
  for (const row of rows) {
    const input = byKey.get(row.key);
    if (!input || Boolean(input.dev) !== dev) continue;
    if (row.error) { errors.push({ key: row.key, arm: row.arm, error: row.error }); continue; }
    const costs = { buildMs: row.buildMs, answerMs: row.answerMs, peakGiB: row.peakGiB, kvMiB: row.kvMiB,
      memoryTokens: row.memoryTokens, gpuUsedMiB: row.gpuUsedMiB, weightsGiB: row.weightsGiB };
    const base = { key: row.key, writer: row.writer, arm: row.arm, parseRate: parseRate(input.questions, row.replies), ...costs };
    if (dev) { graded.push(base); continue; }   // the answer key is never consulted for the dev context
    const context = x1mod.makeContext2(input.seed, TOKENS);
    if (context.id !== row.context) throw new Error(`row ${row.key} is for ${row.context}, seed gives ${context.id}`);
    const g = x1mod.gradeReply2(context, asReply(input.questions, row.replies));
    graded.push({ ...base, accuracy: g.accuracy, fabricated: g.fabricated, items: g.items });
  }
  return { graded, errors };
}

const f2 = x => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(2) : '—');
const f0 = x => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(0) : '—');
const s1 = ms => (typeof ms === 'number' ? (ms / 1000).toFixed(1) : '—');

/** The exploratory comparisons, without a reading word: the rule was fixed only for the fixed ones. */
export const explore = graded => compare(graded, EXPLORATORY).map(({ word, ...rest }) => rest);

/** Exploratory rows carry no reading word: the rule was fixed only for the fixed comparisons. */
function comparisonRows(comparisons, words = true) {
  return comparisons.map(c => {
    const i = c.interval;
    return `| \`${c.arm}\` − \`${c.against}\` | ${i ? i.n : 0} | ${i ? f2(i.mean) : '—'} | ${i ? `${f2(i.low)} to ${f2(i.high)}` : '—'} |${words ? ` ${c.word} |` : ''}`;
  });
}

export function tables(summary, comparisons, exploratory = []) {
  const arms = ARM_ORDER.filter(a => summary[a]);
  const lines = ['| Arm | Contexts | Accuracy | Fabricated | Parse rate | Build (s) | Answer (ms) | Peak torch GPU (GiB) | vLLM GPU used (GiB) | KV (MiB) | Memory tokens |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const a of arms) {
    const s = summary[a];
    lines.push(`| \`${a}\` | ${s.contexts} | ${f2(s.accuracy)} | ${f2(s.fabricated)} | ${f2(s.parseRate)} | ${s1(s.buildMs)} | ${f0(s.answerMs)} | ${s.peakGiB > 0 ? f2(s.peakGiB) : '—'} | ${s.gpuUsedMiB ? (s.gpuUsedMiB / 1024).toFixed(1) : '—'} | ${f0(s.kvMiB)} | ${f0(s.memoryTokens)} |`);
  }
  const head = ['| Comparison | Contexts | Mean difference | 95% interval | Reading |', '| --- | --- | --- | --- | --- |'];
  const bare = ['| Comparison | Contexts | Mean difference | 95% interval |', '| --- | --- | --- | --- |'];
  if (comparisons.length) lines.push('', 'Fixed comparisons:', '', ...head, ...comparisonRows(comparisons));
  if (exploratory.length) lines.push('', 'Exploratory (no reading word is claimed from these):', '', ...bare, ...comparisonRows(exploratory, false));
  const kinds = [...new Set(arms.flatMap(a => Object.keys(summary[a].byKind ?? {})))].sort();
  if (kinds.length) {
    lines.push('', `| Kind (items) | ${arms.map(a => `\`${a}\``).join(' | ')} |`, `| --- |${arms.map(() => ' --- |').join('')}`);
    for (const k of kinds) {
      const n = Math.max(...arms.map(a => summary[a].byKind[k]?.n ?? 0));
      lines.push(`| ${k} (${n}) | ${arms.map(a => f2(summary[a].byKind[k]?.accuracy)).join(' | ')} |`);
    }
  }
  return lines.join('\n');
}

/**
 * What `--summary` writes: aggregates only, no replies. The dev context has no comparisons, and the
 * exploratory ones never carry a reading word (O1 review round 4).
 */
export function summaryObject({ x1Commit, inputs, graded, errors, dev = false }) {
  const ran = new Set(graded.map(row => row.arm));
  const controls = CONTROLS.filter(pair => pair.every(arm => ran.has(arm)));
  return {
    x1Commit, inputs, summary: summarize(graded),
    comparisons: dev ? [] : [...compare(graded, COMPARISONS), ...compare(graded, controls)],
    exploratory: dev ? [] : explore(graded),
    perContext: graded.map(({ key, writer, arm, accuracy, fabricated, parseRate }) => ({ key, writer, arm, accuracy, fabricated, parseRate })),
    failed: errors.map(({ key, arm }) => ({ key, arm })),
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    x1: { type: 'string' }, rows: { type: 'string' },
    inputs: { type: 'string', default: `${BENCH}/inputs.json` }, summary: { type: 'string' }, dev: { type: 'boolean', default: false },
  } });
  if (!values.x1) throw new Error('--x1 <X1 worktree> is required');
  const bytes = readFileSync(values.inputs);
  const inputs = JSON.parse(bytes.toString('utf8'));
  checkX1(values.x1, inputs.x1Commit);
  const x1mod = await loadX1(values.x1);
  // run-wsl.sh writes rows-<backend>-<dev|test>.jsonl
  const tag = values.dev ? 'dev' : 'test';
  const paths = values.rows ?? `${BENCH}/rows-torch-${tag}.jsonl,${BENCH}/rows-vllm-${tag}.jsonl`;
  const all = paths.split(',').filter(Boolean).flatMap(path => {
    try { return parseRows(readFileSync(path, 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  });
  const { rows, stale } = current(all, fingerprint(bytes));
  const { graded, errors } = gradeRows(x1mod, inputs, rows, { dev: values.dev });
  const result = summaryObject({ x1Commit: inputs.x1Commit, inputs: fingerprint(bytes), graded, errors, dev: values.dev });
  console.log(tables(result.summary, result.comparisons, result.exploratory));
  if (stale) console.log(`\n${stale} rows from another input were left out.`);
  if (errors.length) console.log(`\n${errors.length} rows failed: ${errors.map(e => visibleText(`${e.key}/${e.arm}`)).join(', ')}`);
  if (values.summary) writeFileSync(values.summary, JSON.stringify(result, null, 1) + '\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
