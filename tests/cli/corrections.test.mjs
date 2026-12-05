// Card F1: ledger corrections. Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { checkCatalogue, classify, correctionsReport, findCorrections, loadCatalogue } from '../../src/corrections.mjs';
import { openStore } from '../../src/store.mjs';

const execute = promisify(execFile);
const cp = (...points) => String.fromCodePoint(...points);
const catalogue = await loadCatalogue();

const claudeLines = turns => turns.map(([role, text]) => JSON.stringify({ type: role, message: { role, content: text } })).join('\n');

function ledgerWith(sessions) {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-f1-'));
  const path = join(dir, 'ledger.sqlite');
  const store = openStore(path);
  sessions.forEach(({ turns, project }, index) => store.importTranscript({ provider: 'claude', source: `s${index}.jsonl`, transcript: claudeLines(turns), project }));
  store.close();
  return { dir, path };
}

const run = (path, args = []) => execute(process.execPath, ['src/cli.mjs', 'corrections', ...args], { env: { ...process.env, CONTEXT_LEDGER_DB: path } });

const user = text => ({ role: 'user', text, line: 1, key: 'k' });
const assistant = { role: 'assistant', text: 'Done.', line: 0, key: 'a' };

test('a correction needs a signal and must follow the agent', () => {
  assert.equal(classify(user("No, don't commit on main."), assistant, catalogue), 'git-workflow');
  assert.equal(classify(user('Actually the tests are missing.'), assistant, catalogue), 'tests-and-evals');
  assert.equal(classify(user('You forgot something here.'), assistant, catalogue), null, 'signal without a kind is not sorted');
  assert.equal(classify(user('Please add a commit.'), assistant, catalogue), undefined, 'no signal');
  assert.equal(classify(user("Don't commit."), undefined, catalogue), undefined, 'first message');
  assert.equal(classify(user("Don't commit."), user('hi'), catalogue), undefined, 'after another user message');
  assert.equal(classify(user("<command-name>/model</command-name> don't commit"), assistant, catalogue), undefined, 'harness wrapper');
  assert.equal(classify(user("Don't commit. " + 'x'.repeat(800)), assistant, catalogue), undefined, 'long message is a new brief');
});

test('signals are whole words, start-only ones count only at the start, and curly apostrophes work', () => {
  assert.equal(classify(user('Knowledge of the branch.'), assistant, catalogue), undefined, '"no" inside a word');
  assert.equal(classify(user('There is no branch.'), assistant, catalogue), undefined, '"no" counts only at the start');
  assert.equal(classify(user('Don' + cp(0x2019) + 't push yet.'), assistant, catalogue), 'git-workflow');
  assert.equal(classify(user('x'.repeat(301) + " don't push"), assistant, catalogue), undefined, 'signal past 300 characters');
});

test('pauses, thanks and first-person phrases are not corrections', () => {
  assert.equal(classify(user('Stop the work for now.'), assistant, catalogue), undefined, '"stop" alone is a pause');
  assert.equal(classify(user('Wait until the run ends.'), assistant, catalogue), undefined, '"wait" alone is a pause');
  assert.equal(classify(user('No thanks.'), assistant, catalogue), undefined);
  assert.equal(classify(user("I don't understand the branch step."), assistant, catalogue), undefined);
  assert.equal(classify(user("I don't mind, but don't push."), assistant, catalogue), 'git-workflow', 'a real signal beside an exception still counts');
  assert.equal(classify(user('Stop adding commits to main.'), assistant, catalogue), 'git-workflow');
});

test('the first kind in catalogue order wins', () => {
  assert.equal(classify(user("Don't commit the token."), assistant, catalogue), 'secrets-and-data');
});

test('a kind repeats only across two separate sessions, and repeats sort by sessions then corrections', () => {
  const s = (id, ...texts) => ({ id, messages: texts.flatMap((text, index) => [{ ...assistant, line: index * 2 }, { role: 'user', text, line: index * 2 + 1, key: `${id}-${index}` }]) });
  const result = findCorrections([
    s('b'.repeat(64), "Don't push yet.", 'No, the tests first.', 'You forgot the tests.'),
    s('a'.repeat(64), "Don't push yet.", 'Wait, you missed something.'),
    s('c'.repeat(64), 'Never use jargon.', 'Make it plain, not wordy, again.'),
  ], catalogue);
  assert.equal(result.sessions, 3);
  assert.equal(result.corrections, 7);
  assert.equal(result.unsorted, 1);
  assert.deepEqual(result.kinds.map(kind => [kind.id, kind.repeated, kind.sessions, kind.corrections]), [
    ['git-workflow', true, 2, 2],
    ['plain-language', false, 1, 2],
    ['tests-and-evals', false, 1, 2],
  ]);
  assert.deepEqual(result.kinds[0].citations[0], { sessionId: 'b'.repeat(64), key: 'b'.repeat(64) + '-0', line: 1, excerpt: "Don't push yet." });
  const report = correctionsReport(result);
  assert.match(report, /^corrections: 7 in 3 sessions \(1 not sorted\)/);
  assert.match(report, /git-workflow: Branches, commits and pushes\. 2 corrections in 2 sessions\. Suggested home: AGENTS\.md\./);
  assert.match(report, /  bbbbbbbbbbbb  line 1  Don't push yet\./);
  assert.match(report, /2 more kinds seen in one session only$/);
});

test('the report names the empty cases', () => {
  assert.equal(correctionsReport({ sessions: 0, corrections: 0, unsorted: 0, kinds: [] }), 'corrections: no imported sessions');
  assert.equal(correctionsReport({ sessions: 2, corrections: 0, unsorted: 0, kinds: [] }), 'corrections: none found in 2 sessions');
});

test('the report shows five citations and says how many more there are', () => {
  const sessions = Array.from({ length: 7 }, (_, index) => ({ id: String(index).repeat(64), messages: [assistant, user("Don't push.")] }));
  const report = correctionsReport(findCorrections(sessions, catalogue));
  assert.equal(report.split('\n').filter(line => / line 1 /.test(line)).length, 5);
  assert.match(report, /and 2 more \(use --json\)/);
});

test('the catalogue is checked on load and the committed one passes', () => {
  const good = JSON.parse(readFileSync('rules/correction-kinds.json', 'utf8'));
  assert.ok(checkCatalogue(good).kinds.length > 0);
  const broken = [
    [{ ...good, signals: { start: [], anywhere: [] } }, /at least one start or anywhere phrase/],
    [{ ...good, signals: { start: [''], anywhere: ['x'] } }, /signals\.start/],
    [{ ...good, signals: { start: ['x'] } }, /signals\.anywhere/],
    [{ ...good, kinds: [] }, /kinds must be/],
    [{ ...good, kinds: [{ ...good.kinds[0], id: 'Not A Slug' }] }, /id must be a slug/],
    [{ ...good, kinds: [good.kinds[0], good.kinds[0]] }, /appears twice/],
    [{ ...good, kinds: [{ ...good.kinds[0], label: ' ' }] }, /needs a label/],
    [{ ...good, kinds: [{ ...good.kinds[0], home: 'hook' }] }, /home must be/],
    [{ ...good, kinds: [{ ...good.kinds[0], terms: ['ok', ''] }] }, /terms must be/],
    [{ ...good, signals: { ...good.signals, exceptions: [3] } }, /signals\.exceptions/],
    [[], /JSON object/],
  ];
  for (const [value, message] of broken) assert.throws(() => checkCatalogue(value), message);
});

test('the command reports repeats from the ledger, filters by project and writes nothing', async t => {
  const { dir, path } = ledgerWith([
    { turns: [['user', 'Start.'], ['assistant', 'Pushed to main.'], ['user', "No, don't push to main."]] },
    { turns: [['user', 'Go.'], ['assistant', 'Committed.'], ['user', 'You should have used a worktree branch.']] },
    { turns: [['user', 'Go.'], ['assistant', 'Merged.'], ['user', "Don't merge yet."]], project: 'other' },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = { bytes: readFileSync(path), mtime: statSync(path).mtimeMs };
  const { stdout } = await run(path);
  assert.match(stdout, /^corrections: 3 in 3 sessions \(0 not sorted\)/);
  assert.match(stdout, /git-workflow: .* 3 corrections in 3 sessions\. Suggested home: AGENTS\.md\./);
  const scoped = JSON.parse((await run(path, ['--project', 'other', '--json'])).stdout);
  assert.equal(scoped.sessions, 1);
  assert.equal(scoped.kinds[0].repeated, false);
  assert.equal(JSON.parse((await run(path, ['--project', 'none-here', '--json'])).stdout).sessions, 0);
  assert.deepEqual(readFileSync(path), before.bytes);
  assert.equal(statSync(path).mtimeMs, before.mtime);
});

test('the command refuses a bad project, unknown options, and a missing database without creating it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-f1-none-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const missing = join(dir, 'none.sqlite');
  await assert.rejects(run(missing), error => /No ledger database\. Import a session first, or set CONTEXT_LEDGER_DB\./.test(error.stderr));
  assert.equal(existsSync(missing), false);
  await assert.rejects(run(missing, ['--project', 'Bad Slug']), error => /Project must be a slug/.test(error.stderr));
  await assert.rejects(run(missing, ['--everything']), error => /Usage:/.test(error.stderr));
  await assert.rejects(run(missing, ['stray']), error => /Usage:/.test(error.stderr));
});

test('transcript text reaches the terminal only as escapes', async t => {
  const hostile = "Don't push" + cp(0x202e) + 'evil' + cp(0x1b) + '[31m\nred';
  const { dir, path } = ledgerWith([
    { turns: [['user', 'a'], ['assistant', 'b'], ['user', hostile]] },
    { turns: [['user', 'c'], ['assistant', 'd'], ['user', hostile + ' again']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const args of [[], ['--json']]) {
    const { stdout } = await run(path, args);
    const points = new Set([...stdout].map(character => character.codePointAt(0)));
    assert.ok(!points.has(0x202e) && !points.has(0x1b), `raw control reached the terminal (${args.join(' ') || 'text'})`);
    assert.ok(stdout.includes('\\u202e'));
  }
  const { stdout } = await run(path);
  assert.ok(stdout.includes('\\u000a'), 'line break inside an excerpt is escaped in the text report');
});

// Codex review, round 1: each test below fails on the code before its fix.
const face = cp(0x1f600);

test('round 1: the 300 window never cuts a word or an exception, and counts code points', () => {
  assert.equal(classify(user('x'.repeat(294) + ' againness'), assistant, catalogue), undefined, 'a word cut at the window is not a signal');
  assert.equal(classify(user('x'.repeat(293) + " don't understand the branch"), assistant, catalogue), undefined, 'an exception past the window still applies');
  assert.equal(classify(user(face.repeat(299) + "don't push"), assistant, catalogue), 'git-workflow', 'a signal starting at code point 299 counts');
  assert.equal(classify(user(face.repeat(300) + "don't push"), assistant, catalogue), undefined, 'a signal starting at code point 300 does not');
});

test('round 1: combining marks continue a word', () => {
  assert.equal(classify(user('again' + cp(0x301) + ' push it'), assistant, catalogue), undefined);
  assert.equal(classify(user("Don't pr" + cp(0x301) + 'ess it.'), assistant, catalogue), null, 'a term followed by a mark is not that term');
});

test('round 1: both limits count the message as stored, not trimmed', () => {
  assert.equal(classify(user(' '.repeat(301) + "don't push"), assistant, catalogue), undefined, 'leading space counts toward the window');
  assert.equal(classify(user("don't push" + ' '.repeat(801)), assistant, catalogue), undefined, 'trailing space counts toward 800');
  const exact = "don't push ";
  assert.equal(classify(user(exact + face.repeat(800 - exact.length)), assistant, catalogue), 'git-workflow', '800 code points is allowed');
  assert.equal(classify(user(exact + face.repeat(801 - exact.length)), assistant, catalogue), undefined, '801 is not');
});

test('round 1: start signals need a word end, and an agent message before does not count', () => {
  assert.equal(classify(user('Nobody pushed the branch.'), assistant, catalogue), undefined);
  assert.equal(classify(user('Nope, push later.'), assistant, catalogue), 'git-workflow');
  assert.equal(classify(user("Don't push."), { role: 'agent', text: 'hi', line: 0 }, catalogue), undefined);
});

test('round 1: excerpts stop at 100 code points, ties break on corrections, newest sessions are shown first', () => {
  const one = findCorrections([{ id: 'f'.repeat(64), messages: [assistant, user("Don't push " + face.repeat(200))] }], catalogue);
  assert.equal([...one.kinds[0].citations[0].excerpt].length, 100);
  const s = (id, ...texts) => ({ id, messages: texts.flatMap(text => [assistant, user(text)]) });
  const tie = findCorrections([s('a'.repeat(64), 'No, the tests.', 'No, more tests.', 'No, an eval.'), s('b'.repeat(64), 'No, too wordy.')], catalogue);
  assert.deepEqual(tie.kinds.map(kind => kind.id), ['tests-and-evals', 'plain-language'], 'more corrections first when sessions tie');
  const seven = Array.from({ length: 7 }, (_, index) => ({ id: String(index).repeat(64), messages: [assistant, user("Don't push.")] }));
  const shown = correctionsReport(findCorrections(seven, catalogue)).split('\n').filter(line => / line 1 /.test(line)).map(line => line.trim()[0]);
  assert.deepEqual(shown, ['0', '1', '2', '3', '4']);
});

test('round 1: a home must be a string, and broken JSON is named as such', async t => {
  const good = JSON.parse(readFileSync('rules/correction-kinds.json', 'utf8'));
  assert.throws(() => checkCatalogue({ ...good, kinds: [{ ...good.kinds[0], home: ['check'] }] }), /home must be/);
  const dir = mkdtempSync(join(tmpdir(), 'ledger-f1-cat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const broken = join(dir, 'kinds.json');
  writeFileSync(broken, '{ "signals": ');
  await assert.rejects(loadCatalogue(pathToFileURL(broken)), /is not valid JSON/);
  await assert.rejects(loadCatalogue(pathToFileURL(join(dir, 'missing.json'))), /Cannot read the correction catalogue/);
});

test('round 1: a stored session ID is escaped in the report', () => {
  const id = 'ab' + cp(0x1b) + '[31m' + cp(0x202e) + 'cd'.repeat(30);
  const report = correctionsReport(findCorrections([{ id, messages: [assistant, user("Don't push.")] }, { id: 'e'.repeat(64), messages: [assistant, user("Don't push.")] }], catalogue));
  const points = new Set([...report].map(character => character.codePointAt(0)));
  assert.ok(!points.has(0x1b) && !points.has(0x202e));
});

test('round 1: JSON lists every citation and keeps a line break as an escape', async t => {
  const turns = index => [['user', 'go'], ['assistant', 'ok'], ['user', `Don't push ${index}\nplease`]];
  const { dir, path } = ledgerWith(Array.from({ length: 7 }, (_, index) => ({ turns: turns(index) })));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { stdout } = await run(path, ['--json']);
  const result = JSON.parse(stdout);
  assert.equal(result.kinds[0].citations.length, 7);
  assert.ok(result.kinds[0].citations.every(citation => /^[a-f0-9]{64}$/.test(citation.sessionId) && citation.key && citation.excerpt.includes('\n')));
  assert.ok(stdout.includes('\\n') && !/push \d\n/.test(stdout), 'the line break is a JSON escape, not a raw newline');
});

test('round 1: a broken stored row gives a fixed message that quotes nothing', async t => {
  const { dir, path } = ledgerWith([{ turns: [['user', 'go'], ['assistant', 'ok'], ['user', "Don't push."]] }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = new DatabaseSync(path);
  database.exec(`UPDATE messages SET text_json = '"leakme-fragment' WHERE role = 'user'`);
  database.close();
  await assert.rejects(run(path), error => /Cannot read the ledger database\./.test(error.stderr) && !error.stderr.includes('leakme'));
});

// Codex review, round 2.
test('round 2: an exception never turns a later word into the first one', () => {
  assert.equal(classify(user('No thanks actually please push.'), assistant, catalogue), undefined);
  assert.equal(classify(user('No thanks, but never push to main.'), assistant, catalogue), 'git-workflow', 'a real anywhere signal after it still counts');
});

test('round 2: overlapping exceptions do not depend on their order', () => {
  const base = { signals: { start: [], anywhere: ['cc'], exceptions: ['aa bb', 'bb cc'] }, kinds: [{ id: 'k', label: 'K', home: 'rule', terms: ['zz'] }] };
  const reversed = { ...base, signals: { ...base.signals, exceptions: ['bb cc', 'aa bb'] } };
  for (const value of [base, reversed]) assert.equal(classify(user('aa bb cc'), assistant, checkCatalogue(value)), undefined);
});

test('round 2: empty signal lists are allowed when the other has a phrase, and an empty exceptions list loads', () => {
  const good = JSON.parse(readFileSync('rules/correction-kinds.json', 'utf8'));
  assert.ok(checkCatalogue({ ...good, signals: { start: [], anywhere: ["don't"], exceptions: [] } }));
  assert.ok(checkCatalogue({ ...good, signals: { start: ['no'], anywhere: [] } }));
});

test('round 2: the excerpt is cut before it is trimmed', () => {
  const result = findCorrections([{ id: 'f'.repeat(64), messages: [assistant, user(' '.repeat(100) + 'No, push.')] }], catalogue);
  assert.equal(result.kinds[0].id, 'git-workflow');
  assert.equal(result.kinds[0].citations[0].excerpt, '', 'the words lie past the first 100 stored code points');
});

test('round 2: digits are decimal digits, and a mark after a known term breaks it', () => {
  assert.equal(classify(user(cp(0xb2) + 'again push it'), assistant, catalogue), 'git-workflow', 'a superscript two does not continue a word');
  assert.equal(classify(user("Don't commit" + cp(0x301) + ' it.'), assistant, catalogue), null, 'commit plus a mark is not the term commit');
});

test('round 2: the CLI shows the newest import first, and says when nothing repeats', async t => {
  const turns = index => [['user', `go ${index}`], ['assistant', 'ok'], ['user', `Don't push, take ${index}.`]];
  const { dir, path } = ledgerWith(Array.from({ length: 7 }, (_, index) => ({ turns: turns(index) })));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { stdout } = await run(path);
  const takes = stdout.split('\n').filter(line => / line \d+ /.test(line)).map(line => line.match(/take (\d)/)[1]);
  assert.deepEqual(takes, ['6', '5', '4', '3', '2']);
  const single = ledgerWith([{ turns: turns(9) }]);
  t.after(() => rmSync(single.dir, { recursive: true, force: true }));
  const once = (await run(single.path)).stdout;
  assert.match(once, /^corrections: 1 in 1 session \(0 not sorted\)\nNo kind came back in a second session yet\./);
});

test('round 2: repeated kinds that tie on sessions sort by corrections', () => {
  const s = (id, ...texts) => ({ id, messages: texts.flatMap(text => [assistant, user(text)]) });
  const result = findCorrections([
    s('a'.repeat(64), 'No, too wordy.', 'No, the tests.', 'No, more tests.'),
    s('b'.repeat(64), 'No, too wordy.', 'No, an eval.'),
  ], catalogue);
  assert.deepEqual(result.kinds.map(kind => [kind.id, kind.repeated, kind.sessions, kind.corrections]), [
    ['tests-and-evals', true, 2, 3],
    ['plain-language', true, 2, 2],
  ]);
});

test('round 2: a stored message of the wrong JSON type is a broken row', async t => {
  for (const value of ['null', '{}']) {
    const { dir, path } = ledgerWith([{ turns: [['user', 'go'], ['assistant', 'ok'], ['user', "Don't push."]] }]);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const database = new DatabaseSync(path);
    database.exec(`UPDATE messages SET text_json = '${value}' WHERE role = 'user'`);
    database.close();
    await assert.rejects(run(path), error => /Cannot read the ledger database\./.test(error.stderr), value);
  }
});

// Codex review, round 3.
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
  const dotted = checkCatalogue({ signals: { start: ['no'], anywhere: [] }, kinds: [{ id: 'k', label: 'K', home: 'rule', terms: ['json.stringify'] }] });
  assert.equal(classify(user('No, jsonXstringify.'), assistant, dotted), null, 'the dot in a term is not a wildcard');
  assert.equal(classify(user('No, json.stringify.'), assistant, dotted), 'k');
});

test('rounds 4 and 5: sessions come from a generator, and each is classified before the next is asked for', () => {
  const events = [];
  const watched = (id, text) => ({ role: 'user', line: 1, key: 'k', get text() { events.push(`read ${id}`); return text; } });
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
