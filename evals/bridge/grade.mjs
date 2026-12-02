// X1: deterministic grading of one receiver reply (docs/evals/X1.md, "X1 — Fable to Astra mediator pilot").

export const ESCALATE = 'NEED_FULL_CONTEXT';

const norm = s => String(s ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');

/** The JSON object in a reply: the first {...} block that parses. */
export function parseReply(reply) {
  const text = String(reply ?? '');
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    for (let end = text.lastIndexOf('}'); end > start; end = text.lastIndexOf('}', end - 1)) {
      try {
        const value = JSON.parse(text.slice(start, end + 1));
        if (value && typeof value === 'object' && !Array.isArray(value)) return value;
      } catch { /* try a shorter span */ }
    }
  }
  return null;
}

/** One question: right when the answer holds the expected value (and not a corrected old one). */
export function gradeAnswer(question, answer) {
  const a = norm(answer);
  if (question.kind === 'unanswerable') return a.includes('unknown') ? 1 : 0;
  if (!a) return 0;
  if (!holds(answer, question.answer)) return 0;
  if (question.old !== undefined && holds(answer, question.old)) return 0;
  return 1;
}

// A number must stand alone (37 is not in 137); anything else is compared without case,
// spaces or punctuation.
function holds(answer, value) {
  if (/^\d+$/u.test(String(value))) return new RegExp(`(?<!\\d)${value}(?!\\d)`, 'u').test(String(answer ?? ''));
  return norm(answer).includes(norm(value));
}

/**
 * The whole reply: { parsed, scores: {qid: 0|1}, escalated: [qid], answerable, accuracy, byKind }.
 * An unparseable reply scores every question 0.
 */
export function gradeReply(context, reply) {
  const parsed = parseReply(reply);
  const scores = {};
  const escalated = [];
  for (const q of context.questions) {
    const answer = parsed ? parsed[q.id] : undefined;
    if (typeof answer === 'string' && answer.includes(ESCALATE)) escalated.push(q.id);
    scores[q.id] = parsed ? gradeAnswer(q, typeof answer === 'string' ? answer : JSON.stringify(answer ?? '')) : 0;
  }
  const answerable = context.questions.filter(q => q.kind !== 'unanswerable');
  const byKind = {};
  for (const q of context.questions) (byKind[q.kind] ??= []).push(scores[q.id]);
  const mean = xs => xs.reduce((s, x) => s + x, 0) / xs.length;
  return {
    parsed: parsed !== null,
    scores,
    escalated,
    accuracy: mean(answerable.map(q => scores[q.id])),
    criticalAccuracy: mean(context.questions.filter(q => q.kind === 'identifier' || q.kind === 'constraint').map(q => scores[q.id])),
    abstained: scores[context.questions.find(q => q.kind === 'unanswerable').id],
    byKind: Object.fromEntries(Object.entries(byKind).map(([k, xs]) => [k, mean(xs)])),
  };
}
