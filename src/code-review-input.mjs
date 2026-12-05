// Card CR1: checks on what an author or reviewer writes to a code-review thread. The text
// comes from models, so every field is bounded and checked, secrets are replaced by markers
// before anything is stored, and every error is a fixed sentence that echoes no value.
import { InputError } from './errors.mjs';
import { redactText } from './secrets.mjs';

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

const line = (value, name, max, { optional = false } = {}) => {
  if (value === undefined && optional) return null;
  if (typeof value !== 'string' || !value.isWellFormed() || length(value) < 1 || length(value) > max
      || !oneLine.test(value) || !visible.test(value)) {
    throw new InputError(`${name} must be 1 to ${max} characters of visible text on one line.`);
  }
  return redactText(value);
};

const lines = (value, name, max, { optional = false } = {}) => {
  if (value === undefined && optional) return null;
  const text = typeof value === 'string' ? value.replace(/\r\n/gu, '\n') : value;
  if (typeof text !== 'string' || !text.isWellFormed() || length(text) < 1 || length(text) > max
      || !manyLines.test(text) || !visible.test(text)) {
    throw new InputError(`${name} must be 1 to ${max} characters of text; tabs and line breaks are the only control characters it may hold.`);
  }
  return redactText(text);
};

const commit = (value, name, { optional = false } = {}) => {
  if (value === undefined && optional) return null;
  if (typeof value !== 'string' || !commitPattern.test(value)) throw new InputError(`${name} must be a commit hash: 7 to 40 lowercase hex digits.`);
  return value;
};

const actor = (value, name) => line(value, name, 64);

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
  return {
    project: checkProject(input.project),
    card: checkCard(input.card),
    reviewer: actor(input.reviewer, 'reviewer'),
    headCommit: commit(input.headCommit, 'headCommit'),
    baseCommit: commit(input.baseCommit, 'baseCommit', { optional: true }),
    summary: lines(input.summary, 'summary', 2000, { optional: true }),
    findings: input.findings.map(checkFinding),
  };
}

/** A status change as review_resolve sends it, checked. */
export function checkResolution(input) {
  fields(input, ['project', 'card', 'finding', 'status', 'commit', 'note', 'by'], 'A resolution');
  if (typeof input.finding !== 'string' || !findingIdPattern.test(input.finding)) {
    throw new InputError('finding must name a finding of this card, such as r1.2.');
  }
  if (!statuses.includes(input.status)) throw new InputError('status must be open, fixed, disputed, wontfix or duplicate.');
  return {
    project: checkProject(input.project),
    card: checkCard(input.card),
    finding: input.finding,
    status: input.status,
    commit: commit(input.commit, 'commit', { optional: true }),
    note: lines(input.note, 'note', 2000, { optional: true }),
    by: actor(input.by, 'by'),
  };
}
