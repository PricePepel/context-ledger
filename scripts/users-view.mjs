// Card F5: an eval for a browser feature lists what the user sees, state by state, before
// any code (Lauren Tan's statechart step). docs-index --check runs usersViewCheck on every
// eval; evals that named the browser before F5 are listed in users-view-baseline.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const baselinePath = 'scripts/users-view-baseline.json';

// The eval is read in one fixed format, not as all of Markdown (eval, "The fixed format";
// Codex round 3: reading every Markdown container by hand kept missing cases).
const browserFeature = /\b(?:playwright|browsers?)\b/iu;
const apostrophe = `['${String.fromCodePoint(0x2019)}]`;
// At column 0: two to four #, one space, "User's view", then anything.
const heading = new RegExp(`^#{2,4} User${apostrophe}s view(?![\\p{L}\\p{N}_-])`, 'iu');
const anyHeading = /^#{1,6}(?: |$)/u;
// A column-0 line of three or more -, =, * or _ (spaces between allowed): a rule or a setext underline.
const ruleLine = /^(?:[-=*_] *){3,}$/u;
// A list item: -, * or +, or digits and a dot, then a space. The first item must be -, *, + or 1.
const listItem = /^(?:[-*+]|\d{1,9}\.) +(.*)$/u;
const firstItem = /^(?:[-*+]|1\.) /u;
const none = new RegExp(`^User${apostrophe}s view: *none(?![\\p{L}\\p{N}_-])(.*)$`, 'iu');
// A state's visible label: a letter, a digit or a non-ASCII symbol such as a check mark.
const hasLabel = /[\p{L}\p{N}]|(?!\p{ASCII})\p{S}/u;
// An opt-out's reason: a letter or a digit.
const hasWord = /[\p{L}\p{N}]/u;
const fenceOpen = /^ *(?:(?:[-*+]|\d{1,9}[.)]) +)?(`{3,}|~{3,})(.*)$/u;
const fenceClose = /^ *(`{3,}|~{3,}) *$/u;
const byteOrderMark = String.fromCodePoint(0xfeff);

/** The line with each tab expanded to the next multiple of four columns. */
function expandTabs(line) {
  let out = '';
  for (const character of line) out += character === '\t' ? ' '.repeat(4 - (out.length % 4)) : character;
  return out;
}

/** The index of the next run of exactly `length` backticks in line at or after from, or -1. */
function backtickRun(line, from, length) {
  for (let at = line.indexOf('`', from); at >= 0; at = line.indexOf('`', at)) {
    let end = at;
    while (line[end] === '`') end += 1;
    if (end - at === length) return at;
    at = end;
  }
  return -1;
}

/**
 * The visible lines of an eval, as { number, text }, in one left-to-right pass that tracks
 * fences, comments and inline code together (Codex round 4: separate passes for fences and
 * comments let each hide or reveal the other). Tabs are expanded first. Fence lines, from
 * opener to closer, are left out; comment text is blanked to spaces, so columns hold. The
 * eval's "The fixed format" states the rules this follows.
 */
export function visibleLines(text) {
  const lines = text.split('\n').map((line, number) => {
    const bare = (number === 0 && line.startsWith(byteOrderMark) ? line.slice(1) : line).replace(/\r$/u, '');
    return expandTabs(bare);
  });
  // The last line holding "-->", so the scan knows whether a "<!--" is ever closed.
  let lastClose = -1;
  lines.forEach((line, number) => { if (line.includes('-->')) lastClose = number; });
  const visible = [];
  let fence = null;
  let comment = false;
  for (const [number, line] of lines.entries()) {
    if (fence) {
      const close = fenceClose.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    // A fence opens only on a line that starts outside a comment; a backtick opener has no backtick after it.
    const open = comment ? null : fenceOpen.exec(line);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = open[1];
      continue;
    }
    let out = '';
    let at = 0;
    while (at < line.length) {
      if (comment) {
        const end = line.indexOf('-->', at);
        const stop = end < 0 ? line.length : end + 3;
        out += ' '.repeat(stop - at);
        at = stop;
        if (end >= 0) comment = false;
      } else if (line[at] === '`') {
        // Inline code: a backtick run closed by a run of the same length on the same line.
        let end = at;
        while (line[end] === '`') end += 1;
        const close = backtickRun(line, end, end - at);
        const stop = close < 0 ? end : close + (end - at);
        out += line.slice(at, stop);
        at = stop;
      } else if (line.startsWith('<!--', at)) {
        // A comment runs to the next "-->", on this line or a later one. An unclosed one hides
        // the rest of the file only where it starts the line (up to three spaces in);
        // elsewhere it is text.
        const closed = line.indexOf('-->', at + 4) >= 0 || number < lastClose;
        const startsLine = at <= 3 && line.slice(0, at).trim() === '';
        if (closed || startsLine) {
          comment = true;
          out += '    ';
        } else out += '<!--';
        at += 4;
      } else {
        out += line[at];
        at += 1;
      }
    }
    visible.push({ number, text: out });
  }
  return visible;
}

const blank = line => line.text.trim() === '';
const indented = line => line.text.startsWith(' ');

/** The number of states (column-0 list items with a visible label) under the User's view heading at start; every such heading is checked. */
function stateCount(lines, start) {
  let at = start + 1;
  while (at < lines.length && blank(lines[at])) at += 1;
  // The first line after the heading must be a list item at column 0: -, *, + or 1.
  if (at >= lines.length || !firstItem.test(lines[at].text)) return 0;
  let states = 0;
  let afterBlank = false;
  for (; at < lines.length; at += 1) {
    const line = lines[at];
    if (blank(line)) {
      afterBlank = true;
      continue;
    }
    if (anyHeading.test(line.text) || ruleLine.test(line.text)) break;
    const item = listItem.exec(line.text);
    if (item) {
      if (hasLabel.test(item[1])) states += 1;
    } else if (!indented(line) && afterBlank) break;
    // An indented line, or a line run straight on from an item, belongs to the item above.
    afterBlank = false;
  }
  return states;
}

function sectionIn(lines) {
  return lines.some((line, index) => heading.test(line.text) && stateCount(lines, index) >= 2);
}

/** True when the text holds a User's view heading with at least two states in the fixed format. */
export function hasUsersView(text) {
  return sectionIn(visibleLines(text));
}

/** Why one eval is acceptable or not: null, or the problem to report. */
export function usersViewProblem(name, text) {
  const lines = visibleLines(text);
  // An indented code block is four or more columns in (tabs expanded); the keyword there does not count.
  if (!lines.some(line => !line.text.startsWith('    ') && browserFeature.test(line.text))) return null;
  if (sectionIn(lines)) return null;
  const optOuts = lines.map(line => none.exec(line.text)).filter(Boolean);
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
