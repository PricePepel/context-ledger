// O1 scoring helpers (docs/evals.md, "O1 — Open models sharing project memory"). Pure functions:
// the grader itself is X1's gradeReply2, passed in by grade.mjs.

/** The comparisons fixed before the run: [arm, against]. These carry the reading words. */
export const COMPARISONS = [
  ['team', 'text3'], ['team_think', 'team'], ['team_sealed', 'none3'],
  ['bridge', 'text15'], ['bridge', 'text3'], ['bridge', 'bridge_zero'], ['bridge', 'bridge_wrong'],
  ['text7', 'text3'],
];
/** O1b's comparisons, fixed in docs/evals/O1b.md before its run; read with the same words. */
export const CONTROLS = [
  ['chunk15', 'text15'], ['bridge', 'chunk15'], ['chunk15_one', 'chunk15'], ['bridge_one', 'bridge'],
  ['pick15', 'text15'], ['pick15', 'lex15'], ['pick15', 'bridge'], ['pick15', 'text3'], ['bridge_pick', 'pick15'],
];
/** Shown for context, labelled exploratory: floors, and the zero-thought controls Codex review round 1 added. */
export const EXPLORATORY = [
  ['text3', 'none3'], ['text15', 'none15'], ['text7', 'none7'],
  ['team_turns', 'team'], ['team_think', 'team_turns'], ['team_sealed', 'team_sealed0'], ['team_sealed0', 'none3'],
];
/** A reading word needs every test context; fewer give "provisional". */
export const FULL_CONTEXTS = 11;
export const ARM_ORDER = ['none3', 'text3', 'team', 'team_turns', 'team_think', 'team_sealed', 'team_sealed0', 'none15',
  'text15', 'chunk15', 'chunk15_one', 'bridge', 'bridge_one', 'bridge_zero', 'bridge_wrong', 'pick15', 'lex15',
  'bridge_pick', 'none7', 'text7'];

const NULLS = new Set(['null', 'unknown', 'none', '']);

/** A reply without wrapping quotes, a trailing full stop (outside or inside the quotes) or surrounding space. */
const stop = text => text.trim().replace(/\.$/, '').trim();
const clean = text => stop(stop(String(text ?? '')).replace(/^["'`]+|["'`]+$/g, ''));

/**
 * One free-text reply coerced to its item's answer type (the rules in docs/evals.md, O1 "Grading").
 * A reply that does not have the type stays a string, which the grader scores 0.
 */
export function coerce(format, text) {
  const t = clean(text);
  switch (format) {
    case 'boolean': {
      if (/^(true|yes)\b/i.test(t)) return true;
      if (/^(false|no)\b/i.test(t)) return false;
      return t;
    }
    case 'integer': return /^\d+$/u.test(t) ? Number(t) : t;
    case 'list': {
      if (t.startsWith('[')) {
        try { const v = JSON.parse(t); if (Array.isArray(v)) return v.map(x => String(x)); } catch { /* fall through */ }
      }
      return t.replace(/^\[|\]$/g, '').split(/,|;|\n/).map(clean).filter(Boolean);
    }
    case 'value or null': return NULLS.has(t.toLowerCase()) ? null : t;
    case 'value': return t;
    default: throw new Error(`unknown answer format ${format}`);
  }
}

/** True when a coerced value has its item's type: the parse rate the dev check reads. */
export function wellFormed(format, value) {
  if (format === 'boolean') return typeof value === 'boolean';
  if (format === 'integer') return Number.isInteger(value);
  if (format === 'list') return Array.isArray(value) && value.length > 0;
  if (format === 'value or null') return value === null || (typeof value === 'string' && value.length > 0);
  return typeof value === 'string' && value.length > 0;
}

/** The JSON reply X1's grader reads: every question id with its coerced value. */
export function asReply(questions, replies) {
  return JSON.stringify(Object.fromEntries(questions.map(q => [q.id, coerce(q.format, replies?.[q.id])])));
}

// Two-sided 97.5% quantiles of Student's t, as X1's stats.mjs.
const T975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145,
  2.131, 2.120, 2.110, 2.101, 2.093, 2.086];

/** Mean and paired 95% t interval of per-context differences (n up to 21). */
export function pairedInterval(diffs) {
  const n = diffs.length;
  if (n === 0) return null;
  const mean = diffs.reduce((s, x) => s + x, 0) / n;
  if (n === 1) return { n, mean, low: -Infinity, high: Infinity };
  if (n - 1 > T975.length) throw new Error('more contexts than the t table holds');
  const sd = Math.sqrt(diffs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
  const half = T975[n - 2] * sd / Math.sqrt(n);
  return { n, mean, low: mean - half, high: mean + half };
}

/** The word for a paired interval, by the rule fixed in docs/evals.md; below `full` contexts it is provisional. */
export function word(interval, full = 2) {
  if (!interval || interval.n < 2) return 'no verdict';
  if (interval.n < full) return 'provisional';
  if (interval.low > 0) return 'beats';
  if (interval.high < 0) return 'loses';
  if (interval.low >= -0.10 && interval.high <= 0.10) return 'matches';
  return 'inconclusive';
}

const mean = xs => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/** Per arm: accuracy, per-kind accuracy (items pooled), fabrication, parse rate and costs. */
export function summarize(graded) {
  const by = new Map();
  for (const row of graded) (by.get(row.arm) ?? by.set(row.arm, []).get(row.arm)).push(row);
  const out = {};
  for (const [arm, rows] of by) {
    const kinds = {};
    for (const row of rows) for (const item of row.items ?? []) if (item.kind !== 'unknown') (kinds[item.kind] ??= []).push(item.score);
    const pick = key => mean(rows.map(r => r[key]).filter(x => typeof x === 'number'));
    out[arm] = {
      contexts: rows.length, accuracy: pick('accuracy'), fabricated: pick('fabricated'), parseRate: pick('parseRate'),
      byKind: Object.fromEntries(Object.entries(kinds).map(([k, xs]) => [k, { accuracy: mean(xs), n: xs.length }])),
      buildMs: pick('buildMs'), answerMs: pick('answerMs'), peakGiB: Math.max(...rows.map(r => r.peakGiB ?? -1)),
      kvMiB: pick('kvMiB'), memoryTokens: pick('memoryTokens'), gpuUsedMiB: pick('gpuUsedMiB'),
    };
  }
  return out;
}

/** The comparisons over contexts both arms ran; `full` is how many a reading word needs. */
export function compare(graded, pairs = COMPARISONS, full = FULL_CONTEXTS) {
  const acc = new Map(graded.map(r => [`${r.arm}|${r.key}`, r.accuracy]));
  return pairs.map(([arm, against]) => {
    const keys = [...new Set(graded.map(r => r.key))].filter(k => acc.has(`${arm}|${k}`) && acc.has(`${against}|${k}`));
    const interval = pairedInterval(keys.map(k => acc.get(`${arm}|${k}`) - acc.get(`${against}|${k}`)));
    const missing = [...new Set(graded.map(r => r.key))].filter(k => !keys.includes(k));
    return { arm, against, interval, word: word(interval, full), missing };
  });
}
