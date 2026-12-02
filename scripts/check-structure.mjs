// Cards H16 and H18: the structure rules of scripts/check.mjs. Kept apart from the
// section 6 rules so neither file grows past the size budget it enforces.
import { readFileSync } from 'node:fs';
import { terminalLabel } from '../src/text.mjs';

// Card H16: a level-2 heading in an evals file names one section; a repeat within the file
// is a finding. Card H17 moved each card's evals to docs/evals/<ID>.md and removed the
// repeats H16 had listed, so no repeat is allowed any more.
const evalsFile = /^docs\/evals(?:\.md|\/[^/]+\.md)$/u;

// Card H18: a code file stays at 400 lines or fewer, so an agent reads one small file per
// change and parallel branches rarely edit the same one. Files that were already longer,
// on main or on an open branch when H18 landed, are listed in file-size-baseline.json with
// that length; they may shrink but not grow. Lines are newline-separated, without a final
// empty one.
export const sizeBudget = 400;
const sizedFile = /\.(?:mjs|cjs|js|py)$/u;
const knownSizes = new Map(Object.entries(JSON.parse(readFileSync(new URL('./file-size-baseline.json', import.meta.url), 'utf8')).files));

export function lineCount(text) {
  // CRLF, LF and a lone CR each end a line (H18 round 5).
  const lines = text.split(/\r\n|\n|\r/u);
  if (lines.at(-1) === '') lines.pop();
  return lines.length;
}

export function sizeFinding(path, text, allowed = knownSizes) {
  if (!sizedFile.test(path) || /(?:^|\/)node_modules\//u.test(path)) return null;
  const count = lineCount(text);
  const limit = allowed.get(path) ?? sizeBudget;
  if (count <= limit) return null;
  return allowed.has(path)
    ? `${count} lines, longer than the ${limit} it had when card H18 set the budget; move code out into a new module instead of adding here`
    : `${count} lines, over the ${sizeBudget}-line budget; split it by command, route or feature, or if you moved a listed file, rename its entry in scripts/file-size-baseline.json (card H18)`;
}

const knownRepeats = new Map();
// A fence closes only on a run of the same character at least as long as the one that
// opened it, alone on its line (CommonMark), so a shorter run inside it is text (H16 round 1).
// A fence may also open on a list item's line ("- ```md", "10. ~~~"); its closing run may
// be indented by up to three spaces more than the item's content (H16 rounds 5 and 6).
const fenceRun = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})/u;
const fenceClose = /^( *)(`{3,}|~{3,})[ \t]*$/u;
// A level-2 ATX heading as CommonMark reads it: up to three spaces of indent, a space or
// tab after "##", optional closing hashes. It is compared as "## " and its text with runs
// of spaces and tabs made one space, so spacing cannot hide a repeat (H16 round 3).
const levelTwo = /^ {0,3}##(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/u;
const byteOrderMark = String.fromCodePoint(0xfeff);

// The level-2 headings outside code fences, with each one's offset. The check and its
// baseline test both read headings through this one scan (H16 round 2).
export function sectionHeadings(text) {
  const headings = [];
  let fence = null;
  let comment = false;
  // The content column of the list item the scan is in, or null outside a list. A fence
  // opened inside an item, on its marker line or on a continuation line, ends with the
  // item (H16 round 7, fixed by H17; continuation lines from H17 round 2).
  let item = null;
  let index = 0;
  for (const line of text.split('\n')) {
    // A byte order mark before the first heading does not hide it (the raw-character
    // rule still reports the mark itself).
    const bare = (index === 0 && line.startsWith(byteOrderMark) ? line.slice(1) : line).replace(/\r$/u, '');
    const indent = bare.length - bare.trimStart().length;
    const listMarker = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/u.exec(bare)?.[0];
    // A non-blank line indented less than the item's content leaves the item and its fence,
    // and is read as ordinary text. This comes first, so a sibling item that ends the fence
    // starts an item of its own (H17 round 3).
    if (fence?.list && bare.trim() && indent < fence.indent) fence = null;
    if (!fence && !comment && listMarker) item = listMarker.length;
    else if (bare.trim() && item !== null && indent < item) item = null;
    // Inside an item, an opener may sit up to three spaces past the item's content.
    const inner = item !== null && !listMarker && indent >= item ? bare.slice(item) : null;
    const marker = (inner !== null ? fenceRun.exec(inner) : fenceRun.exec(bare))?.[1];
    // A backtick run with a backtick after it is not a fence opener (CommonMark).
    const opens = marker && !(marker[0] === '`' && bare.slice(bare.indexOf(marker) + marker.length).includes('`'));
    if (comment) {
      // An HTML comment block runs to the line holding "-->": nothing in it is a heading
      // or a fence (CommonMark HTML block 2; H16 round 4).
      if (bare.includes('-->')) comment = false;
    } else if (fence) {
      // The closing run may be indented up to three spaces past the item's content in a
      // list, and up to three spaces at the top level, whatever the opener's own indent
      // (H16 round 7, fixed by H17).
      const [, indent = '', close] = fenceClose.exec(bare) ?? [];
      const room = fence.list ? fence.indent + 3 : 3;
      if (close && close[0] === fence.run[0] && close.length >= fence.run.length && indent.length <= room) fence = null;
    } else if (/^ {0,3}<!--/u.test(bare)) {
      comment = !bare.slice(bare.indexOf('<!--') + 4).includes('-->');
    } else if (opens) {
      const at = bare.indexOf(marker);
      fence = listMarker ? { run: marker, indent: at, list: true }
        : inner !== null ? { run: marker, indent: item, list: true }
          : { run: marker, indent: at, list: false };
    } else {
      const text = levelTwo.exec(bare)?.[1]?.replace(/[ \t]+/gu, ' ');
      // "## ###" is an empty heading: its hashes are the closing sequence.
      if (text && !/^#+$/u.test(text)) headings.push({ index, heading: `## ${text}` });
    }
    index += line.length + 1;
  }
  return headings;
}

export function repeatedHeadings(text, allowed = knownRepeats) {
  const counts = new Map();
  const repeats = [];
  for (const { index, heading } of sectionHeadings(text)) {
    const count = (counts.get(heading) ?? 0) + 1;
    counts.set(heading, count);
    if (count > (allowed.get(heading) ?? 1)) repeats.push({ index, heading });
  }
  return repeats;
}


// Every structure finding for one file, as { index, rule, message }.
export function structureFindings(path, text) {
  const found = [];
  const size = sizeFinding(path, text);
  if (size) found.push({ index: 0, rule: 'file-size', message: size });
  if (evalsFile.test(path)) {
    for (const { index, heading } of repeatedHeadings(text)) {
      found.push({ index, rule: 'repeated-heading', message: `"${terminalLabel(heading.slice(3))}" is already a section heading in this file; add to that section, or name this section differently (cards H16, H17)` });
    }
  }
  return found;
}
