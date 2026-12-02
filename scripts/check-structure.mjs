// Cards H16 and H18: the structure rules of scripts/check.mjs. Kept apart from the
// section 6 rules so neither file grows past the size budget it enforces.
import { readFileSync } from 'node:fs';
import { proseLines } from '../src/markdown.mjs';
import { terminalLabel } from '../src/text.mjs';

export { proseLines };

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
// A level-2 ATX heading as CommonMark reads it: up to three spaces of indent, a space or
// tab after "##", optional closing hashes. It is compared as "## " and its text with runs
// of spaces and tabs made one space, so spacing cannot hide a repeat (H16 round 3).
const levelTwo = /^ {0,3}##(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/u;

// The level-2 headings outside code fences, with each one's offset. The check, its tests,
// docs-index and K1's project-context all read headings through this one scan (H16 round 2;
// shared with K1 in H17 round 5).
export function sectionHeadings(text) {
  const headings = [];
  for (const { index, bare } of proseLines(text)) {
    const heading = levelTwo.exec(bare)?.[1]?.replace(/[ \t]+/gu, ' ');
    // "## ###" is an empty heading: its hashes are the closing sequence.
    if (heading && !/^#+$/u.test(heading)) headings.push({ index, heading: `## ${heading}` });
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
