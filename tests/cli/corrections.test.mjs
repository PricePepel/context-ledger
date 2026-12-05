// Card F1: ledger corrections. Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    [{ ...good, signals: { start: [], anywhere: ['x'] } }, /signals\.start/],
    [{ ...good, signals: { start: ['x'] } }, /signals\.anywhere/],
    [{ ...good, kinds: [] }, /kinds must be/],
    [{ ...good, kinds: [{ ...good.kinds[0], id: 'Not A Slug' }] }, /id must be a slug/],
    [{ ...good, kinds: [good.kinds[0], good.kinds[0]] }, /appears twice/],
    [{ ...good, kinds: [{ ...good.kinds[0], label: ' ' }] }, /needs a label/],
    [{ ...good, kinds: [{ ...good.kinds[0], home: 'hook' }] }, /home must be/],
    [{ ...good, kinds: [{ ...good.kinds[0], terms: ['ok', ''] }] }, /terms must be/],
    [{ ...good, signals: { ...good.signals, exceptions: [] } }, /signals.exceptions/],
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
