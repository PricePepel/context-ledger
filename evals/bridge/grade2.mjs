// X1 v2: exact grading of a typed checklist reply (docs/evals/X1.md, "X1 v2: grading").
// The receiver answers with one JSON object: each question id maps to a value of the type
// the question asks for (a string, true or false, a list, an integer, or null when the log
// does not say). Comparisons are exact after normalising case, width and spacing; no
// "contains" checks, so "billing-v2" is not "billing" and a stale value cannot hide in a
// longer answer. Mirror pairs of yes/no checks score as one item, right only if both are.
import { parseReply } from './grade.mjs';

const UNITS = new Set(['the', 'mb', 'seconds', 'second', 's', 'sec', 'ms', 'workers', 'per', 'minute', 'requests', 'port', 'region', 'shard', 'shards', 'patch']);
const tokens = value => String(value ?? '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** A value as its words, without units and articles: "the Kessel patch" and "Kessel patch" agree. */
export const canon = value => tokens(value).filter(t => !UNITS.has(t)).join(' ');

function asBoolean(value) {
  if (typeof value === 'boolean') return value;
  const t = tokens(value);
  if (t.length === 1 && ['true', 'yes'].includes(t[0])) return true;
  if (t.length === 1 && ['false', 'no'].includes(t[0])) return false;
  return undefined;
}

// A count is a JSON integer, or a string of digits alone: "-3" is not 3 (Codex review of X1).
function asInteger(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  const text = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  return /^\d+$/u.test(text) ? Number(text) : undefined;
}

// A reason answer that negates is not an answer: "not Riobrior", "Riobrior did not apply".
const NEGATION = new Set(['not', 'no', 'never', 'nor', 'neither', 'without', 'isn', 'wasn', 'aren', 'weren', 'didn', 'doesn', 'don', 't']);

/**
 * The candidate a reason answer names, or null: exactly one candidate's words appear, no other
 * candidate's do, and nothing negates it. "Riobrior compliance rules prevented the move" names Riobrior.
 */
function namedReason(value, candidates) {
  const words = tokens(value);
  if (words.some(t => NEGATION.has(t))) return null;
  const present = new Set(words);
  const named = candidates.filter(c => tokens(c).every(t => present.has(t)));
  return named.length === 1 ? named[0] : null;
}

function asList(value) {
  if (Array.isArray(value)) return value.map(canon);
  return undefined;
}

const isNull = value => value === null || value === undefined || canon(value) === 'unknown' || canon(value) === 'null' || canon(value) === '';

/** One answer against its grade. Returns 1 or 0 (and why, for the report). */
export function gradeOne(grade, value) {
  switch (grade.type) {
    case 'value': return canon(value) === canon(grade.answer) && canon(grade.answer) !== '' ? 1 : 0;
    case 'reason':
      // Right when the answer is the right reason and nothing else: "not Riobrior" names no candidate.
      return namedReason(value, grade.candidates) === grade.answer ? 1 : 0;
    case 'boolean': return asBoolean(value) === grade.answer ? 1 : 0;
    case 'count': return asInteger(value) === grade.answer ? 1 : 0;
    case 'set': {
      const got = asList(value);
      if (!got) return 0;
      const want = grade.answer.map(canon);
      return got.length === want.length && want.every(w => got.includes(w)) ? 1 : 0;
    }
    case 'unknown': return isNull(value) ? 1 : 0;
    default: throw new Error(`Unknown grade type: ${grade.type}`);
  }
}

/**
 * The whole reply. Items: a single question, or a mirror pair (both must be right).
 * Returns { parsed, scores: {qid}, items: [{id, kind, score}], accuracy (answerable items),
 * byKind, fabricated (a concrete value where the log does not say) }.
 */
export function gradeReply2(context, reply) {
  const parsed = parseReply(reply);
  const scores = {};
  for (const q of context.questions) scores[q.id] = parsed ? gradeOne(q.grade, parsed[q.id]) : 0;
  const items = [];
  const seen = new Set();
  for (const q of context.questions) {
    if (q.pair) {
      if (seen.has(q.pair)) continue;
      seen.add(q.pair);
      const members = context.questions.filter(x => x.pair === q.pair);
      items.push({ id: q.pair, kind: q.kind, score: members.every(m => scores[m.id] === 1) ? 1 : 0 });
    } else items.push({ id: q.id, kind: q.kind, score: scores[q.id] });
  }
  const answerable = items.filter(i => i.kind !== 'unknown');
  const mean = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
  const byKind = {};
  for (const i of answerable) (byKind[i.kind] ??= []).push(i.score);
  const unknown = context.questions.find(q => q.kind === 'unknown');
  return {
    parsed: parsed !== null, scores, items,
    accuracy: mean(answerable.map(i => i.score)),
    byKind: Object.fromEntries(Object.entries(byKind).map(([k, xs]) => [k, mean(xs)])),
    fabricated: unknown ? (parsed && !isNull(parsed[unknown.id]) ? 1 : 0) : null,
  };
}

/** What the receiver is told about the answer types. */
export const FORMAT_HELP = 'Answer types: "value" is a short string, "boolean" is true or false, "list" is a JSON array ' +
  'of strings, "integer" is a JSON number, "value or null" is a string or null when the log does not say.';
