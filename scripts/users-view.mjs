// Card F5: an eval for a browser feature lists what the user sees, state by state, before
// any code (Lauren Tan's statechart step). docs-index --check runs usersViewCheck on every
// eval; evals that named the browser before F5 are listed in users-view-baseline.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { proseLines } from '../src/markdown.mjs';

export const baselinePath = 'scripts/users-view-baseline.json';

// Names Playwright or the browser as whole words (eval clarification).
const browserFeature = /\b(?:playwright|browser)\b/iu;
const apostrophe = `['${String.fromCodePoint(0x2019)}]`;
const heading = new RegExp(`^ {0,3}#{2,4}[ \\t]+User${apostrophe}s view\\b`, 'iu');
const atxHeading = /^ {0,3}#{1,6}(?:[ \t]|$)/u;
// A setext underline under a paragraph line ends the section too (Codex round 1).
const setextUnderline = /^ {0,3}(?:=+|-+)[ \t]*$/u;
// "none" as a whole word: "none-of-the-above" is not an opt-out (Codex round 1).
const none = new RegExp(`^ {0,3}User${apostrophe}s view:[ \\t]*none(?![\\p{L}\\p{N}_-])(.*)$`, 'iu');
const listItem = /^( *)(?:[-*+]|\d{1,9}[.)])[ \t]+\S/u;

// The lines outside code fences and HTML comments, as { number, bare } (H17's shared scan),
// so an example inside a fence neither satisfies nor breaks the rule (Codex round 1).
const prose = text => proseLines(text).map(({ number, bare }) => ({ number, bare }));

function endsSection(line, previous) {
  if (atxHeading.test(line.bare)) return true;
  // An underline right under a non-blank line that is not a list item is a setext heading.
  return setextUnderline.test(line.bare) && previous?.number === line.number - 1 && previous.bare.trim() !== '' && !listItem.test(previous.bare);
}

/** True when the text holds a User's view heading with at least two top-level list items before the next heading. */
export function hasUsersView(text) {
  const lines = prose(text);
  return lines.some((line, index) => {
    if (!heading.test(line.bare)) return false;
    let indent = null;
    let items = 0;
    for (let at = index + 1; at < lines.length; at += 1) {
      if (endsSection(lines[at], lines[at - 1])) break;
      const item = listItem.exec(lines[at].bare);
      if (!item) continue;
      // Only items at the first item's indent are states; a nested bullet is a detail of one (Codex round 1).
      indent ??= item[1].length;
      if (item[1].length === indent) items += 1;
    }
    return items >= 2;
  });
}

/** Why one eval is acceptable or not: null, or the problem to report. */
export function usersViewProblem(name, text) {
  if (!browserFeature.test(text)) return null;
  const skipped = prose(text).map(line => none.exec(line.bare)).find(Boolean);
  if (skipped) {
    return skipped[1].replace(/^[\s:;,.—–-]+/u, '').trim() ? null : `docs/evals/${name}: "User's view: none" needs a reason after it`;
  }
  if (hasUsersView(text)) return null;
  return `docs/evals/${name}: a browser feature's eval needs a "User's view" heading with one list item per state the user sees (at least two), or "User's view: none" and a reason (card F5)`;
}

/**
 * Problems for the eval files ({ id, name, text }), given the baselined and pending names.
 * A listed eval passes as it is; the lists only shrink, so a name whose eval now passes on
 * its own, or a baselined name with no file, is a problem until it is removed. A pending
 * name is on an open pull request and may not have a file on this branch yet.
 */
export function usersViewProblems(evals, baseline, pending = []) {
  const problems = [];
  const byName = new Map(evals.map(file => [file.name, file]));
  const open = new Set(pending);
  for (const name of [...baseline, ...pending]) {
    const file = byName.get(name);
    if (!file) {
      if (!open.has(name)) problems.push(`${baselinePath}: ${name} has no eval file; remove it from the baseline`);
    } else if (usersViewProblem(name, file.text) === null) problems.push(`${baselinePath}: ${name} passes now; remove it from the baseline`);
  }
  const listed = new Set([...baseline, ...pending]);
  for (const file of evals) {
    // history.md is the archive of evals from before card files; it is not a card's eval.
    if (file.id === 'history' || listed.has(file.name)) continue;
    const problem = usersViewProblem(file.name, file.text);
    if (problem) problems.push(problem);
  }
  return problems;
}

const evalName = /^[A-Za-z0-9][A-Za-z0-9-]*\.md$/u;

/**
 * The baseline lists of the tree at root: { evals, pending }, or { problem } with a fixed
 * message. A tree without the file has empty lists, so a test fixture root inherits nothing
 * from this checkout (Codex round 1).
 */
export function readLists(root) {
  let text;
  try {
    text = readFileSync(join(root, baselinePath), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { evals: [], pending: [] };
    return { problem: `${baselinePath}: cannot be read` };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    // A fixed message: the parser's error can quote the file's characters (Codex round 1).
    return { problem: `${baselinePath}: is not valid JSON` };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { problem: `${baselinePath}: must be a JSON object` };
  const lists = {};
  for (const field of ['evals', 'pending']) {
    const list = value[field] ?? (field === 'pending' ? [] : undefined);
    if (!Array.isArray(list) || !list.every(name => typeof name === 'string' && evalName.test(name))) {
      return { problem: `${baselinePath}: ${field} must be a list of eval file names` };
    }
    if (new Set(list).size !== list.length) return { problem: `${baselinePath}: ${field} names a file twice` };
    lists[field] = list;
  }
  if (lists.evals.some(name => lists.pending.includes(name))) return { problem: `${baselinePath}: a name is in both evals and pending` };
  return lists;
}

/** What docs-index reports for the evals of the tree at root. */
export function usersViewCheck(root, evals) {
  const lists = readLists(root);
  return lists.problem ? [lists.problem] : usersViewProblems(evals, lists.evals, lists.pending);
}
