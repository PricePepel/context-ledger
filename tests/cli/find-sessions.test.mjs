// Card E2: find the session files Claude Code and Codex keep, and import the one a person
// picks. Synthetic transcripts in temporary folders only; the real folders are never read.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { findOptions } from '../../src/cli/commands/find-sessions.mjs';
import { findSessionFiles, sessionFolders, shortId } from '../../src/session-files.mjs';
import { openStore } from '../../src/store.mjs';

const ids = {
  atlas: '11111111-1111-4111-8111-1111aaaa0001',
  borea: '22222222-2222-4222-8222-2222bbbb0002',
  codex: '019b0000-3333-7333-8333-3333cccc0003',
  packed: '019b0000-4444-7444-8444-4444dddd0004',
  old: '019a0000-5555-7555-8555-5555eeee0005',
};
const claudeText = text => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`;
const codexText = text => `${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })}\n`;
const at = minute => new Date(2026, 0, 2, 3, minute);

async function put(path, text, minute) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  await utimes(path, at(minute), at(minute));
  return path;
}

/** Five sessions and, beside them, everything that must not be listed. */
async function machine(t) {
  const home = await mkdtemp(join(tmpdir(), 'ledger-e2-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const projects = join(home, 'claude', 'projects');
  const day = join(home, 'codex', 'sessions', '2026', '01', '02');
  const paths = {
    atlas: await put(join(projects, 'C--work-atlas', `${ids.atlas}.jsonl`), claudeText('Plan Atlas.'), 50),
    borea: await put(join(projects, 'C--work-borea', `${ids.borea}.jsonl`), 'not a transcript', 40),
    codex: await put(join(day, `rollout-2026-01-02T03-30-00-${ids.codex}.jsonl`), codexText('Pin Orion.'), 30),
    packed: await put(join(day, `rollout-2026-01-02T03-20-00-${ids.packed}.jsonl.zst`), 'zstd bytes', 20),
    old: await put(join(home, 'codex', 'archived_sessions', `rollout-2025-12-01T03-10-00-${ids.old}.jsonl`), codexText('Old.'), 10),
  };
  await put(join(projects, 'C--work-atlas', ids.atlas, 'subagents', `${ids.borea}.jsonl`), claudeText('Subagent.'), 59);
  await put(join(projects, 'C--work-atlas', 'agent-1234.jsonl'), claudeText('Old subagent.'), 58);
  await put(join(projects, 'C--work-atlas', 'memory', 'MEMORY.md'), 'notes', 57);
  await put(join(day, 'notes.jsonl'), codexText('Not a rollout.'), 56);
  await put(join(home, 'codex', 'sessions', 'other', '01', '02', `rollout-x-${ids.old}.jsonl`), codexText('Not a year.'), 55);
  const env = { CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex') };
  return { home, env, paths, projects, database: join(home, 'db', 'ledger.sqlite') };
}

function cli(args, { env, database, home }) {
  return new Promise(resolve => {
    execFile(process.execPath, ['src/cli.mjs', 'import', ...args], { env: { ...process.env, ...env, CONTEXT_LEDGER_DB: database }, encoding: 'utf8' }, (error, stdout, stderr) => {
      for (const text of [stdout, stderr]) assert.ok(!text.includes(home), 'no path of the machine is printed');
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}
const stored = database => { const store = openStore(database); try { return store.list('', null); } finally { store.close(); } };

test('E2.1: it finds the session files of both agents, last changed first, and nothing else', async t => {
  const { env, paths } = await machine(t);
  const { sessions, unreadable } = await findSessionFiles({ env });
  assert.equal(unreadable, 0);
  assert.deepEqual(sessions.map(session => session.path), [paths.atlas, paths.borea, paths.codex, paths.packed, paths.old]);
  assert.deepEqual(sessions.map(session => session.id), [ids.atlas, ids.borea, ids.codex, ids.packed, ids.old]);
  assert.deepEqual(sessions.map(session => session.project), ['C--work-atlas', 'C--work-borea', null, null, null]);
  assert.deepEqual(sessions.map(session => session.compressed), [false, false, false, true, false]);
  assert.equal(sessions[1].size, 'not a transcript'.length);
  assert.equal(sessions[0].modified, at(50).getTime());
  const only = async provider => (await findSessionFiles({ env, provider })).sessions.map(session => session.provider);
  assert.deepEqual(await only('claude'), ['claude', 'claude']);
  assert.deepEqual(await only('codex'), ['codex', 'codex', 'codex']);
});

test('E2.1: the folders are the agents\' own, and their variables move them', () => {
  const home = join(tmpdir(), 'somebody');
  const usual = { claude: join(home, '.claude', 'projects'), codex: [join(home, '.codex', 'sessions'), join(home, '.codex', 'archived_sessions')] };
  assert.deepEqual(sessionFolders({}, home), usual);
  assert.deepEqual(sessionFolders({ CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }, home), usual);
  const moved = sessionFolders({ CLAUDE_CONFIG_DIR: join(home, 'a'), CODEX_HOME: join(home, 'b') }, home);
  assert.equal(moved.claude, join(home, 'a', 'projects'));
  assert.equal(moved.codex[0], join(home, 'b', 'sessions'));
});

test('E2.1: links to folders and files are not followed', async t => {
  const { env, projects, paths, home } = await machine(t);
  const outside = join(home, 'outside');
  await put(join(outside, `${ids.old}.jsonl`), claudeText('Outside.'), 59);
  // A junction needs no privilege on Windows; a file link may.
  await symlink(outside, join(projects, 'C--linked'), 'junction');
  await symlink(paths.atlas, join(projects, 'C--work-borea', `${ids.packed}.jsonl`)).catch(error => {
    if (error.code !== 'EPERM') throw error;
  });
  assert.equal((await findSessionFiles({ env })).sessions.length, 5);
});

test('E2.3: the module that lists has no call that opens or reads a file', () => {
  const text = readFileSync(new URL('../../src/session-files.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...text.matchAll(/^import .*$/gmu)].map(match => match[0]), [
    "import { lstat, readdir } from 'node:fs/promises';",
    "import { homedir } from 'node:os';",
    "import { join, resolve } from 'node:path';",
  ]);
  assert.doesNotMatch(text, /\bimport\s*\(|\brequire\b|getBuiltinModule/u);
});

test('E2.9: a missing folder is no session and no error; one that cannot be read is counted', async t => {
  const { home, env } = await machine(t);
  assert.deepEqual(await findSessionFiles({ env: {}, home: join(home, 'nobody') }), { sessions: [], unreadable: 0 });
  // A file where a folder should be cannot be read as one, on every system.
  await rm(join(home, 'codex', 'archived_sessions'), { recursive: true });
  await writeFile(join(home, 'codex', 'archived_sessions'), 'a file');
  const found = await findSessionFiles({ env });
  assert.equal(found.sessions.length, 4);
  assert.equal(found.unreadable, 1);
  const { code, stdout } = await cli(['--list'], { env, home, database: join(home, 'none.sqlite') });
  assert.equal(code, 0);
  assert.match(stdout, /1 folder or file could not be read, so sessions may be missing/u);
  // Review round 2: a number would be refused now, so the list does not offer one.
  assert.doesNotMatch(stdout, /A number from the list/u);
});

test('E2 review 1: with a folder that cannot be read, only an ID imports', async t => {
  const box = await machine(t);
  await rm(join(box.home, 'codex', 'sessions'), { recursive: true });
  await writeFile(join(box.home, 'codex', 'sessions'), 'a file');
  const [latest, number, id] = await Promise.all([
    cli(['--latest', '--provider', 'codex'], box),
    cli(['--pick', '1'], box),
    cli(['--pick', 'eeee0005'], { ...box, database: join(box.home, 'id.sqlite') }),
  ]);
  for (const refused of [latest, number]) {
    assert.equal(refused.code, 1);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /could not be read, .* Nothing was imported\. Run import --list and pick by ID\./u);
  }
  assert.equal(existsSync(box.database), false);
  assert.equal(id.code, 0, id.stderr);
});

test('E2 review 1: a session the import refuses says what to do next', async t => {
  const box = await machine(t);
  await put(join(box.projects, 'C--new', `${ids.old}.jsonl`), '', 59);
  const [text, empty] = await Promise.all([
    cli(['--pick', 'bbbb0002'], box),
    cli(['--latest'], { ...box, database: join(box.home, 'empty.sqlite') }),
  ]);
  for (const { code, stderr } of [text, empty]) {
    assert.equal(code, 1);
    assert.match(stderr, /\. Nothing was imported\. Run import --list to pick another session\.$/mu);
  }
  // A file where the database folder should be: the ledger is at fault, not the session.
  const closed = await cli(['--pick', 'aaaa0001'], { ...box, database: join(box.paths.atlas, 'ledger.sqlite') });
  assert.equal(closed.code, 1);
  assert.match(closed.stderr, /Cannot open the ledger database\. The ledger database may be in use or closed to you; try again\.$/mu);
});

test('E2 review 1: a compressed session is one session with its decompressed file, and then imports', async t => {
  const box = await machine(t);
  await put(box.paths.packed.slice(0, -'.zst'.length), codexText('Unpacked.'), 20);
  const { sessions } = await findSessionFiles({ env: box.env });
  assert.deepEqual(sessions.filter(session => session.id === ids.packed).map(session => session.compressed), [false]);
  const { code, stderr } = await cli(['--pick', 'dddd0004'], box);
  assert.equal(code, 0, stderr);
});

test('E2 review 2: a compressed session in the archive is said to be there', async t => {
  const box = await machine(t);
  await put(join(box.home, 'codex', 'archived_sessions', `rollout-2025-12-02T03-10-00-${ids.borea}.jsonl.zst`), 'zstd bytes', 59);
  const { code, stderr } = await cli(['--latest'], box);
  assert.equal(code, 1);
  assert.match(stderr, /Its file is in archived_sessions of your Codex folder and its name ends in bbbb0002\.jsonl\.zst\./u);
});

test('E2 review 1: the list shows 20, and a number past them still picks its session', async t => {
  const box = await machine(t);
  await Promise.all(Array.from({ length: 20 }, (_, index) => put(
    join(box.projects, 'C--many', `33333333-3333-4333-8333-33333333${String(index).padStart(4, '0')}.jsonl`), claudeText(`Many ${index}.`), 51)));
  const [list, pick] = await Promise.all([cli(['--list'], box), cli(['--pick', '21'], box)]);
  assert.match(list.stdout, /20 of 25 sessions/u);
  assert.doesNotMatch(list.stdout, /aaaa0001/u);
  assert.match(pick.stderr, /session aaaa0001/u);
  assert.equal(pick.code, 0, pick.stderr);
});

test('E2.2, E2.3, E2.8: --list prints the table and touches no database', async t => {
  const box = await machine(t);
  const { code, stdout, stderr } = await cli(['--list'], box);
  assert.equal(code, 0, stderr);
  assert.equal(stderr, '');
  const lines = stdout.split('\n').map(line => line.trimStart());
  assert.match(lines[0], /^# +ID +Agent +Last changed +Size +Project folder$/u);
  assert.match(lines[1], /^1 +aaaa0001 +Claude Code +2026-01-02 03:50 +\d+ B +C--work-atlas$/u);
  assert.match(lines[2], /^2 +bbbb0002 +Claude Code +2026-01-02 03:40 +16 B +C--work-borea$/u);
  assert.match(lines[3], /^3 +cccc0003 +Codex +2026-01-02 03:30 +\d+ B +-$/u);
  assert.match(lines[4], /^4 +dddd0004 +Codex +2026-01-02 03:20 +10 B +- +\(compressed\)$/u);
  assert.match(stdout, /5 of 5 sessions, last changed first\.\n/u);
  assert.match(stdout, /marked \(compressed\) cannot be imported yet/u);
  assert.match(stdout, /import --pick <ID>/u);
  assert.equal(existsSync(box.database), false);

  const short = await cli(['--list', '--limit', '1', '--provider', 'codex'], box);
  assert.match(short.stdout, /1 of 3 sessions, last changed first\. Show more with --limit <n>\./u);
  assert.doesNotMatch(short.stdout, /Claude Code|\(compressed\)/u);
});

test('E2.4, E2.11: a pick by number, short ID or whole ID stores what an import by path stores', async t => {
  const box = await machine(t);
  const byPath = { ...box, database: join(box.home, 'path.sqlite') };
  const [number, whole, path] = await Promise.all([
    cli(['--pick', '1'], box),
    cli(['--pick', ids.codex.toUpperCase(), '--provider', 'codex'], { ...box, database: join(box.home, 'whole.sqlite') }),
    new Promise(resolve => {
      execFile(process.execPath, ['src/cli.mjs', 'import', '--provider', 'claude', box.paths.atlas], { env: { ...process.env, CONTEXT_LEDGER_DB: byPath.database }, encoding: 'utf8' }, (error, stdout) => resolve(stdout));
    }),
  ]);
  assert.equal(number.code, 0, number.stderr);
  assert.match(number.stderr, /^Importing Claude Code session aaaa0001, last changed 2026-01-02 03:50, \d+ B, from C--work-atlas\.$/mu);
  const { importedAt: _, ...session } = JSON.parse(number.stdout).session;
  const { importedAt: __, ...expected } = JSON.parse(path).session;
  assert.deepEqual(session, expected);
  assert.equal(whole.code, 0, whole.stderr);
  assert.equal(JSON.parse(whole.stdout).session.provider, 'codex');
  const short = await cli(['--pick', shortId(ids.codex)], box);
  assert.equal(short.code, 0, short.stderr);
  assert.deepEqual(stored(box.database).map(item => item.provider).sort(), ['claude', 'codex']);
});

test('E2.5: an ID names the same file after another session changes; the number does not', async t => {
  const box = await machine(t);
  await utimes(box.paths.codex, at(55), at(55));
  const [number, id] = await Promise.all([
    cli(['--pick', '1'], box),
    cli(['--pick', 'aaaa0001'], { ...box, database: join(box.home, 'second.sqlite') }),
  ]);
  assert.match(number.stderr, /session cccc0003/u);
  assert.match(id.stderr, /session aaaa0001/u);
});

test('E2.6: --latest takes the session changed last, of one agent if named', async t => {
  const box = await machine(t);
  const [all, codex] = await Promise.all([
    cli(['--latest'], box),
    cli(['--latest', '--provider', 'codex'], { ...box, database: join(box.home, 'codex.sqlite') }),
  ]);
  assert.match(all.stderr, /session aaaa0001/u);
  assert.equal(JSON.parse(all.stdout).session.provider, 'claude');
  assert.match(codex.stderr, /session cccc0003/u);
});

test('E2.7, E2.8: a pick that names no importable session imports nothing and says why', async t => {
  const box = await machine(t);
  await put(join(box.projects, 'C--copy', `${ids.atlas}.jsonl`), claudeText('A copy.'), 5);
  await utimes(box.paths.packed, at(59), at(59));
  const empty = { ...box, env: { CLAUDE_CONFIG_DIR: join(box.home, 'no'), CODEX_HOME: join(box.home, 'no') } };
  const cases = [
    [['--pick', '99'], box, /no session number 99; the list has 6/u],
    [['--pick', 'ffff9999'], box, /No session has that number or ID/u],
    [['--pick', ''], box, /No session has that number or ID/u],
    [['--pick', 'aaaa0001'], box, /2 session files share that ID/u],
    [['--pick', 'dddd0004'], box, /Codex session dddd0004 .* is compressed .* in sessions\/2026\/01\/02 of your Codex folder .*zstd -d/u],
    // The newest is the compressed one: --latest refuses, it does not take the next.
    [['--latest'], box, /Codex session dddd0004 .* is compressed/u],
    [['--latest'], empty, /No Claude Code or Codex sessions were found/u],
  ];
  const results = await Promise.all(cases.map(([args, where]) => cli(args, where)));
  for (const [index, { code, stdout, stderr }] of results.entries()) {
    assert.equal(code, 1, cases[index][0].join(' '));
    assert.equal(stdout, '');
    assert.match(stderr, cases[index][2]);
  }
  assert.equal(existsSync(box.database), false);
  const none = await cli(['--list', '--provider', 'codex'], empty);
  assert.equal(none.code, 0);
  assert.match(none.stdout, /^No Codex sessions were found in the usual folders\. .*<file\.jsonl>$/mu);
});

test('E2.7: options that do not go together are refused before anything is read', () => {
  const refused = [
    [{ list: true, pick: '1' }, [], /Give one of/u],
    [{ pick: '1', latest: true }, [], /Give one of/u],
    [{ latest: true }, ['a.jsonl'], /not both/u],
    [{ limit: '5' }, [], /--limit goes with --list/u],
    [{ pick: '1', limit: '5' }, [], /--limit goes with --list/u],
    [{ list: true, limit: '0' }, [], /from 1 to 1000/u],
    [{ list: true, limit: '1001' }, [], /from 1 to 1000/u],
    [{ list: true, provider: 'toString' }, [], /Provider must be/u],
  ];
  for (const [values, positionals, message] of refused) assert.throws(() => findOptions(values, positionals), { message });
  assert.equal(findOptions({ provider: 'claude' }, ['a.jsonl']), null);
  assert.equal(findOptions({ list: true }, []).limit, 20);
  assert.equal(findOptions({ list: true, limit: '1000' }, []).limit, 1000);
});

test('E2.10: a control or bidi character in a folder name is shown as its code, on one line', async t => {
  const box = await machine(t);
  const rlo = String.fromCodePoint(0x202e);
  await put(join(box.projects, `C--odd${rlo}name`, `${ids.old}.jsonl`), claudeText('Odd.'), 58);
  const [list, pick] = await Promise.all([cli(['--list'], box), cli(['--latest'], box)]);
  assert.ok(![list.stdout, pick.stderr].some(text => text.includes(rlo)));
  assert.match(list.stdout, /C--odd\\u202ename$/mu);
  assert.match(pick.stderr, /from C--odd\\u202ename\.$/mu);
});
