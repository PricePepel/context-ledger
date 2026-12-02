// Card H17: one file per card, and the three shared views built from those files.
//   node scripts/docs-index.mjs          rebuild the generated parts
//   node scripts/docs-index.mjs --check  exit 1 if a generated part is stale or a card file is wrong
// docs/cards/<ID>.md holds a card's board row; docs/evals/<ID>.md its eval and review
// rounds; docs/handoff/<ID>.md its checkpoints, new ones at the top. Only the text between
// the BEGIN and END GENERATED markers in docs/delivery-board.md, docs/evals.md and
// docs/handoff.md is written. A conflict there is fixed by running this again, never by
// hand. Node built-ins and src/text.mjs only; not part of the package.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalLabel } from '../src/text.mjs';
import { sectionHeadings } from './check-structure.mjs';

export const states = ['In progress', 'In review', 'Ready', 'Backlog', 'Done'];
const cardId = /^[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/u;
const header = '| Card | Owner | Branch or PR | Scope | State |\n| --- | --- | --- | --- | --- |';
const lf = text => text.replace(/\r\n/gu, '\n');

function markdownFiles(root, folder) {
  try {
    return readdirSync(join(root, folder), { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
      .map(entry => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// Natural order for card IDs: C3 before C10, and H18 before H18b.
const naturalKey = id => id.toLowerCase().split(/(\d+)/u).map(part => (/^\d+$/u.test(part) ? part.padStart(6, '0') : part)).join('');

// A row's cells, split on pipes that no backslash escapes.
const cellsOf = row => row.split(/(?<!\\)\|/u).slice(1, -1).map(cell => cell.trim());

// The state cell is one of the five states, alone, followed by a closed note in brackets,
// by ": " and a remark, or by both: "Done (merged 2026-12-01, #146)", "In review: PR #160",
// "Done (merged 2026-11-30, #127): gate failed". "Donezo" and an unclosed "Done (merged"
// are refused (H17 rounds 1, 2 and 4).
export function stateOf(row) {
  const text = cellsOf(row).at(-1) ?? '';
  return states.find(state => new RegExp(`^${state}(?: \\([^()]*\\))?(?:: .+)?$`, 'u').test(text));
}

// Every card file, with the problems that would make the board wrong.
export function readCards(root) {
  const cards = [];
  const problems = [];
  const seen = new Map();
  for (const name of markdownFiles(root, 'docs/cards')) {
    const id = name.slice(0, -3);
    const path = `docs/cards/${name}`;
    const lines = lf(readFileSync(join(root, path), 'utf8')).split('\n').filter(line => line.trim());
    if (!cardId.test(id) || !/\d/u.test(id)) problems.push(`${path}: the file name is not a card ID`);
    if (lines.length !== 1 || !lines[0].startsWith('| ') || !lines[0].endsWith(' |')) {
      problems.push(`${path}: holds exactly one board row, "| ID title | owner | branch or PR | scope | state |"`);
      continue;
    }
    const row = lines[0];
    const rowId = row.slice(2).split(/\s/u)[0];
    if (rowId !== id) problems.push(`${path}: the row starts with ${terminalLabel(rowId)}, not ${terminalLabel(id)}`);
    const cells = cellsOf(row).length;
    if (cells !== 5) problems.push(`${path}: the row has ${cells} cells, not five (write a pipe inside a cell as \\|)`);
    // H17 follow-up: the row is shown here and in docs/delivery-board.md, a folder apart, so a
    // relative link is wrong in one of them. Link from the repository root or to a web page.
    // Inline links only; write card rows with inline links.
    const relative = [...row.matchAll(/\]\(\s*<?([^)\s>]+)/gu)].map(match => match[1]).filter(target => !/^(?:\/[^/]|[a-z][a-z\d+.-]*:)/iu.test(target));
    for (const target of relative) problems.push(`${path}: the link ${terminalLabel(target)} is relative; start it at the repository root (/docs/...), since the row is also shown in docs/delivery-board.md`);
    if (!stateOf(row)) problems.push(`${path}: the state is not one of ${states.join(', ')}, alone or followed by a note in brackets`);
    const lower = id.toLowerCase();
    if (seen.has(lower)) problems.push(`${path}: the same card ID as ${seen.get(lower)}`);
    seen.set(lower, path);
    cards.push({ id, row, state: stateOf(row) });
  }
  return { cards, problems };
}

// Card files in docs/evals/ or docs/handoff/ are named after a card on the board, or are
// history.md.
function sideFiles(root, folder, cardIds, problems) {
  const files = [];
  for (const name of markdownFiles(root, folder)) {
    const id = name.slice(0, -3);
    if (id !== 'history' && !cardIds.has(id)) problems.push(`${folder}/${name}: no card ${terminalLabel(id)} in docs/cards/ (name it after a card, case included)`);
    files.push({ id, name, text: lf(readFileSync(join(root, folder, name), 'utf8')) });
  }
  return files;
}

const firstHeading = text => text.split('\n').find(line => /^#{1,2} /u.test(line))?.replace(/^#{1,2} /u, '').trim() ?? '';
const newestDate = text => (text.match(/\b20\d\d-\d\d-\d\d\b/gu) ?? []).sort().at(-1) ?? '';
const linkText = text => text.replace(/[[\]|]/gu, ' ').replace(/\s+/gu, ' ').trim();

export function build(root) {
  const { cards, problems } = readCards(root);
  const ids = new Set(cards.map(card => card.id));
  const order = new Map(states.map((state, index) => [state, index]));
  const rows = [...cards]
    .sort((a, b) => (order.get(a.state) ?? 9) - (order.get(b.state) ?? 9) || naturalKey(a.id).localeCompare(naturalKey(b.id)))
    .map(card => card.row);
  const evals = sideFiles(root, 'docs/evals', ids, problems);
  const handoffs = sideFiles(root, 'docs/handoff', ids, problems);
  const evalsList = evals
    .sort((a, b) => (a.id === 'history') - (b.id === 'history') || naturalKey(a.id).localeCompare(naturalKey(b.id)))
    .map(file => `- [${file.id}](evals/${file.name}): ${linkText(firstHeading(file.text))}`);
  // A card's newest checkpoint is its level-2 heading with the latest date, wherever it is
  // in the file (H17 round 1: two old files were not newest first); with no dated heading,
  // the first one. Headings are read by the fence-aware scan, so an example in a code
  // fence is never taken for a checkpoint (H17 round 3).
  const newestCheckpoint = text => {
    const headings = sectionHeadings(text).map(found => found.heading.slice(3).trim());
    const dated = headings.map(heading => ({ heading, date: newestDate(heading) })).filter(entry => entry.date);
    return dated.sort((a, b) => b.date.localeCompare(a.date))[0] ?? { heading: headings[0] ?? firstHeading(text), date: '' };
  };
  const handoffList = handoffs
    .filter(file => file.id !== 'history')
    .map(file => ({ ...file, ...newestCheckpoint(file.text) }))
    .sort((a, b) => b.date.localeCompare(a.date) || naturalKey(a.id).localeCompare(naturalKey(b.id)))
    .map(file => `- ${file.date || 'undated'} [${file.id}](handoff/${file.name}): ${linkText(file.heading)}`);
  // H17 round 6: link the history file only when it is there.
  if (handoffs.some(file => file.id === 'history')) handoffList.push('- [history](handoff/history.md): checkpoints from before H17 that name no card');
  return {
    problems,
    parts: {
      'docs/delivery-board.md': { name: 'board', body: [header, ...rows].join('\n') },
      'docs/evals.md': { name: 'evals', body: evalsList.join('\n') },
      'docs/handoff.md': { name: 'handoff', body: handoffList.join('\n') },
    },
  };
}

// The file with the text between its markers replaced, or null unless the file holds
// exactly one BEGIN line and one END line for that part, each alone on its line, in that
// order (H17 round 1: a second pair was ignored). The generated text takes the file's own
// line ending, and the text outside the markers is kept byte for byte.
export function withPart(text, name, body) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/(?<=\n)/u);
  // One whole comment per marker line, with no second comment on it (H17 round 2).
  // The name is followed by a space or the comment's close, so "board-backup" is not "board"
  // (H17 round 4).
  const isBegin = line => new RegExp(`^<!-- BEGIN GENERATED: ${name}(?: (?:(?!-->)[^\\n])*)?-->\\r?\\n?$`, 'u').test(line);
  const isEnd = line => new RegExp(`^<!-- END GENERATED: ${name} -->\\r?\\n?$`, 'u').test(line);
  const begins = lines.flatMap((line, index) => (isBegin(line) ? [index] : []));
  const ends = lines.flatMap((line, index) => (isEnd(line) ? [index] : []));
  // Every marker comment counts, two on one line included; prose that names the part does
  // not (H17 round 3).
  // The same name rule as the marker lines: the name ends at a space or the comment's close,
  // so a "board-backup" marker is not a mention of "board" (H17 round 5).
  const mentions = (text.match(new RegExp(`<!-- (?:BEGIN|END) GENERATED: ${name}(?= |-->)`, 'gu')) ?? []).length;
  if (begins.length !== 1 || ends.length !== 1 || mentions !== 2 || ends[0] < begins[0]) return null;
  const generated = body ? `${body.split('\n').join(eol)}${eol}` : '';
  return lines.slice(0, begins[0] + 1).join('') + generated + lines.slice(ends[0]).join('');
}

// Problems first: with any, nothing is written, so a wrong card file never reaches the board.
export function run(root, { check = false } = {}) {
  const { problems, parts } = build(root);
  const stale = [];
  const writes = [];
  for (const [path, { name, body }] of Object.entries(parts)) {
    const text = readFileSync(join(root, path), 'utf8');
    const next = withPart(text, name, body);
    if (next === null) {
      problems.push(`${path}: needs exactly one BEGIN and one END GENERATED line for ${name}, in that order`);
      continue;
    }
    if (next !== text) {
      stale.push(path);
      writes.push([path, next]);
    }
  }
  if (!check && !problems.length) {
    for (const [path, next] of writes) writeFileSync(join(root, path), next);
    return { problems, stale: [] };
  }
  return { problems, stale: check ? stale : [] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const check = process.argv.includes('--check');
  const { problems, stale } = run(root, { check });
  for (const problem of problems) console.log(`docs-index: ${terminalLabel(problem)}`);
  for (const path of stale) console.log(`docs-index: ${path} is out of date; run node scripts/docs-index.mjs`);
  if (problems.length || stale.length) process.exitCode = 1;
  else console.log(check ? 'docs-index: up to date' : 'docs-index: rebuilt');
}
