// Card F1: regressions from Codex review rounds 3 to 6 (docs/evals/F1.md). Synthetic sessions only.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { checkCatalogue, classify, correctionsReport, findCorrections } from '../../src/corrections.mjs';
import { storedSessions } from '../../src/cli/commands/corrections.mjs';
import { openStore } from '../../src/store.mjs';
import { assistant, catalogue, cp, ledgerWith, run, user } from './corrections-fixtures.mjs';

const tiny = (signals, exceptions) => checkCatalogue({ signals: { start: [], anywhere: signals, exceptions }, kinds: [{ id: 'k', label: 'K', home: 'rule', terms: ['push'] }] });

test('round 3: overlapping matches of one exception are all found', () => {
  assert.equal(classify(user('aa bb aa bb aa push'), assistant, tiny(['bb'], ['aa bb aa'])), undefined, 'both bb lie inside an exception');
});

test('round 3: overlapping matches of one signal are all tried', () => {
  assert.equal(classify(user('xx aa aa aa push'), assistant, tiny(['aa aa'], ['xx aa'])), 'k', 'the second aa aa lies outside the exception');
});

test('round 3: sessions outrank corrections, and the ID breaks a full tie between repeated kinds', () => {
  const s = (id, ...texts) => ({ id, messages: texts.flatMap(text => [assistant, user(text)]) });
  const more = findCorrections([
    s('a'.repeat(64), 'No, the tests.', 'No, more tests.', 'No, an eval.', 'No, evals.', 'No, a test.'),
    s('b'.repeat(64), 'No, too wordy.'),
    s('c'.repeat(64), 'No, too wordy.'),
  ], catalogue);
  assert.deepEqual(more.kinds.map(kind => [kind.id, kind.sessions, kind.corrections]), [['plain-language', 2, 2], ['tests-and-evals', 1, 5]]);
  const tie = findCorrections([
    s('a'.repeat(64), 'No, the tests.', 'No, too wordy.'),
    s('b'.repeat(64), 'No, the tests.', 'No, too wordy.'),
  ], catalogue);
  assert.deepEqual(tie.kinds.map(kind => kind.id), ['plain-language', 'tests-and-evals'], 'found tests first, listed by ID');
  const headings = correctionsReport(tie).split('\n').filter(line => /^[a-z-]+: /u.test(line)).map(line => line.split(':')[0]);
  assert.deepEqual(headings, ['corrections', 'plain-language', 'tests-and-evals'], 'the text report lists both, in that order');
});

test('round 4: anywhere signals need a word break before them too, and phrases match literally', () => {
  assert.equal(classify(user('Notagain, push it.'), assistant, catalogue), undefined, '"again" after a letter');
  assert.equal(classify(user('Not again, push it.'), assistant, catalogue), 'git-workflow', 'the same words with a break');
  // Round 7: the whole word class guards the boundary, not only ASCII letters.
  for (const before of [cp(0xe9), '_', cp(0x662)]) {
    assert.equal(classify(user(`${before}again, push it.`), assistant, catalogue), undefined, `"again" after U+${before.codePointAt(0).toString(16)}`);
  }
  const dotted = checkCatalogue({ signals: { start: ['no'], anywhere: [] }, kinds: [{ id: 'k', label: 'K', home: 'rule', terms: ['json.stringify'] }] });
  assert.equal(classify(user('No, jsonXstringify.'), assistant, dotted), null, 'the dot in a term is not a wildcard');
  assert.equal(classify(user('No, json.stringify.'), assistant, dotted), 'k');
});

test('rounds 4 and 5: sessions come from a generator, and each is classified before the next is asked for', () => {
  const events = [];
  const watched = (id, text) => ({ role: 'user', line: 1, key: `k-${id}`, get text() { events.push(`read ${id}`); return text; } });
  function* sessions() {
    for (const id of ['a', 'b']) {
      events.push(`yield ${id}`);
      yield { id: id.repeat(64), messages: [assistant, watched(id, 'No, too wordy.')] };
    }
  }
  const result = findCorrections(sessions(), catalogue);
  assert.deepEqual([result.sessions, result.corrections, result.kinds[0].sessions], [2, 2, 2]);
  assert.ok(events.indexOf('read a') > 0 && events.indexOf('read a') < events.indexOf('yield b'), events.join(', '));
});

test('round 5: a session holding only received excerpts is skipped', async t => {
  const { dir, path } = ledgerWith([1, 2, 3].map(index => ({ turns: [['user', `Go ${index}.`], ['assistant', 'Pushed.'], ['user', "Don't push."]] })));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = new DatabaseSync(path);
  const ids = database.prepare('SELECT id FROM sessions ORDER BY id').all().map(row => row.id);
  assert.equal(ids.length, 3);
  // As R1's receive marks a parcel's session: its stored neighbours need not have been neighbours.
  const mark = database.prepare("INSERT INTO session_excerpts (session_id, received_at) VALUES (?, '2026-12-05T00:00:00.000Z')");
  for (const id of ids.slice(0, 2)) mark.run(id);
  database.close();
  const result = JSON.parse((await run(path, ['--json'])).stdout);
  assert.deepEqual([result.sessions, result.corrections, result.kinds[0].repeated], [1, 1, false]);
});

test('round 5: catalogue labels are escaped too, by the report line builder', () => {
  const marked = checkCatalogue({ signals: { start: ['no'], anywhere: [] }, kinds: [{ id: 'k', label: 'K' + cp(0x202e) + cp(0x1b) + '[2J', home: 'rule', terms: ['push'] }] });
  const s = id => ({ id: id.repeat(64), messages: [assistant, user('No, push.')] });
  const report = correctionsReport(findCorrections([s('a'), s('b')], marked));
  const points = new Set([...report].map(character => character.codePointAt(0)));
  assert.ok(!points.has(0x202e) && !points.has(0x1b), report);
  assert.match(report, /^k: K\\u202e\\u001b\[2J\./mu);
});

test('round 5: a wrapper counts after leading space, and the command opens the ledger read-only', async () => {
  assert.equal(classify(user("  <command-name>/model</command-name> don't commit"), assistant, catalogue), undefined);
  // The shared opener (P3c) opens with readOnly: true; its own tests show a write is refused.
  const source = readFileSync(new URL('../../src/cli/commands/corrections.mjs', import.meta.url), 'utf8');
  assert.match(source, /openCurrentStore\(ledgerDatabasePath\(\)/u);
  assert.doesNotMatch(source, /openStore|DatabaseSync|readOnly: false/u);
});

test('round 6: the project and the parcel mark are judged on the detail read, not the list', () => {
  const messages = [assistant, user("Don't push.")];
  // A session listed under alpha, then deleted and imported again into beta before its detail is read.
  const moved = { list: () => [{ id: 'm' }], get: () => ({ id: 'm', project: 'beta', messages }) };
  assert.deepEqual([...storedSessions(moved, 'alpha')], []);
  assert.equal([...storedSessions(moved, undefined)].length, 1, 'without --project every project counts');
  const received = { list: () => [{ id: 'r', project: 'alpha' }], get: () => ({ id: 'r', project: 'alpha', excerpts: true, messages }) };
  assert.deepEqual([...storedSessions(received, 'alpha')], [], 'a parcel that arrived between the reads');
  const broken = { list: () => [{ id: 'b' }], get: () => ({ id: 'b', messages: [{ role: 'user', text: null }] }) };
  assert.throws(() => [...storedSessions(broken, undefined)], /broken row/);
});

test('round 6: every suggested home and the singular footer read as specified', () => {
  const one = home => checkCatalogue({ signals: { start: ['no'], anywhere: [] }, kinds: [{ id: home, label: home, home, terms: ['push'] }, { id: 'other', label: 'O', home: 'rule', terms: ['tests'] }] });
  const s = (id, text) => ({ id: id.repeat(64), messages: [assistant, user(text)] });
  const expected = { check: 'a scripts/check.mjs rule', agents: 'AGENTS.md', skill: 'a skill', rule: 'an always-on rule' };
  for (const [home, words] of Object.entries(expected)) {
    const report = correctionsReport(findCorrections([s('a', 'No, push.'), s('b', 'No, push.'), s('c', 'No, tests.')], one(home)));
    assert.ok(report.includes(`Suggested home: ${words}.`), report);
    assert.ok(report.endsWith('\n1 more kind seen in one session only'), report);
    // Round 8: only the repeated kind gets a heading; the one-session kind is only counted.
    const headings = report.split('\n').filter(line => /^[a-z-]+: /u.test(line)).map(line => line.split(':')[0]);
    assert.deepEqual(headings, ['corrections', home]);
  }
});

test('round 8: a session the list already excludes is never decoded', () => {
  const failing = id => { throw new Error(`decoded ${id}`); };
  const listed = [{ id: 'p', excerpts: true, project: 'alpha' }, { id: 'o', project: 'beta' }];
  assert.deepEqual([...storedSessions({ list: () => listed, get: failing }, 'alpha')], [], 'a parcel and another project are skipped on the list');
  assert.throws(() => [...storedSessions({ list: () => listed.slice(1), get: failing }, undefined)], /decoded o/, 'without --project the other project is read');
});

test('round 7: a session is read in one snapshot that is always released', async t => {
  const { dir, path } = ledgerWith([{ turns: [['user', 'Go.'], ['assistant', 'Pushed.'], ['user', "Don't push."]] }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = openStore(path, { readOnly: true });
  const writer = new DatabaseSync(path);
  try {
    const [{ id }] = store.list('');
    assert.equal(store.get(id).messages.length, 3, 'a read-only connection can open the savepoint');
    assert.equal(store.get('f'.repeat(64)), undefined);
    // A savepoint left open would hold a read lock, and this write would fail at once.
    writer.exec('PRAGMA busy_timeout = 0');
    writer.exec("UPDATE sessions SET title = 'changed'");
    assert.equal(store.get(id).title, 'changed');
  } finally {
    writer.close();
    store.close();
  }
  // One thread cannot run a write between the two reads, so the source shows both share the savepoint.
  const source = readFileSync(new URL('../../src/store.mjs', import.meta.url), 'utf8');
  assert.match(source, /SAVEPOINT read_detail'\);\s*try \{\s*const row = getSummary\.get\(id\);\s*if \(row\) return \{ \.\.\.row, messages: readMessages\(id\) \};\s*\} finally \{\s*database\.exec\('RELEASE read_detail'\)/u);
});
