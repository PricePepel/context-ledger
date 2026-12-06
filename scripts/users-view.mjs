// Card F5: an eval for a browser feature lists what the user sees, state by state, before
// any code (Lauren Tan's statechart step). docs-index --check runs usersViewCheck on every
// eval; evals that named the browser before F5 are listed in users-view-baseline.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { proseLines } from '../src/markdown.mjs';

export const baselinePath = 'scripts/users-view-baseline.json';

// The section is read in one fixed format, not as all of Markdown (eval clarification, after
// Codex round 3: reading every Markdown container by hand kept missing cases).
const browserFeature = /\b(?:playwright|browsers?)\b/iu;
const apostrophe = `['${String.fromCodePoint(0x2019)}]`;
// At column 0: two to four #, one space, "User's view", then anything.
const heading = new RegExp(`^#{2,4} User${apostrophe}s view(?![\\p{L}\\p{N}_-])`, 'iu');
const anyHeading = /^#{1,6}(?: |$)/u;
const listItem = /^(?:[-*+]|\d{1,9}[.)])[ \t]+(.*)$/u;
const none = new RegExp(`^User${apostrophe}s view:[ \\t]*none(?![\\p{L}\\p{N}_-])(.*)$`, 'iu');
const hasWord = /[\p{L}\p{N}]/u;

// The lines outside code fences and comment blocks that start a line (H17's shared scan),
// then with every remaining closed HTML comment, on one line or several, blanked out
// (newlines kept so line numbers hold). Fences go first, so a "<!--" inside one cannot hide
// the rest of the file. An unclosed "<!--" counts only where it starts a line (a CommonMark
// HTML block, which proseLines already drops); elsewhere, as in inline code `<!--`, the line
// is left as it is (Claude code-reviewer round).
function readable(text) {
  const prose = proseLines(text);
  const joined = prose.map(line => line.bare).join('\n');
  const uncommented = joined.replace(/<!--[\s\S]*?-->/gu, comment => comment.replace(/[^\n]/gu, ' ')).split('\n');
  return prose.map(({ number }, at) => ({ number, bare: uncommented[at] }));
}

const blank = line => line.bare.trim() === '';
const indented = line => /^[ \t]/u.test(line.bare);

/** The number of states (column-0 list items with visible text) under the User's view heading at start; every such heading is checked. */
function stateCount(lines, start) {
  let at = start + 1;
  while (at < lines.length && blank(lines[at])) at += 1;
  // The first line after the heading must be a list item at column 0.
  if (at >= lines.length || !listItem.test(lines[at].bare)) return 0;
  let states = 0;
  let afterBlank = false;
  for (; at < lines.length; at += 1) {
    const line = lines[at];
    if (blank(line)) {
      afterBlank = true;
      continue;
    }
    if (anyHeading.test(line.bare)) break;
    const item = listItem.exec(line.bare);
    if (item) {
      if (hasWord.test(item[1])) states += 1;
    } else if (!indented(line) && afterBlank) break;
    // An indented line, or a line run straight on from an item, belongs to the item above.
    afterBlank = false;
  }
  return states;
}

/** True when the text holds a User's view heading with at least two states in the fixed format. */
export function hasUsersView(text) {
  const lines = readable(text);
  return lines.some((line, index) => heading.test(line.bare) && stateCount(lines, index) >= 2);
}

/** Why one eval is acceptable or not: null, or the problem to report. */
export function usersViewProblem(name, text) {
  const lines = readable(text);
  // An indented code block is four or more spaces in; the keyword there does not count.
  if (!lines.some(line => !/^(?: {4}|\t)/u.test(line.bare) && browserFeature.test(line.bare))) return null;
  if (hasUsersView(text)) return null;
  const optOuts = lines.map(line => none.exec(line.bare)).filter(Boolean);
  // Any opt-out with a reason passes; a reason has at least one letter or digit (Codex round 3).
  if (optOuts.some(match => hasWord.test(match[1]))) return null;
  if (optOuts.length) return `docs/evals/${name}: "User's view: none" needs a reason after it`;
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
    // An omitted pending list is empty; an explicit null is an error, as for evals (Codex round 2).
    const list = field === 'pending' && !Object.hasOwn(value, 'pending') ? [] : value[field];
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
