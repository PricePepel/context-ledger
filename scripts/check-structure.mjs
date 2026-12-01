// Cards H16 and H18: the structure rules of scripts/check.mjs. Kept apart from the
// section 6 rules so neither file grows past the size budget it enforces.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { terminalLabel } from '../src/text.mjs';

// Card H16: a level-2 heading in docs/evals.md names one card's section. Repeats that were
// already there are listed in evals-duplicate-headings.json; any other repeat is a finding.
const evalsPath = 'docs/evals.md';

// Card H18: a code file stays at 400 lines or fewer, so an agent reads one small file per
// change and parallel branches rarely edit the same one. Files that were already longer,
// on main or on an open branch when H18 landed, are listed in file-size-baseline.json with
// that length; they may shrink but not grow. Lines are newline-separated, without a final
// empty one.
export const sizeBudget = 400;
const sizedFile = /\.(?:mjs|cjs|js|py)$/u;
const knownSizes = new Map(Object.entries(JSON.parse(readFileSync(new URL('./file-size-baseline.json', import.meta.url), 'utf8')).files));

export function lineCount(text) {
  const lines = text.split('\n');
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

// Card H18: src/lib/ holds leaf modules that every feature may import. A module there
// imports only other modules in src/lib/, so a feature folder can move or split without
// touching it. It uses static import and export declarations only: those start a line, so
// they can be read without parsing JavaScript, and a dynamic import() or require() there
// is itself a finding (H18 round 3, after two rounds of comment and string edge cases).
const libRoot = 'src/lib/';
// A declaration at the start of a line, possibly over several lines, up to its specifier:
// `import ... from '...'`, `export ... from '...'` or `import '...'`. Quoted names in the
// clause (`{ 'a-b' as a }`) are skipped as whole strings.
const staticDeclaration = /^[ \t]*(?:(?:import|export)\b(?:[^;'"`]|'[^'\n]*'|"[^"\n]*")*?\bfrom[ \t]*|import[ \t]*)(['"])([^'"\n]+)\1/gmu;
const dynamicLoad = /(?:^|[^.\w$])(?:import|require)[ \t]*\(/gu;

function leavesLib(path, target) {
  if (!target.startsWith('.')) return false;
  // A query or fragment is not part of the path (H18 round 3).
  const bare = target.replace(/[?#].*$/u, '');
  const resolved = posix.normalize(posix.join(posix.dirname(path), bare));
  // "src/lib" itself ("." in src/lib/, ".." one folder down) is inside the boundary.
  return !`${resolved}/`.startsWith(libRoot);
}

export function libBoundaryFindings(path, text) {
  if (!path.startsWith(libRoot) || !/\.(?:mjs|cjs|js)$/u.test(path)) return [];
  const found = [];
  for (const match of text.matchAll(staticDeclaration)) {
    if (leavesLib(path, match[2])) found.push({ index: match.index + match[0].search(/\S/u), target: match[2] });
  }
  for (const match of text.matchAll(dynamicLoad)) {
    const start = text.lastIndexOf('\n', match.index) + 1;
    // Comment lines are left alone; anything else that calls import() or require() is not.
    if (/^[ \t]*(?:\/\/|\/\*|\*)/u.test(text.slice(start, match.index + 1))) continue;
    found.push({ index: match.index + match[0].search(/import|require/u), target: null });
  }
  return found.sort((a, b) => a.index - b.index);
}
const knownRepeats = new Map(Object.entries(JSON.parse(readFileSync(new URL('./evals-duplicate-headings.json', import.meta.url), 'utf8')).headings));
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
  let index = 0;
  for (const line of text.split('\n')) {
    // A byte order mark before the first heading does not hide it (the raw-character
    // rule still reports the mark itself).
    const bare = (index === 0 && line.startsWith(byteOrderMark) ? line.slice(1) : line).replace(/\r$/u, '');
    const marker = fenceRun.exec(bare)?.[1];
    // A backtick run with a backtick after it is not a fence opener (CommonMark).
    const opens = marker && !(marker[0] === '`' && bare.slice(bare.indexOf(marker) + marker.length).includes('`'));
    if (comment) {
      // An HTML comment block runs to the line holding "-->": nothing in it is a heading
      // or a fence (CommonMark HTML block 2; H16 round 4).
      if (bare.includes('-->')) comment = false;
    } else if (fence) {
      const [, indent = '', close] = fenceClose.exec(bare) ?? [];
      if (close && close[0] === fence.run[0] && close.length >= fence.run.length && indent.length <= fence.indent + 3) fence = null;
    } else if (/^ {0,3}<!--/u.test(bare)) {
      comment = !bare.slice(bare.indexOf('<!--') + 4).includes('-->');
    } else if (opens) {
      fence = { run: marker, indent: bare.indexOf(marker) };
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
  for (const { index, target } of libBoundaryFindings(path, text)) {
    const message = target === null
      ? 'src/lib/ uses static import declarations only, so the boundary can be checked; replace this import() or require() with an import at the top of the file (card H18)'
      : `src/lib/ imports only from src/lib/, but this imports ${terminalLabel(target)}; move the shared part into src/lib/ or import it from the feature instead (card H18)`;
    found.push({ index, rule: 'lib-boundary', message });
  }
  if (path === evalsPath) {
    for (const { index, heading } of repeatedHeadings(text)) {
      found.push({ index, rule: 'repeated-heading', message: `"${terminalLabel(heading.slice(3))}" is already a section heading in docs/evals.md; add to that section, or name this card's section differently (card H16)` });
    }
  }
  return found;
}
