// The spend log: one JSON line per benchmark run (one agent call in one arm). It holds
// numbers, flags and names only (date, arm, agent, model, tokens, cost, time, scores),
// never transcript or answer text, and lives under the Git-ignored .context-ledger/.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const defaultSpendLog = join(fileURLToPath(new URL('../..', import.meta.url)), '.context-ledger', 'benchmarks', 'handoff-spend.jsonl');

const count = value => (Number.isFinite(value) && value >= 0 ? Math.round(value) : 0);

/** Build a log row from a run. Only the listed fields are kept, so no text can slip in. */
export function spendRow({ date, runId, index, position, arm, agent, model, timeoutS, result, gradeA, gradeB }) {
  const crossToolCalls = result.crossToolCalls ?? 0;
  const offToolCalls = result.offToolCalls ?? 0;
  const valid = Boolean(result.ok) && !result.timedOut && offToolCalls === 0 && crossToolCalls === 0;
  return {
    v: 1,
    date,
    runId,
    index,
    position,
    arm,
    agent,
    model,
    timeoutS,
    ok: Boolean(result.ok),
    timedOut: Boolean(result.timedOut),
    limited: Boolean(result.limited),
    offToolCalls,
    crossToolCalls,
    valid,
    tokens: { input: count(result.tokens?.input), cached: count(result.tokens?.cached), output: count(result.tokens?.output) },
    costUsd: typeof result.costUsd === 'number' && Number.isFinite(result.costUsd) ? result.costUsd : null,
    ms: count(result.ms),
    score: { b: gradeB.score, a: gradeA.score, total: gradeB.total },
    facts: Object.fromEntries(Object.entries(gradeB.results).map(([key, right]) => [key, Boolean(right)])),
    graderDisagreements: Object.keys(gradeB.results).filter(key => Boolean(gradeA.results[key]) !== Boolean(gradeB.results[key])).length,
  };
}

export async function appendSpend(path, row) {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify(row) + '\n');
}

export async function readSpend(path) {
  const text = await readFile(path, 'utf8').catch(error => (error.code === 'ENOENT' ? '' : Promise.reject(error)));
  return text.split('\n').flatMap(line => {
    try {
      const row = JSON.parse(line);
      return row?.v === 1 ? [row] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Card G10b: the rows of pairs that finished: both arms of the same run, neither stopped by a
 * subscription limit. A pair cut short says nothing about either arm. It stays in the log.
 */
export function completePairs(rows) {
  const key = row => JSON.stringify([row.runId, row.index]);
  const arms = new Map();
  for (const row of rows) {
    if (!arms.has(key(row))) arms.set(key(row), new Set());
    if (!row.limited) arms.get(key(row)).add(row.arm);
  }
  return rows.filter(row => arms.get(key(row)).size === 2);
}

const range = values => (values.length ? [Math.min(...values), Math.max(...values)] : null);
const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const round = (value, digits = 0) => (value === null ? null : Number(value.toFixed(digits)));

/**
 * Aggregates per agent, model and arm. Time and token means are over valid runs only.
 * Scores and pass rates are over all runs, with a failed, timed-out or invalid run
 * counting as 0, so an arm cannot look better by failing its hard runs.
 */
export function summarize(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.agent, row.model, row.arm]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(group => {
    const valid = group.filter(row => row.valid);
    const scored = group.map(row => (row.valid ? row.score.b : 0));
    const total = group[0].score.total;
    const factKeys = Object.keys(group[0].facts);
    // Spend counts every run that reported a cost, valid or not; the mean is per valid run.
    const costs = group.map(row => row.costUsd).filter(value => value !== null);
    const validCosts = valid.map(row => row.costUsd).filter(value => value !== null);
    return {
      agent: group[0].agent,
      model: group[0].model,
      arm: group[0].arm,
      runs: group.length,
      valid: valid.length,
      failed: group.filter(row => !row.ok).length,
      timedOut: group.filter(row => row.timedOut).length,
      invalid: group.filter(row => row.ok && !row.timedOut && !row.valid).length,
      meanMs: round(mean(valid.map(row => row.ms))),
      // Lowest and highest: the spread behind each mean, over the same runs.
      range: { ms: range(valid.map(row => row.ms)), input: range(valid.map(row => row.tokens.input)), score: range(scored) },
      meanTokens: {
        input: round(mean(valid.map(row => row.tokens.input))),
        cached: round(mean(valid.map(row => row.tokens.cached))),
        output: round(mean(valid.map(row => row.tokens.output))),
      },
      costUsd: {
        total: costs.length ? round(costs.reduce((a, b) => a + b, 0), 4) : null, reported: costs.length,
        meanValid: round(mean(validCosts), 4), reportedValid: validCosts.length,
      },
      meanScore: round(mean(scored), 2),
      total,
      meanScoreA: round(mean(group.map(row => (row.valid ? row.score.a : 0))), 2),
      fullPassRate: round(mean(group.map(row => (row.valid && row.score.b === total ? 1 : 0))), 2),
      factPassRate: Object.fromEntries(factKeys.map(key => [key, round(mean(group.map(row => (row.valid && row.facts[key] ? 1 : 0))), 2)])),
      meanGraderDisagreements: round(mean(group.map(row => row.graderDisagreements)), 2),
    };
  });
}

const spread = pair => (pair ? `${pair[0]} to ${pair[1]}` : '-');

export function formatSummary(summary) {
  if (!summary.length) return 'No benchmark runs logged yet.';
  return summary.map(group => [
    `${group.agent} ${group.model} ${group.arm}: ${group.valid}/${group.runs} valid (${group.failed} failed, ${group.timedOut} timed out, ${group.invalid} invalid)`,
    `  score ${group.meanScore}/${group.total} by grader B (A ${group.meanScoreA}), full pass ${group.fullPassRate}, grader disagreements per run ${group.meanGraderDisagreements}`,
    `  lowest to highest: score ${spread(group.range.score)}, ${spread(group.range.ms)} ms, tokens in ${spread(group.range.input)}`,
    `  mean ${group.meanMs ?? '-'} ms, tokens in ${group.meanTokens.input ?? '-'} (cached ${group.meanTokens.cached ?? '-'}), out ${group.meanTokens.output ?? '-'}, ` +
      `cost ${group.costUsd.total === null ? 'not reported'
        : `$${group.costUsd.total} total over ${group.costUsd.reported} run(s), mean ${group.costUsd.meanValid === null ? '-' : `$${group.costUsd.meanValid}`} per valid run`}`,
    `  per fact: ${Object.entries(group.factPassRate).map(([key, rate]) => `${key} ${rate}`).join(', ')}`,
  ].join('\n')).join('\n');
}

/** The summary of the complete pairs, and what the calls left out of it cost (card G10b). */
export function reportRows(rows) {
  const complete = completePairs(rows);
  const left = rows.filter(row => !complete.includes(row));
  if (!left.length) return formatSummary(summarize(complete));
  const known = left.map(row => row.costUsd).filter(value => value !== null);
  const unknown = left.length - known.length;
  return [
    complete.length ? formatSummary(summarize(complete)) : 'No complete pair to summarize.',
    `Left out: ${left.length} call(s) of unfinished pairs, $${known.reduce((sum, value) => sum + value, 0).toFixed(4)}` +
      `${unknown ? ` and ${unknown} call(s) that reported no cost` : ''}.`,
  ].join('\n');
}
