// X1: paired intervals over contexts, list-price cost, and the pass rule fixed in
// docs/evals/X1.md ("X1: pass rule"). Standard library only.

/** List prices per million tokens, checked 2026-11-30 on the official pricing pages. */
export const PRICES = {
  fable: { model: 'claude-fable-5-2', input: 8, output: 40, source: 'https://platform.claude.com/docs/en/about-claude/pricing' },
  astra: { model: 'gpt-6.2-astra', input: 8, output: 40, source: 'https://developers.openai.com/api/docs/pricing' },
};

/** Modelled plain-API cost of one call: net input uncached, output including reasoning. */
export function modelledCost(receiver, { netInput, output }) {
  const p = PRICES[receiver];
  return (Math.max(0, netInput) * p.input + output * p.output) / 1e6;
}

// Two-sided 97.5% quantiles of Student's t.
const T975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145,
  2.131, 2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];
export function t975(df) {
  if (df < 1) return NaN;
  if (df <= 30) return T975[df - 1];
  if (df <= 40) return 2.042 - (df - 30) * (2.042 - 2.021) / 10;
  if (df <= 60) return 2.021 - (df - 40) * (2.021 - 2.000) / 20;
  if (df <= 120) return 2.000 - (df - 60) * (2.000 - 1.980) / 60;
  return 1.960;
}

/** Mean and paired 95% t interval of per-context differences. */
export function pairedInterval(diffs) {
  const n = diffs.length;
  if (n === 0) return null;
  const mean = diffs.reduce((s, x) => s + x, 0) / n;
  if (n === 1) return { n, mean, low: -Infinity, high: Infinity };
  const sd = Math.sqrt(diffs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
  const half = t975(n - 1) * sd / Math.sqrt(n);
  return { n, mean, low: mean - half, high: mean + half };
}

/**
 * The verdict of one arm against `full`. rows: [{context, arm, accuracy, criticalAccuracy, cost, ms}],
 * one per (context, arm), only rows that count (no infrastructure failure).
 */
export function verdict(rows, arm) {
  const byContext = new Map();
  for (const row of rows) {
    if (!byContext.has(row.context)) byContext.set(row.context, {});
    byContext.get(row.context)[row.arm] = row;
  }
  const pairs = [...byContext.values()].filter(c => c.full && c[arm]);
  const diff = key => pairedInterval(pairs.map(c => c[arm][key] - c.full[key]));
  const out = { arm, contexts: pairs.length, accuracy: diff('accuracy'), critical: diff('criticalAccuracy'),
    cost: diff('cost'), ms: diff('ms') };
  if (pairs.length < 2) return { ...out, word: 'no verdict' };
  const accurate = out.accuracy.low > -0.05;
  const cheaper = out.cost.high < 0;
  const keepsCritical = out.critical.low > -0.10;
  if (accurate && cheaper && keepsCritical) out.word = 'wins';
  else if (out.accuracy.high < -0.05 || !(out.cost.mean < 0)) out.word = 'loses';
  else out.word = 'inconclusive';
  return out;
}

/** Validity gates, checked before any verdict is read. */
export function gates(rows, failures) {
  const mean = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
  const full = mean(rows.filter(r => r.arm === 'full').map(r => r.accuracy));
  const none = mean(rows.filter(r => r.arm === 'none').map(r => r.accuracy));
  const failureRate = {};
  for (const arm of new Set([...rows.map(r => r.arm), ...failures.map(f => f.arm)])) {
    // Model failures (unparseable reply, refusal) are rows scored zero; infrastructure
    // failures are not rows. Both count against the gate.
    const counted = rows.filter(r => r.arm === arm);
    const infra = failures.filter(f => f.arm === arm).length;
    const bad = infra + counted.filter(r => r.failed).length;
    failureRate[arm] = bad / Math.max(1, counted.length + infra);
  }
  const pass = (full === null || full >= 0.90) && (none === null || none <= 0.05) &&
    Object.values(failureRate).every(rate => rate <= 0.05);
  return { full, none, failureRate, pass };
}
