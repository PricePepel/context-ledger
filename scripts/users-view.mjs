// Card F5: an eval for a browser feature lists what the user sees, state by state, before
// any code (Lauren Tan's statechart step). docs-index --check runs usersViewCheck on every
// eval; evals that named the browser before F5 are listed in users-view-baseline.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const baselinePath = 'scripts/users-view-baseline.json';

// The eval is read in one fixed format, not as all of Markdown (eval, "The fixed format";
// Codex round 3: reading every Markdown container by hand kept missing cases).
// Patterns that match "the rest of the line" use the s flag: lines are already split on newlines,
// and without it . stops at U+2028 or U+2029 inside a line (Codex round 10).
const browserFeature = /\b(?:playwright|browsers?)\b/iu;
const apostrophe = `['${String.fromCodePoint(0x2019)}]`;
// At column 0: two to four #, one space, "User's view", then anything.
const heading = new RegExp(`^#{2,4} User${apostrophe}s view(?![\\p{L}\\p{N}_-])`, 'iu');
const anyHeading = /^#{1,6}(?: |$)/u;
// A column-0 thematic break (three or more of one of -, * or _, spaces between allowed) or a
// setext underline (all = or all -) (Codex round 5: mixed characters such as -=* are neither).
const ruleLine = /^(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,}|=+ *|-+ *)$/u;
// A list item: -, * or +, or digits and a dot, then a space. The first item must be -, *, + or 1.
const listItem = /^(?:[-*+]|\d{1,9}\.) +(.*)$/su;
const firstItem = /^(?:[-*+]|1\.) /u;
const none = new RegExp(`^User${apostrophe}s view: *none(?![\\p{L}\\p{N}_-])(.*)$`, 'isu');
// A state's visible label: a letter, a digit or a non-ASCII symbol such as a check mark.
const hasLabel = /[\p{L}\p{N}]|(?!\p{ASCII})\p{S}/u;
// An opt-out's reason: a letter or a digit.
const hasWord = /[\p{L}\p{N}]/u;
// A list marker up to three columns in; its length is the item's content column.
const listMarker = /^ {0,3}(?:[-*+]|\d{1,9}[.)]) +/u;
// A thematic break up to three columns in: three or more of one of -, * or _, spaces between.
const thematicBreak = /^ {0,3}([-*_])(?: *\1){2,} *$/u;
// Comment text on one line: a comment closed on it, and one left open to the end of the line.
const closedComment = /<!--.*?-->/gsu;
const openComment = /<!--.*$/su;
const fenceRun = /^(`{3,}|~{3,})(.*)$/su;
const fenceClose = /^(`{3,}|~{3,}) *$/u;

/** The fence run that `rest` (a line from its first non-space character) opens, or null; a backtick opener has no backtick after it. */
function opener(rest) {
  const match = fenceRun.exec(rest);
  return match && !(match[1][0] === '`' && match[2].includes('`')) ? match[1] : null;
}
const byteOrderMark = String.fromCodePoint(0xfeff);

/** The line with each tab expanded to the next multiple of four columns; a column is one code point (Codex round 13). */
function expandTabs(line) {
  let out = '';
  let column = 0;
  for (const character of line) {
    const width = character === '\t' ? 4 - (column % 4) : 1;
    out += character === '\t' ? ' '.repeat(width) : character;
    column += width;
  }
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
  // The open fence as { run, item }: item is the content column of the list item it opened
  // in, or null at the top level. items holds the content columns of the open list items,
  // innermost last, so leaving a nested item returns to the one around it (Codex round 6).
  let fence = null;
  const items = [];
  let comment = false;
  for (const [number, line] of lines.entries()) {
    // Only spaces indent (tabs are expanded above); a non-breaking space is text, as in
    // Markdown, so it cannot move a fence line (Codex round 9).
    const indent = line.length - line.replace(/^ +/u, '').length;
    const nonBlank = indent < line.length;
    // Fences and new list items are read only on a line that starts outside a comment (a fence
    // and a comment are never open together).
    if (!comment) {
      // A fence opened in a list item ends with the item, at a non-blank line indented less
      // than the item's content; that line is then read as usual (Codex round 5).
      if (fence && fence.item !== null && nonBlank && indent < fence.item) fence = null;
      if (fence) {
        // The closer sits zero to three columns past the item's content, or past column 0 at
        // the top level; four or more columns in, it is indented code (Codex round 5).
        const base = fence.item ?? 0;
        const close = indent >= base && indent - base <= 3 ? fenceClose.exec(line.slice(indent)) : null;
        if (close && close[1][0] === fence.run[0] && close[1].length >= fence.run.length) fence = null;
        continue;
      }
    }
    // A non-blank line ends every item whose content it is indented less than, also a line that
    // starts inside a comment, such as a "-->" at column 0 (Codex round 7).
    while (nonBlank && items.length && indent < items.at(-1)) items.pop();
    if (!comment) {
      const base = items.at(-1) ?? 0;
      // A thematic break such as "- - -" is not a list item, also with a comment after it
      // (Codex rounds 6 and 7).
      const rest = line.slice(base);
      // A "<!--" left open is comment text only if a "-->" comes later, as the scan below reads it
      // (Codex round 8).
      const withoutComments = rest.replace(closedComment, '').replace(number < lastClose ? openComment : /$^/u, '');
      const marker = thematicBreak.test(withoutComments) ? null : listMarker.exec(rest);
      if (marker) items.push(base + marker[0].length);
      const item = items.at(-1) ?? null;
      // An opener on a list item's line, or zero to three columns past the item's content,
      // or zero to three columns in at the top level.
      let run = null;
      if (marker) run = opener(line.slice(item));
      else if (item !== null) run = indent - item <= 3 ? opener(line.slice(indent)) : null;
      else if (indent <= 3) run = opener(line.slice(indent));
      if (run) {
        fence = { run, item };
        continue;
      }
    }
    let out = '';
    let at = 0;
    while (at < line.length) {
      if (comment) {
        const end = line.indexOf('-->', at);
        const stop = end < 0 ? line.length : end + 3;
        // One space per code point, so columns stay as tab expansion counted them (Codex round 14).
        out += ' '.repeat([...line.slice(at, stop)].length);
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
        const startsLine = at <= 3 && /^ *$/u.test(line.slice(0, at));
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

const blank = line => /^ *$/u.test(line.text);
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
