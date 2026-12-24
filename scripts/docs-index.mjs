// Card H17: one file per card, and the three shared views built from those files.
//   node scripts/docs-index.mjs          rebuild the generated parts
//   node scripts/docs-index.mjs --check  exit 1 if a generated part is stale or a card file is wrong
//   node scripts/docs-index.mjs --check --base REF
//                                        (card H28, CI) exit 1 if a card file is wrong or a generated
//                                        part was edited: one that matches REF or the merge base
//                                        of HEAD and REF is only stale, and main rebuilds it
// docs/cards/<ID>.md holds a card's board row; docs/evals/<ID>.md its eval and review
// rounds; docs/handoff/<ID>.md its checkpoints, new ones at the top. Only the text between
// the BEGIN and END GENERATED markers in docs/delivery-board.md, docs/evals.md and
// docs/handoff.md is written. A conflict there is fixed by running this again, never by
// hand. Node built-ins and src/text.mjs only; not part of the package.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalLabel } from '../src/text.mjs';
import { sectionHeadings } from './check-structure.mjs';
import { usersViewCheck } from './users-view.mjs';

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

// Card E2: a reviewed card has a hand-off note (AGENTS.md section 4, step 6). It was missed
// in H20g and again in E2. These cards were closed without one before the check.
const closedWithoutHandoff = new Set(['H20a', 'H20b', 'H20c', 'H24']);
export function handoffProblems(evals, handoffs) {
  const noted = new Set(handoffs.map(file => file.id));
  return evals.filter(({ id, text }) => id !== 'history' && !closedWithoutHandoff.has(id) && !noted.has(id) && /^#{2,4} Review\b/mu.test(text))
    .map(({ id }) => `docs/evals/${id}.md: a reviewed card needs a hand-off note; write docs/handoff/${id}.md (AGENTS.md section 4)`);
}

export function build(root) {
  const { cards, problems } = readCards(root);
  const ids = new Set(cards.map(card => card.id));
  const order = new Map(states.map((state, index) => [state, index]));
  const rows = [...cards]
    .sort((a, b) => (order.get(a.state) ?? 9) - (order.get(b.state) ?? 9) || naturalKey(a.id).localeCompare(naturalKey(b.id)))
    .map(card => card.row);
  const evals = sideFiles(root, 'docs/evals', ids, problems);
  problems.push(...usersViewCheck(root, evals)); // Card F5: a browser feature's eval shows the user's view.
  const handoffs = sideFiles(root, 'docs/handoff', ids, problems);
  problems.push(...handoffProblems(evals, handoffs));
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

// Card H28: the generated text of one part (line endings as LF), or null without exactly one
// marker pair.
export function partBody(text, name) {
  const empty = withPart(text, name, '');
  if (empty === null) return null;
  const lines = lf(text).split('\n');
  const begin = lines.findIndex(line => new RegExp(`^<!-- BEGIN GENERATED: ${name}(?: |-->)`, 'u').test(line));
  const end = lines.findIndex(line => line === `<!-- END GENERATED: ${name} -->`);
  return lines.slice(begin + 1, end).join('\n');
}

// Problems first: with any, nothing is written, so a wrong card file never reaches the board.
// Card H28: with `accepted` (path => generated bodies a branch may carry, such as its merge
// base's and the base branch's), a part that is one of them is only stale, not an edit: pull
// requests leave the generated parts alone, so they no longer conflict on them.
export function run(root, { check = false, accepted = null } = {}) {
  const { problems, parts } = build(root);
  const stale = [];
  const edited = [];
  const writes = [];
  for (const [path, { name, body }] of Object.entries(parts)) {
    const text = readFileSync(join(root, path), 'utf8');
    const next = withPart(text, name, body);
    if (next === null) {
      problems.push(`${path}: needs exactly one BEGIN and one END GENERATED line for ${name}, in that order`);
      continue;
    }
    if (next !== text) {
      writes.push([path, next]);
      if (accepted && !accepted(path).includes(partBody(text, name))) edited.push(path);
      else stale.push(path);
    }
  }
  if (!check && !problems.length) {
    for (const [path, next] of writes) writeFileSync(join(root, path), next);
    return { problems, stale: [], edited: [] };
  }
  return { problems, stale: check ? stale : [], edited: check ? edited : [] };
}

// The generated bodies of `path` at the merge base of HEAD and `ref`, and at `ref` itself, or
// null when `ref` cannot be read.
export function acceptedAt(root, ref) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let commits;
  try {
    commits = [git(['merge-base', 'HEAD', ref]), git(['rev-parse', '--verify', `${ref}^{commit}`])];
  } catch {
    return null;
  }
  const names = { 'docs/delivery-board.md': 'board', 'docs/evals.md': 'evals', 'docs/handoff.md': 'handoff' };
  return path => commits.map(commit => {
    try {
      return partBody(git(['show', `${commit}:${path}`]) + '\n', names[path]);
    } catch {
      return null;
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const check = process.argv.includes('--check');
  const baseAt = process.argv.indexOf('--base');
  // A push that creates a branch has no commit before it (all zeros): compare with main.
  const given = baseAt > 0 ? process.argv[baseAt + 1] : null;
  const base = given && /^0+$/u.test(given) ? 'origin/main' : given;
  const accepted = base ? acceptedAt(root, base) : null;
  if (base && !accepted) console.log(`docs-index: cannot read ${terminalLabel(base)}; checking freshness only`);
  const { problems, stale, edited } = run(root, { check, accepted });
  for (const problem of problems) console.log(`docs-index: ${terminalLabel(problem)}`);
  for (const path of edited) console.log(`docs-index: ${path}: the generated part was edited; take the base branch's copy (git checkout ${terminalLabel(base)} -- ${path}) and change only card files`);
  const strict = check && !accepted;
  for (const path of stale) console.log(`docs-index: ${path} is out of date${strict ? '; run node scripts/docs-index.mjs' : ' (fine: it is rebuilt on main)'}`);
  if (problems.length || edited.length || (strict && stale.length)) process.exitCode = 1;
  else console.log(check ? `docs-index: ${stale.length ? 'card files are fine' : 'up to date'}` : 'docs-index: rebuilt');
}
