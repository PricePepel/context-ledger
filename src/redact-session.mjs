// Card P4d: redact a whole session, with the copy search. Moved here from src/secrets.mjs
// unchanged (card H18).

import { candidates, findSecrets, maskedPreview, redactText } from './secrets.mjs';
import {
  boundedCopyEntries, copyBudgetMessage, copyEntries, copyMatcher, maxFindings, withCopies,
} from './secret-copies.mjs';

// Re-exported so a caller that redacts a session imports one module: the scanner, and the name
// and version a signed hand-off records for it.
export { findSecrets, scannerName } from './secrets.mjs';

/**
 * A copy of the session with its source name, every message and every agent turn's author
 * and recipient redacted, and the findings. Each finding has a line (null for the source
 * name), a kind, a length and a masked preview, never a value. A value found in one place
 * is also removed everywhere else it appears in the session, when it is at least six
 * characters long (P4d).
 */
export function redactSession(session) {
  const fields = [];
  if (typeof session.source === 'string') fields.push({ text: session.source, line: null, message: -1, name: 'source' });
  session.messages.forEach((message, index) => {
    fields.push({ text: message.text, line: message.line, message: index, name: 'text' });
    // Card I3: an agent turn's paths are printed in its heading, so they are checked too.
    if (message.role === 'agent') {
      for (const name of ['author', 'recipient']) {
        if (typeof message[name] === 'string') fields.push({ text: message[name], line: message.line, message: index, name });
      }
    }
  });
  let direct = 0;
  const found = fields.map(field => {
    const spans = findSecrets(field.text);
    direct += spans.length;
    if (direct > maxFindings) throw new Error(copyBudgetMessage);
    return spans;
  });
  // Copies are searched for each candidate the scanner accepted, before candidates merge
  // into findings, so a key inside a longer finding keeps its own boundaries.
  const entries = [];
  const seen = new Set();
  const budget = { units: 0 };
  const held = [];
  fields.forEach((field, index) => {
    const spans = found[index];
    if (!spans.length) return;
    // Both lists sorted by start: each candidate takes the kind of the finding holding it.
    let at = 0;
    const tailEnds = new Map();
    for (const candidate of [...candidates(field.text), ...spans].sort((a, b) => a.start - b.start)) {
      // One free-text tail per rule per line, as before W2 (W2 reads every lead; a later tail of
      // the same rule lies inside the first, whose entries hold the value after each name).
      if (candidate.coreEnd !== undefined) {
        if (candidate.start < (tailEnds.get(candidate.kind) ?? -1)) continue;
        tailEnds.set(candidate.kind, candidate.end);
      }
      while (at < spans.length - 1 && spans[at].end <= candidate.start) at += 1;
      const holder = spans[at].start <= candidate.start && candidate.start < spans[at].end ? spans[at] : candidate;
      held.push({ text: field.text, candidate, kind: holder.kind });
      for (const entry of boundedCopyEntries(field.text, candidate, seen, budget)) entries.push({ ...entry, kind: holder.kind });
    }
  });
  const decodedFrom = new Set();
  for (const { text, candidate, kind } of held) {
    for (const entry of copyEntries(text, candidate, seen, budget, decodedFrom)) entries.push({ ...entry, kind });
  }
  const copiesIn = entries.length ? copyMatcher(entries) : () => [];
  const findings = [];
  let source = session.source;
  const changed = new Map();
  fields.forEach((field, index) => {
    const spans = withCopies(found[index], copiesIn(field.text));
    if (!spans.length) return;
    for (const span of spans) {
      findings.push({ line: field.line, kind: span.kind, length: span.end - span.start, preview: maskedPreview(field.text, span) });
    }
    const text = redactText(field.text, spans);
    if (field.message === -1) {
      source = text;
      return;
    }
    const message = changed.get(field.message) ?? { ...session.messages[field.message] };
    message[field.name] = text;
    changed.set(field.message, message);
  });
  const messages = session.messages.map((message, index) => changed.get(index) ?? message);
  return { session: { ...session, source, messages }, findings };
}
