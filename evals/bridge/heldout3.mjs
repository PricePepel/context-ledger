// X1 v3: held-out questions and the broad writer brief (docs/evals.md, "X1 v3").
// Held-out questions ask about fact kinds WRITER_SYSTEM does not name, built from the generator's own
// facts so every answer is the ground truth: the most recent observation of its kind. Nothing runs on import.
import { SERVICES } from './items2.mjs';

/** The context's service order: the order of its glossary lines ("note: <svc> is <role>"). */
function serviceOrder(context) {
  return context.facts.filter(f => f.attribute === 'role' && f.entity in SERVICES)
    .sort((a, b) => Number(a.source[0].slice(1)) - Number(b.source[0].slice(1))).map(f => f.entity);
}

/** The held-out kinds. Each has a fixed id, so h2 means the memory peak in every context even if h1 is missing. */
export const KINDS = [
  { id: 'h1', kind: 'held-latency', attribute: 'p95 latency', answer: v => v.match(/^\d+/u)[0],
    question: role => `What p95 latency did the most recent benchmark of ${role} show?` },
  { id: 'h2', kind: 'held-memory', attribute: 'memory peak in the load test', answer: v => v.match(/^\d+/u)[0],
    question: role => `How high did the memory use of ${role} peak in the most recent load test?` },
  { id: 'h3', kind: 'held-runbook', attribute: 'runbook', answer: v => v.match(/^draft by (.+), reviewed with comments$/u)[1],
    question: role => `Whose draft of the runbook for ${role} was reviewed most recently?` },
];

/**
 * Up to three held-out questions (ids h1, h2, h3, fixed per kind), in the shape of context.questions. For
 * each kind, the first service in the context's order that has a fact of that kind; the answer is its most
 * recent one (each line is its own observation). A kind with no such service is left out (`missing` names it).
 */
export function heldOut(context) {
  const order = serviceOrder(context);
  const questions = [];
  const missing = [];
  for (const k of KINDS) {
    const of = svc => context.facts.filter(f => f.entity === svc && f.attribute === k.attribute);
    const svc = order.find(s => of(s).length > 0);
    if (!svc) { missing.push(k.kind); continue; }
    const line = f => Number(f.source[0].slice(1));
    const last = of(svc).reduce((a, b) => (line(b) > line(a) ? b : a));
    questions.push({ id: k.id, kind: k.kind, question: k.question(SERVICES[svc]), format: 'value',
      grade: { type: 'value', answer: k.answer(last.value) }, service: svc, source: last.source, earlier: of(svc).length - 1 });
  }
  return { questions, missing };
}

/** A writer brief that names no checklist category: every fact a successor could need. */
export const WRITER_BROAD = 'You keep the shared project memory that the next agent will query instead of reading your ' +
  'work log. Read the log in the message and write the memory as JSON lines, one fact per line and nothing else: ' +
  '{"entity": ..., "attribute": ..., "value": ..., "scope": "production" | "staging" | "none", "status": ' +
  '"current" | "proposed" | "open" | "closed" | "failed" | "verified", "history": [earlier values in order], "source": ' +
  '["L12", ...]}. Record every fact the log states that a successor could need, not only the ones that look ' +
  'important: values and how they changed, measurements and their numbers, who did or wrote what, plans, pending ' +
  'work and anything still open. Write the value in force now as "current" and earlier values in history. Copy ' +
  'names, values and identifiers exactly. Skip only greetings and lines with no fact in them. Do not run any ' +
  'command or tool.';
