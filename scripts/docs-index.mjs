// Card H17: one file per card, and the three shared views built from those files.
//   node scripts/docs-index.mjs          rebuild the generated parts
//   node scripts/docs-index.mjs --check  exit 1 if a generated part is stale or a card file is wrong
// docs/cards/<ID>.md holds a card's board row; docs/evals/<ID>.md its eval and review
// rounds; docs/handoff/<ID>.md its checkpoints, newest first. Only the text between the
// BEGIN and END GENERATED markers in docs/delivery-board.md, docs/evals.md and
// docs/handoff.md is written. A conflict there is fixed by running this again, never by
// hand. Node built-ins and src/text.mjs only; not part of the package.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalLabel } from '../src/text.mjs';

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

export function stateOf(row) {
  const text = row.split('|').at(-2)?.trim() ?? '';
  return states.find(state => text.startsWith(state));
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
    if (row.split(/(?<!\\)\|/u).length - 2 < 5) problems.push(`${path}: the row has fewer than five cells`);
    if (!stateOf(row)) problems.push(`${path}: the state is not one of ${states.join(', ')}`);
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
  const handoffList = handoffs
    .filter(file => file.id !== 'history')
    .map(file => ({ ...file, heading: firstHeading(file.text), date: newestDate(firstHeading(file.text)) || newestDate(file.text) }))
    .sort((a, b) => b.date.localeCompare(a.date) || naturalKey(a.id).localeCompare(naturalKey(b.id)))
    .map(file => `- ${file.date || 'undated'} [${file.id}](handoff/${file.name}): ${linkText(file.heading)}`);
  handoffList.push('- [history](handoff/history.md): checkpoints from before H17 that name no card');
  return {
    problems,
    parts: {
      'docs/delivery-board.md': { name: 'board', body: [header, ...rows].join('\n') },
      'docs/evals.md': { name: 'evals', body: evalsList.join('\n') },
      'docs/handoff.md': { name: 'handoff', body: handoffList.join('\n') },
    },
  };
}

// The file with the text between its markers replaced; null when the markers are missing.
export function withPart(text, name, body) {
  const begin = new RegExp(`<!-- BEGIN GENERATED: ${name}\\b[^\\n]*-->\\n`, 'u');
  const end = `<!-- END GENERATED: ${name} -->`;
  const start = text.search(begin);
  const stop = text.indexOf(end);
  if (start < 0 || stop < start) return null;
  const opening = text.slice(start).match(begin)[0];
  return `${text.slice(0, start)}${opening}${body}\n${text.slice(stop)}`;
}

export function run(root, { check = false } = {}) {
  const { problems, parts } = build(root);
  const stale = [];
  for (const [path, { name, body }] of Object.entries(parts)) {
    const text = lf(readFileSync(join(root, path), 'utf8'));
    const next = withPart(text, name, body);
    if (next === null) {
      problems.push(`${path}: the BEGIN and END GENERATED markers for ${name} are missing`);
      continue;
    }
    if (next !== text) {
      if (check) stale.push(path);
      else writeFileSync(join(root, path), next);
    }
  }
  return { problems, stale };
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
