// Card CR1: checks on what an author or reviewer writes to a code-review thread. The text
// comes from models, so every field is bounded and checked, secrets are replaced by markers
// before anything is stored, and every error is a fixed sentence that echoes no value.
import { InputError } from './errors.mjs';
import { resultSize } from './paging.mjs';
import { copyBudgetMessage, findSecrets, redactSession } from './secrets.mjs';
import { terminalJson } from './text.mjs';

export const severities = ['high', 'medium', 'low'];
export const statuses = ['open', 'fixed', 'disputed', 'wontfix', 'duplicate'];
export const maxFindings = 50;
export const maxRounds = 200;

// The card IDs of docs/cards (scripts/docs-index.mjs), at most 32 characters with a digit.
const cardPattern = /^[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/u;
const projectPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const commitPattern = /^[a-f0-9]{7,40}$/u;
export const findingIdPattern = /^r([1-9][0-9]{0,3})\.([1-9][0-9]{0,2})$/u;
// One line of visible text: no control, format or separator character.
const oneLine = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;
const visible = /[^\s\p{C}\p{M}]/u;
// Several lines: tab and line feed (a CRLF is folded first); no other control, no format
// character but ZWNJ and ZWJ, no line or paragraph separator.
const manyLines = /^(?:[^\p{C}\p{Zl}\p{Zp}]|[\t\n\u{200C}\u{200D}])+$/u;

export const cardRule = 'card must be a card ID such as H9 or CR1: a capital letter, then letters, digits and single hyphens, with a digit, at most 32 characters.';
export const projectRule = 'project must be a slug of at most 64 lowercase letters, digits and single hyphens.';

const fields = (input, allowed, what) => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new InputError(`${what} must be a JSON object.`);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new InputError(`${what} has a field it does not take; it takes ${allowed.join(', ')}.`);
  }
};

const length = value => [...value].length;

export function checkCard(card) {
  if (typeof card !== 'string' || card.length > 32 || !cardPattern.test(card) || !/[0-9]/u.test(card)) throw new InputError(cardRule);
  return card;
}

export function checkProject(project) {
  if (typeof project !== 'string' || project.length > 64 || !projectPattern.test(project)) throw new InputError(projectRule);
  return project;
}

// A field may weigh at most 4 page units a character as code_review_brief shows it (paging.mjs:
// resultSize; most characters outside ASCII weigh 4, an emoji 8), so every finding, event and
// round fits on one MCP page and a paged brief puts back the whole thread (Codex CR1 round 2, r2.1).
const fitsPage = (value, name, max) => {
  if (resultSize(terminalJson(value)) > max * 4 + 4) {
    throw new InputError(`${name} is too dense to show on a review page: characters such as emoji count double, so it holds fewer of them.`);
  }
  return value;
};

// The same bound on what is stored: a marker is longer than the value it replaces, so a field
// that fitted before redaction can outgrow a page after it (Codex CR1 round 7, r7.1).
const fitsAfterRedaction = (value, name, max) => {
  if (value !== null && resultSize(terminalJson(value)) > max * 4 + 4) {
    throw new InputError(`Once its secrets are replaced by markers, ${name} is too long to show on a review page; shorten it.`);
  }
  return value;
};

const line = (value, name, max, { optional = false } = {}) => {
  if (value === undefined && optional) return null;
  if (typeof value !== 'string' || !value.isWellFormed() || length(value) < 1 || length(value) > max
      || !oneLine.test(value) || !visible.test(value)) {
    throw new InputError(`${name} must be 1 to ${max} characters of visible text on one line.`);
  }
  return fitsPage(value, name, max);
};

const lines = (value, name, max, { optional = false } = {}) => {
  if (value === undefined && optional) return null;
  const text = typeof value === 'string' ? value.replace(/\r\n/gu, '\n') : value;
  if (typeof text !== 'string' || !text.isWellFormed() || length(text) < 1 || length(text) > max
      || !manyLines.test(text) || !visible.test(text)) {
    throw new InputError(`${name} must be 1 to ${max} characters of text; tabs and line breaks are the only control characters it may hold.`);
  }
  return fitsPage(text, name, max);
};

const commit = (value, name, { optional = false } = {}) => {
  if (value === undefined && optional) return null;
  if (typeof value !== 'string' || !commitPattern.test(value)) throw new InputError(`${name} must be a commit hash: 7 to 40 lowercase hex digits.`);
  return value;
};

const actor = (value, name) => line(value, name, 64);

/**
 * The text fields of one write, redacted together: a secret found in one field is also
 * replaced where it is copied into another (Codex CR1 round 1, r1.5: a value found after
 * "password:" in a detail stayed bare in the title). null fields stay null.
 */
function redactTogether(values) {
  const at = [];
  const messages = [];
  values.forEach((value, index) => {
    if (typeof value !== 'string') return;
    at.push(index);
    messages.push({ role: 'user', line: messages.length + 1, text: value });
  });
  let session;
  try {
    ({ session } = redactSession({ messages }));
  } catch (error) {
    if (error.message === copyBudgetMessage) throw new InputError('This write holds more secret-like text than the redaction check can hold.');
    throw error;
  }
  const out = [...values];
  session.messages.forEach((message, index) => { out[at[index]] = message.text; });
  return maskShortCopies(messages.map(message => message.text), out, at);
}

/**
 * The shared redactor searches for copies of values six characters or longer only, so a short
 * value found after "password:" in one field stayed bare in another (Codex CR1 round 5, r5.1).
 * A review write is a few short fields, so here the value right after the name (the first word
 * of each direct finding, exactly as detected and without closing punctuation), when it is 2 to 5 characters long, is also replaced where it stands
 * as a whole word in any field of the write (r6.1: a two-character value stayed). The value keeps
 * its own punctuation (r7.2: "a!"), losing only quotes and closing marks around it, and must hold a
 * letter or digit; one of letters and digits only is matched on word edges, any other between
 * spaces, quotes and brackets. A one-character value is left: in the review text of
 * docs/evals every one was the detector reading prose ("password=a" in a test's description),
 * and masking or refusing it cut ordinary words or refused real reviews.
 */
const wordEdge = '[\\p{L}\\p{N}_]';
const wordEdges = [`(?<!${wordEdge})`, `(?!${wordEdge})`];
// Before: start, a space, a quote or an opening bracket. After: end, a space, a quote, a closing mark.
const spaceEdges = ['(?<![^\\s"\'`(\\[{<])', '(?![^\\s"\'`,.;:)\\]}>])'];
function maskShortCopies(originals, out, at) {
  const values = new Map();
  for (const text of originals) {
    for (const span of findSecrets(text)) {
      const first = /^\S+/u.exec(text.slice(span.start, span.end))?.[0] ?? '';
      // The exact token first, then without closing punctuation (r8.2: "a." is a whole value).
      const exact = first.replace(/^["'`]+/u, '').replace(/["'`]+$/u, '');
      for (const value of [exact, exact.replace(/^[(\[{<]+/u, '').replace(/[,.;:)\]}>]+$/u, '')]) {
        if (value.length >= 2 && value.length < 6 && /[\p{L}\p{N}]/u.test(value) && !values.has(value)) values.set(value, span.kind);
      }
    }
  }
  if (!values.size) return out;
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return out.map((text, index) => {
    if (!at.includes(index)) return text;
    let masked = text;
    for (const [value, kind] of values) {
      const [before, after] = /^[\p{L}\p{N}]+$/u.test(value) ? wordEdges : spaceEdges;
      masked = masked.replace(new RegExp(before + escape(value) + after, 'gu'), `[REDACTED ${kind}]`);
    }
    return masked;
  });
}

/** A finding as a reviewer writes it, checked; repeats is checked against the thread later. */
function checkFinding(input) {
  fields(input, ['severity', 'title', 'detail', 'file', 'line', 'repeats'], 'A finding');
  if (!severities.includes(input.severity)) throw new InputError('A finding\'s severity must be high, medium or low.');
  const lineNumber = input.line;
  if (lineNumber !== undefined && (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || lineNumber > 10_000_000)) {
    throw new InputError('A finding\'s line must be a line number from 1 to 10,000,000.');
  }
  if (input.repeats !== undefined && (typeof input.repeats !== 'string' || !findingIdPattern.test(input.repeats))) {
    throw new InputError('repeats must name an earlier finding of this card, such as r1.2.');
  }
  return {
    severity: input.severity,
    title: line(input.title, 'A finding\'s title', 200),
    detail: lines(input.detail, 'A finding\'s detail', 4000),
    file: line(input.file, 'A finding\'s file', 300, { optional: true }),
    line: lineNumber ?? null,
    repeats: input.repeats ?? null,
  };
}

/** A round as review_record sends it, checked. */
export function checkRound(input) {
  fields(input, ['project', 'card', 'reviewer', 'headCommit', 'baseCommit', 'summary', 'findings'], 'A review round');
  if (!Array.isArray(input.findings) || input.findings.length > maxFindings) {
    throw new InputError(`findings must be a list of at most ${maxFindings} findings; an empty list records a clean round.`);
  }
  const round = {
    project: checkProject(input.project),
    card: checkCard(input.card),
    reviewer: actor(input.reviewer, 'reviewer'),
    headCommit: commit(input.headCommit, 'headCommit'),
    baseCommit: commit(input.baseCommit, 'baseCommit', { optional: true }),
    summary: lines(input.summary, 'summary', 2000, { optional: true }),
    findings: input.findings.map(checkFinding),
  };
  const texts = ['title', 'detail', 'file'];
  const redacted = redactTogether([round.reviewer, round.summary, ...round.findings.flatMap(finding => texts.map(name => finding[name]))]);
  [round.reviewer, round.summary] = redacted;
  round.findings.forEach((finding, index) => texts.forEach((name, offset) => { finding[name] = redacted[2 + index * texts.length + offset]; }));
  fitsAfterRedaction(round.reviewer, 'reviewer', 64);
  fitsAfterRedaction(round.summary, 'summary', 2000);
  for (const finding of round.findings) {
    fitsAfterRedaction(finding.title, 'A finding\'s title', 200);
    fitsAfterRedaction(finding.detail, 'A finding\'s detail', 4000);
    fitsAfterRedaction(finding.file, 'A finding\'s file', 300);
  }
  return round;
}

/** A status change as review_resolve sends it, checked. */
export function checkResolution(input) {
  fields(input, ['project', 'card', 'finding', 'status', 'commit', 'note', 'by'], 'A resolution');
  if (typeof input.finding !== 'string' || !findingIdPattern.test(input.finding)) {
    throw new InputError('finding must name a finding of this card, such as r1.2.');
  }
  if (!statuses.includes(input.status)) throw new InputError('status must be open, fixed, disputed, wontfix or duplicate.');
  const resolution = {
    project: checkProject(input.project),
    card: checkCard(input.card),
    finding: input.finding,
    status: input.status,
    commit: commit(input.commit, 'commit', { optional: true }),
    note: lines(input.note, 'note', 2000, { optional: true }),
    by: actor(input.by, 'by'),
  };
  [resolution.note, resolution.by] = redactTogether([resolution.note, resolution.by]);
  fitsAfterRedaction(resolution.note, 'note', 2000);
  fitsAfterRedaction(resolution.by, 'by', 64);
  return resolution;
}
