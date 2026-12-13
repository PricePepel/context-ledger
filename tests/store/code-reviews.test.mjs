// Card CR1: code-review threads in the store. Synthetic findings only.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { mountCodeReviews, overlap, titleWords } from '../../src/code-reviews.mjs';
import { schemaVersion } from '../../src/migrate.mjs';
import { InputError, openStore } from '../../src/store.mjs';

const head = 'a1b2c3d';
const finding = (title, extra = {}) => ({ severity: 'medium', title, detail: `${title}: a failing case and a fix.`, ...extra });
const round = (findings, extra = {}) => ({ project: 'demo', card: 'T1', reviewer: 'codex', headCommit: head, findings, ...extra });
const fresh = t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  return store;
};
// A synthetic GitHub token, built so the file holds no literal one.
const fakeToken = ['gh', 'p_', 'Ab3D'.repeat(9)].join('');

test('CR1: rounds number from 1 per card and project, and a brief starts empty', t => {
  const store = fresh(t);
  const empty = store.codeReviewBrief('demo', 'T1');
  assert.deepEqual(empty.stopRule, { rounds: 0, lastRound: null, lastRoundHighOrMedium: 0, openHighOrMedium: 0, met: false });
  assert.deepEqual([empty.rounds, empty.findings], [[], []]);
  assert.deepEqual(store.recordCodeReview(round([finding('Cursor skips a row'), finding('Limit is not checked', { severity: 'high' })])),
    { round: 1, findings: ['r1.1', 'r1.2'], stopRule: { rounds: 1, lastRound: 1, lastRoundHighOrMedium: 2, openHighOrMedium: 2, met: false } });
  assert.equal(store.recordCodeReview(round([])).round, 2);
  assert.equal(store.recordCodeReview(round([], { card: 'T2' })).round, 1, 'another card');
  assert.equal(store.recordCodeReview(round([], { project: 'other' })).round, 1, 'the same card in another project');
  const brief = store.codeReviewBrief('demo', 'T1');
  assert.deepEqual(brief.rounds.map(entry => [entry.round, entry.reviewer, entry.headCommit, entry.findings]),
    [[1, 'codex', head, { high: 1, medium: 1, low: 0 }], [2, 'codex', head, { high: 0, medium: 0, low: 0 }]]);
  assert.match(brief.rounds[0].recordedAt, /^\d{4}-\d\d-\d\dT/u);
  // The last round was clean, but two findings are still open, so the stop rule is not met.
  assert.deepEqual(brief.stopRule, { rounds: 2, lastRound: 2, lastRoundHighOrMedium: 0, openHighOrMedium: 2, met: false });
});

test('CR1: open findings come first, most severe first; status is the latest event, with its history', t => {
  const store = fresh(t);
  store.recordCodeReview(round([finding('Low one', { severity: 'low' }), finding('Medium one'), finding('High one', { severity: 'high', file: 'src/a.mjs', line: 12 })]));
  const fixed = store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.3', status: 'fixed', commit: 'b2c3d4e', note: 'Checked the limit.', by: 'claude' });
  // A bounded receipt (Codex CR1 r1.1): the finding's head, the stored event and the count, not the history.
  assert.deepEqual(fixed.finding, { id: 'r1.3', severity: 'high', status: 'fixed', title: 'High one' });
  assert.deepEqual([fixed.event.status, fixed.event.commit, fixed.event.note, fixed.event.by, fixed.events], ['fixed', 'b2c3d4e', 'Checked the limit.', 'claude', 1]);
  const before = store.codeReviewBrief('demo', 'T1').version;
  const again = store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.3', status: 'open', note: 'The fix missed the second caller.', by: 'codex' });
  assert.deepEqual([again.events, again.finding.history], [2, undefined]);
  assert.notEqual(store.codeReviewBrief('demo', 'T1').version, before, 'every status event changes the version (r1.9)');
  // r3.5: a change on another card of the project changes it too (its hints come from there); another project's does not.
  const mid = store.codeReviewBrief('demo', 'T1').version;
  store.recordCodeReview(round([], { project: 'other' }));
  assert.equal(store.codeReviewBrief('demo', 'T1').version, mid);
  store.recordCodeReview(round([finding('Elsewhere')], { card: 'T2' }));
  assert.notEqual(store.codeReviewBrief('demo', 'T1').version, mid);
  const later = store.codeReviewBrief('demo', 'T1').version;
  store.resolveCodeReview({ project: 'demo', card: 'T2', finding: 'r1.1', status: 'fixed', by: 'claude' });
  assert.notEqual(store.codeReviewBrief('demo', 'T1').version, later);
  store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.2', status: 'disputed', note: 'The input is checked by the caller.', by: 'claude' });
  const brief = store.codeReviewBrief('demo', 'T1');
  assert.deepEqual(brief.findings.map(entry => [entry.id, entry.status]), [['r1.3', 'open'], ['r1.1', 'open'], ['r1.2', 'disputed']]);
  assert.deepEqual(brief.findings[0].history.map(event => event.status), ['fixed', 'open']);
  assert.equal(brief.findings[0].history[1].commit, undefined, 'an absent commit is left out');
  assert.deepEqual([brief.findings[0].file, brief.findings[0].line], ['src/a.mjs', 12]);
  assert.equal(brief.stopRule.openHighOrMedium, 1);
  store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.3', status: 'fixed', commit: 'c3d4e5f', by: 'claude' });
  store.recordCodeReview(round([finding('Style nit', { severity: 'low' })]));
  assert.deepEqual(store.codeReviewBrief('demo', 'T1').stopRule, { rounds: 2, lastRound: 2, lastRoundHighOrMedium: 0, openHighOrMedium: 0, met: true });
});

test('CR1: repeats must name an earlier finding of the card, and a refused round stores nothing', t => {
  const store = fresh(t);
  store.recordCodeReview(round([finding('Cursor skips a row')]));
  assert.deepEqual(store.recordCodeReview(round([finding('Cursor still skips a row', { repeats: 'r1.1' })])).findings, ['r2.1']);
  assert.equal(store.codeReviewBrief('demo', 'T1').findings.find(entry => entry.id === 'r2.1').repeats, 'r1.1');
  for (const repeats of ['r9.1', 'r1.9']) {
    assert.throws(() => store.recordCodeReview(round([finding('Fine'), finding('Again', { repeats })])),
      new InputError('repeats must name an earlier finding of this card, such as r1.2.'));
  }
  assert.throws(() => store.recordCodeReview(round([finding('Elsewhere', { repeats: 'r1.1' })], { card: 'T2' })), InputError);
  assert.equal(store.codeReviewBrief('demo', 'T1').rounds.length, 2, 'the refused rounds left no row');
  assert.equal(store.codeReviewBrief('demo', 'T2').rounds.length, 0);
  assert.throws(() => store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r3.1', status: 'fixed', by: 'claude' }),
    new InputError('finding must name a finding of this card, such as r1.2.'));
});

test('CR1: bad input is refused with fixed sentences that echo no value', t => {
  const store = fresh(t);
  const marker = 'ECHO-ME';
  const refusals = [
    [round([]), null],
    [{ ...round([]), extra: marker }, /does not take/u],
    [round([], { card: `h9-${marker}` }), /card must be a card ID/u],
    [round([], { card: 'NODIGIT' }), /card must be a card ID/u],
    [round([], { project: `Demo ${marker}` }), /project must be a slug/u],
    [round([], { headCommit: marker }), /headCommit must be a commit hash/u],
    [round([], { baseCommit: 'ABCDEF1' }), /baseCommit must be a commit hash/u],
    [round([], { reviewer: '' }), /reviewer must be 1 to 64/u],
    [round([finding(`Two\nlines ${marker}`)]), /title must be 1 to 200/u],
    [round([finding(`Bidi \u{202E}${marker}`)]), /title must be 1 to 200/u],
    [round([finding('x'.repeat(201))]), /title must be 1 to 200/u],
    [round([finding('\u{1F600}'.repeat(101))]), /title is too dense/u],
    [round([finding('ok', { detail: '\u{1F600}'.repeat(2001) })]), /detail is too dense/u],
    [round([finding('ok', { detail: `bell \u0007 ${marker}` })]), /detail must be 1 to 4000/u],
    [round([finding('ok', { detail: 'y'.repeat(4001) })]), /detail must be 1 to 4000/u],
    [round([finding('ok', { severity: 'critical' })]), /severity must be high, medium or low/u],
    [round([finding('ok', { line: 0 })]), /line must be a line number/u],
    [round([finding('ok', { why: marker })]), /does not take/u],
    [round([finding('ok', { repeats: `r1.1 ${marker}` })]), /repeats must name/u],
    [round(Array.from({ length: 51 }, (_, index) => finding(`F${index}`))), /at most 50 findings/u],
    [round('none'), /at most 50 findings/u],
    [[], /must be a JSON object/u],
  ];
  for (const [input, message] of refusals) {
    if (message === null) continue;
    assert.throws(() => store.recordCodeReview(input), error => error instanceof InputError && message.test(error.message)
      && !error.message.includes(marker), JSON.stringify(input).slice(0, 80));
  }
  const resolution = { project: 'demo', card: 'T1', finding: 'r1.1', status: 'fixed', by: 'claude' };
  for (const [change, message] of [[{ status: 'closed' }, /status must be open/u], [{ finding: 'R1.1' }, /finding must name/u],
    [{ commit: 'xyz' }, /commit must be a commit hash/u], [{ note: '' }, /note must be 1 to 2000/u], [{ by: undefined }, /by must be 1 to 64/u]]) {
    assert.throws(() => store.resolveCodeReview({ ...resolution, ...change }), message);
  }
  assert.throws(() => store.codeReviewBrief('demo', 'h9'), /card must be a card ID/u);
  assert.throws(() => store.codeReviewBrief('Demo', 'H9'), /project must be a slug/u);
});

test('CR1: a secret in a finding is stored as a marker; a CRLF is folded; ZWJ and tabs are kept', t => {
  const store = fresh(t);
  store.recordCodeReview(round([finding(`Token ${fakeToken} in the fixture`, { detail: `line one\r\n\tline two ${fakeToken} 👩\u{200D}💻` })],
    { summary: `Found ${fakeToken}.` }));
  const brief = store.codeReviewBrief('demo', 'T1');
  const text = JSON.stringify(brief);
  assert.ok(!text.includes(fakeToken));
  assert.match(brief.findings[0].title, /\[REDACTED [a-z-]+\]/u);
  assert.match(brief.rounds[0].summary, /\[REDACTED [a-z-]+\]/u);
  assert.ok(brief.findings[0].detail.startsWith('line one\n\tline two '));
  assert.ok(brief.findings[0].detail.includes('👩\u{200D}💻'));
});

test('CR1: a secret found in one field is also removed where it is copied into another (Codex CR1 r1.5)', t => {
  const store = fresh(t);
  // A synthetic password: found by its "password:" lead in the detail, bare in the title, file and summary.
  const value = ['Qz7', 'vX2', 'mK9', 'pL4'].join('');
  store.recordCodeReview(round([finding(`Hard-coded ${value} in the fixture`, { detail: `password: ${value}`, file: `conf/${value}.env` })],
    { summary: `The value ${value} leaks.` }));
  const brief = store.codeReviewBrief('demo', 'T1');
  assert.ok(!JSON.stringify(brief).includes(value), 'no field keeps the copied value');
  assert.match(brief.findings[0].title, /^Hard-coded \[REDACTED [a-z-]+\] in the fixture$/u);
  store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.1', status: 'fixed', note: `secret = ${value}`, by: `bot ${value}` });
  assert.ok(!JSON.stringify(store.codeReviewBrief('demo', 'T1')).includes(value), 'the note and its author too');
});

test('CR1 round 5 fix: a short secret found in one field is masked where it stands in another (r5.1)', t => {
  const store = fresh(t);
  // A synthetic 4-character password, below the shared redactor's six-character copy search.
  const value = ['xA', '7b'].join('');
  store.recordCodeReview(round([finding(`Hard-coded ${value} in fixture`, { detail: `The fixture sets password: ${value} in setup.` })],
    { summary: `See ${value}; a longer word such as ${value}cd stays.` }));
  const brief = store.codeReviewBrief('demo', 'T1');
  // "xA7b in" is itself a copy the shared redactor finds; the bare short value is the new case.
  assert.match(brief.findings[0].title, /^Hard-coded \[REDACTED assigned-secret\] (?:in )?fixture$/u);
  assert.equal(brief.findings[0].detail.includes(value), false);
  assert.equal(brief.rounds[0].summary, `See [REDACTED assigned-secret]; a longer word such as ${value}cd stays.`);
  // A resolution's note and author are one write too.
  store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.1', status: 'fixed', note: `pwd=${value}`, by: `bot-${value}` });
  assert.equal(JSON.stringify(store.codeReviewBrief('demo', 'T1').findings[0].history).includes(`-${value}`), false);
});

test('CR1: open findings carry similar findings from other cards of the project', t => {
  const store = fresh(t);
  store.recordCodeReview(round([finding('Pagination cursor skips the last row'), finding('Unrelated style issue', { severity: 'low' })], { card: 'H9' }));
  store.resolveCodeReview({ project: 'demo', card: 'H9', finding: 'r1.1', status: 'fixed', commit: 'abcdef1', by: 'claude' });
  store.recordCodeReview(round([finding('Pagination cursor skips a row')], { card: 'A4', project: 'other' }));
  store.recordCodeReview(round([finding('The pagination cursor skips the final row on the last page'), finding('Token file mode is too open')]));
  const [first, second] = store.codeReviewBrief('demo', 'T1').findings;
  assert.deepEqual(first.similar, [{ card: 'H9', id: 'r1.1', status: 'fixed', title: 'Pagination cursor skips the last row' }]);
  assert.equal(second.similar, undefined);
  store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.1', status: 'fixed', commit: 'abcdef2', by: 'claude' });
  assert.equal(store.codeReviewBrief('demo', 'T1').findings.find(entry => entry.id === 'r1.1').similar, undefined, 'only open findings carry hints');
  assert.deepEqual([...titleWords('The cursor, the CURSOR and a row')], ['cursor', 'row']);
  assert.deepEqual([...titleWords('A value found by password=[REDACTED assigned-secret] here')], ['value', 'found', 'password', 'here'], 'marker words do not count');
  assert.deepEqual(overlap(new Set(['a1', 'b1']), new Set()), { shared: 0, score: 0 });
});

test('CR1: upgrading a version 9 ledger adds the tables and keeps what it holds; the tables refuse edits', async t => {
  assert.ok(schemaVersion >= 10, 'the code-review step is version 10');
  const directory = await mkdtemp(join(tmpdir(), 'ledger-cr1-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'ledger.sqlite');
  let store = openStore(path);
  store.importTranscript({ provider: 'claude', source: 'a.jsonl', transcript: JSON.stringify({ type: 'user', uuid: '00000001-aaaa-4bbb-8ccc-000000000001', message: { role: 'user', content: 'Ship it.' } }) });
  store.close();
  const raw = new DatabaseSync(path);
  for (const name of ['code_review_events', 'code_review_findings', 'code_review_rounds']) raw.exec(`DROP TABLE ${name}`);
  raw.exec('PRAGMA user_version = 9;');
  raw.close();
  store = openStore(path);
  try {
    assert.equal(store.list('', '').length, 1, 'the session is kept');
    store.recordCodeReview(round([finding('One')]));
    store.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.1', status: 'fixed', by: 'claude' });
  } finally {
    store.close();
  }
  const check = new DatabaseSync(path);
  try {
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, schemaVersion);
    for (const table of ['code_review_rounds', 'code_review_findings', 'code_review_events']) {
      assert.throws(() => check.exec(`DELETE FROM ${table}`), /append-only/u, table);
    }
    assert.throws(() => check.exec("UPDATE code_review_findings SET title = 'changed'"), /append-only/u);
    assert.throws(() => check.exec("UPDATE code_review_events SET status = 'open'"), /append-only/u);
  } finally {
    check.close();
  }
});

test('CR1 round 6 fix: a two-character secret is masked in other fields; punctuation and one character are not (r6.1)', t => {
  const store = fresh(t);
  const two = ['x', '7'].join('');
  store.recordCodeReview(round([finding(`Hard-coded ${two} in fixture`, { detail: `The setup sets pwd=${two} for the test.` })]));
  const [stored] = store.codeReviewBrief('demo', 'T1').findings;
  assert.equal(stored.title, 'Hard-coded [REDACTED assigned-secret] in fixture');
  assert.equal(stored.detail.includes(two), false);
  // Prose the detector reads as a value ("password: **", "password=a") does not mask words elsewhere.
  store.recordCodeReview(round([finding('A **bold** title and a word', { detail: 'The test writes password: ** and password=a in prose.' })]));
  assert.equal(store.codeReviewBrief('demo', 'T1').findings.find(entry => entry.id === 'r2.1').title, 'A **bold** title and a word');
});

test('CR1 round 7 fixes: a short value with punctuation is masked; a field that outgrows a page once redacted is refused (r7.1, r7.2)', t => {
  const store = fresh(t);
  // r7.2: a synthetic two-character value holding punctuation.
  const value = ['a', '!'].join('');
  store.recordCodeReview(round([finding(`The title quotes '${value}' here`)], { summary: `The setup sets pwd=${value} for the test.` }));
  const [stored] = store.codeReviewBrief('demo', 'T1').findings;
  assert.equal(stored.title, "The title quotes '[REDACTED assigned-secret]' here");
  // r8.2: a value ending in a period or a colon is masked as detected, inside quotes.
  for (const tail of ['.', ':']) {
    const exact = ['b', tail].join('');
    store.recordCodeReview(round([finding(`A title quoting '${exact}' here`)], { summary: `The setup sets pwd=${exact} for the test.` }));
    const latest = store.codeReviewBrief('demo', 'T1').findings.at(-1);
    assert.equal(latest.title, "A title quoting '[REDACTED assigned-secret]' here", tail);
  }
  // r9.1: any separator may stand before a value that starts with a letter; only a longer word may not.
  const odd = ['a', '.', '!'].join('');
  store.recordCodeReview(round([finding(`The fallback is=${odd} here, not ba.! or xa.!`)], { summary: `The setup sets pwd=${odd} too.` }));
  assert.equal(store.codeReviewBrief('demo', 'T1').findings.at(-1).title, 'The fallback is=[REDACTED assigned-secret] here, not ba.! or xa.!');
  // r7.1: 1,333 copies of a two-character value fit before redaction and not after; nothing is stored.
  const short = ['q', '9'].join('');
  const detail = `${Array(1333).fill(short).join(' ')} z`;
  assert.ok([...detail].length <= 4000);
  assert.throws(() => store.recordCodeReview(round([finding('Many copies', { detail })], { summary: `pwd=${short}` })),
    error => error instanceof InputError && error.message === "Once its secrets are replaced by markers, A finding's detail is too long to show on a review page; shorten it.");
  assert.equal(store.codeReviewBrief('demo', 'T1').rounds.length, 4);
});

test('CR1 round 4 fix: a brief reads one snapshot while another connection writes (r4.1)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cr1-snapshot-'));
  const path = join(dir, 'ledger.sqlite');
  const store = openStore(path);
  store.recordCodeReview(round([finding('Cursor skips a row')]));
  store.close();
  // A second process's write, made between the brief's first read and the rest.
  const writer = new DatabaseSync(path);
  writer.exec('PRAGMA busy_timeout = 0');
  const write = () => {
    writer.exec(`INSERT INTO code_review_rounds (project, card, round, reviewer, head_commit, recorded_at)
      VALUES ('demo', 'T1', 2, 'codex', 'b2c3d4e', '2026-12-05T00:00:00.000Z')`);
    const { id } = writer.prepare("SELECT id FROM code_review_rounds WHERE project = 'demo' AND card = 'T1' AND round = 2").get();
    writer.prepare(`INSERT INTO code_review_findings (round_id, number, severity, title, detail) VALUES (?, 1, 'high', 'A new finding', 'Its detail.')`).run(id);
  };
  let blocked = null;
  const reader = new DatabaseSync(path);
  t.after(() => {
    reader.close();
    writer.close();
    return rm(dir, { recursive: true, force: true });
  });
  const reviews = mountCodeReviews(reader, { briefHook: phase => {
    if (phase !== 'rounds') return;
    try {
      write();
    } catch (error) {
      blocked = error;
    }
  } });
  const thread = reviews.codeReviewBrief('demo', 'T1');
  assert.match(String(blocked?.message), /locked|busy/iu, 'the write waits for the brief');
  assert.deepEqual([thread.rounds.map(entry => entry.round), thread.findings.map(entry => entry.id), thread.version], [[1], ['r1.1'], '1.0']);
  // The read transaction ends with the brief, so the write then goes through and the next brief shows it.
  write();
  const after = mountCodeReviews(reader).codeReviewBrief('demo', 'T1');
  assert.deepEqual([after.rounds.map(entry => entry.round), after.findings.map(entry => entry.id), after.version], [[1, 2], ['r2.1', 'r1.1'], '2.0']);
  // Inside a caller's transaction the brief reads as it is and leaves the transaction open.
  reader.exec('BEGIN');
  assert.equal(mountCodeReviews(reader).codeReviewBrief('demo', 'T1').rounds.length, 2);
  reader.exec('COMMIT');
});
test('CR1 round 5 fix: a resolution receipt is the event it appended, even with another writer (r5.4)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cr1-receipt-'));
  const path = join(dir, 'ledger.sqlite');
  const setup = openStore(path);
  setup.recordCodeReview(round([finding('Cursor skips a row')]));
  setup.close();
  // Another process disputes the same finding just as this one reads its receipt.
  const other = new DatabaseSync(path);
  other.exec('PRAGMA busy_timeout = 0');
  const dispute = () => other.exec(`INSERT INTO code_review_events (round_id, number, status, actor, at)
    SELECT id, 1, 'disputed', 'other', '2026-12-05T00:00:00.000Z' FROM code_review_rounds WHERE project = 'demo' AND card = 'T1' AND round = 1`);
  let blocked = null;
  const own = new DatabaseSync(path);
  t.after(() => {
    own.close();
    other.close();
    return rm(dir, { recursive: true, force: true });
  });
  own.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  const reviews = mountCodeReviews(own, { briefHook: phase => {
    if (phase !== 'start' || blocked) return;
    try {
      dispute();
    } catch (error) {
      blocked = error;
    }
  } });
  const receipt = reviews.resolveCodeReview({ project: 'demo', card: 'T1', finding: 'r1.1', status: 'fixed', by: 'claude' });
  assert.match(String(blocked?.message), /locked|busy/iu, 'the other write waits for the receipt');
  assert.deepEqual([receipt.finding.status, receipt.event.status, receipt.event.by, receipt.events], ['fixed', 'fixed', 'claude', 1]);
  // A round's stop rule is read inside its write too.
  blocked = null;
  const recorded = reviews.recordCodeReview(round([]));
  assert.match(String(blocked?.message), /locked|busy/iu);
  assert.deepEqual(recorded.stopRule, { rounds: 2, lastRound: 2, lastRoundHighOrMedium: 0, openHighOrMedium: 0, met: true });
});