// Card E2: `import --list`, `--pick` and `--latest`. The list shows names, sizes and dates;
// a session file is opened only once the person has named it (ADR-26).
import { basename, dirname } from 'node:path';
import { InputError } from '../../errors.mjs';
import { findSessionFiles, shortId } from '../../session-files.mjs';
import { terminalLabel } from '../../text.mjs';
import { usage } from '../usage.mjs';
import { importFile } from './import.mjs';

const agentNames = { claude: 'Claude Code', codex: 'Codex' };
const shownByDefault = 20;
// Card I4 (PR #214) teaches the import to read .jsonl.zst; then this becomes true.
const readsCompressed = false;

/** The find options of an import command, or null when it names a file by path. */
export function findOptions(values, positionals) {
  const { provider, list, pick, latest, limit } = values;
  if (!list && pick === undefined && !latest && limit === undefined) return null;
  if (provider !== undefined && !Object.hasOwn(agentNames, provider)) throw new Error('Provider must be claude or codex.');
  if (positionals.length) throw new Error('Give a file, or one of --list, --pick and --latest, not both.');
  if ([list, pick !== undefined, latest].filter(Boolean).length > 1) throw new Error('Give one of --list, --pick and --latest.');
  if (limit !== undefined && !list) throw new Error('--limit goes with --list.');
  if (limit !== undefined && !(/^[1-9][0-9]{0,3}$/u.test(limit) && Number(limit) <= 1000)) throw new Error('Limit must be a number from 1 to 1000.');
  return { provider, list, pick, limit: limit === undefined ? shownByDefault : Number(limit) };
}

const two = number => String(number).padStart(2, '0');

function localTime(modified) {
  const date = new Date(modified);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  return kib < 1023.5 ? `${kib.toFixed(0)} KB` : `${(kib / 1024).toFixed(1)} MB`;
}

const cells = session => [
  shortId(session.id), agentNames[session.provider], localTime(session.modified), sizeText(session.size),
  // A folder name is the one text here that is not ours.
  (session.project === null ? '-' : terminalLabel(session.project)) + (session.compressed && !readsCompressed ? '  (compressed)' : ''),
];

function table(sessions) {
  const rows = [['#', 'ID', 'Agent', 'Last changed', 'Size', 'Project folder'], ...sessions.map((session, index) => [String(index + 1), ...cells(session)])];
  const widths = rows[0].map((_, column) => Math.max(...rows.map(row => row[column].length)));
  // The last column is not padded, so a long folder name adds no spaces to other lines.
  return rows.map(row => row.map((cell, column) => (column === row.length - 1 ? cell
    : column === 0 || column === 4 ? cell.padStart(widths[column]) : cell.padEnd(widths[column]))).join('  '));
}

// A short ID has eight characters, so a number of up to seven digits is never one.
const isNumber = pick => /^[1-9][0-9]{0,6}$/u.test(pick);

const notRead = count => `${count} ${count === 1 ? 'folder or file' : 'folders or files'} could not be read, so sessions may be missing.`;

function noSessions(provider, unreadable) {
  const agents = provider ? agentNames[provider] : 'Claude Code or Codex';
  return `No ${agents} sessions were found in the usual folders.${unreadable ? ` ${notRead(unreadable)}` : ''}`
    + ' To import a file from elsewhere: import --provider claude|codex <file.jsonl>';
}

function printList({ sessions, unreadable }, { provider, limit }) {
  if (sessions.length === 0) {
    console.log(noSessions(provider, unreadable));
    return;
  }
  const shown = sessions.slice(0, limit);
  console.log(table(shown).join('\n'));
  console.log(`\n${shown.length} of ${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}, last changed first.`
    + (shown.length < sessions.length ? ' Show more with --limit <n>.' : ''));
  if (unreadable) console.log(notRead(unreadable));
  if (!readsCompressed && shown.some(session => session.compressed)) console.log('Sessions marked (compressed) cannot be imported yet.');
  // A number is refused while files are missing from the order (findCommand).
  console.log('Import one with: import --pick <ID>.' + (unreadable ? '' : ' A number from the list works too, but moves when a session changes.'));
}

/** Where a compressed Codex file is, inside the Codex folder: its day folder, or the archive. */
function codexPlace({ path }) {
  const day = dirname(path);
  if (basename(day) === 'archived_sessions') return 'archived_sessions';
  return ['sessions', basename(dirname(dirname(day))), basename(dirname(day)), basename(day)].join('/');
}

/** The one session a pick names, or an error that says what to do; it never guesses. */
function picked(sessions, pick) {
  if (isNumber(pick)) {
    const session = sessions[Number(pick) - 1];
    if (!session) throw new Error(`There is no session number ${pick}; the list has ${sessions.length}. Run import --list again.`);
    return session;
  }
  const wanted = pick.toLowerCase();
  const matches = sessions.filter(session => session.id === wanted || shortId(session.id) === wanted);
  if (matches.length === 0) throw new Error('No session has that number or ID. Run import --list to see them.');
  if (matches.length > 1) throw new Error(`${matches.length} session files share that ID. Pick by the number in import --list.`);
  return matches[0];
}

/** Run `import --list`, `--pick` or `--latest`. */
export async function findCommand(options) {
  const found = await findSessionFiles({ provider: options.provider });
  if (options.list) return printList(found, options);
  if (found.sessions.length === 0) throw new Error(noSessions(options.provider, found.unreadable));
  // An order with files missing from it would make --latest an older session, and a number
  // another one (review round 1). An ID names the same file either way.
  if (found.unreadable && (options.pick === undefined || isNumber(options.pick))) {
    throw new Error(`${notRead(found.unreadable)} Nothing was imported. Run import --list and pick by ID.`);
  }
  const session = options.pick === undefined ? found.sessions[0] : picked(found.sessions, options.pick);
  const [id, agent, time, size, folder] = cells(session);
  if (session.compressed && !readsCompressed) {
    throw new Error(`Codex session ${id} (${time}) is compressed (.jsonl.zst), which this version cannot import. Its file is in ${codexPlace(session)} of your Codex folder and its name ends in ${id}.jsonl.zst. Decompress it there with zstd -d, then pick ${id} again.`);
  }
  // On stderr, so stdout is the same JSON as an import by path.
  console.error(`Importing ${agent} session ${id}, last changed ${time}, ${size}${session.project === null ? '' : `, from ${folder}`}.`);
  try {
    return await importFile(session.provider, session.path);
  } catch (error) {
    // An InputError is about this file. Anything else is about the ledger (locked, full or
    // not to be opened), where another session would not help.
    if (!(error instanceof InputError)) throw new Error(`${error.message} The ledger database may be in use or closed to you; try again.`);
    throw new Error(`${error.message} Nothing was imported. Run import --list to pick another session.`);
  }
}
