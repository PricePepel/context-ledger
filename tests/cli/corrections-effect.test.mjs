// Card F4: `ledger corrections --effect` (docs/evals/F4.md). Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { scanLedger } from '../../src/cli/commands/corrections.mjs';
import { usage } from '../../src/cli/usage.mjs';
import { draftFiles, sessionId as draftSessionId } from '../../src/corrections-draft.mjs';
import { checkRoutes, customRoutes, effectOf, effectReport } from '../../src/corrections-effect.mjs';
import { openStore } from '../../src/store.mjs';
import { assistant, catalogue, claudeLines, cp, ledgerWith, run, user } from './corrections-fixtures.mjs';

const kinds = new Set(catalogue.kinds.map(kind => kind.id));
const route = (extra = {}) => ({ kind: 'unsafe-output', home: 'check', landed: '2026-12-01', after: 's3', ...extra });
const file = routes => JSON.stringify({ about: 'test', routes });
// A result as findCorrections gives it, for the kinds and sessions named.
const resultWith = found => ({
  kinds: Object.entries(found).map(([id, sessionIds]) => ({ id, citations: sessionIds.map(sessionId => ({ sessionId, line: 1 })) })),
});

test('E1: routes are checked, and a bad file or entry names what is wrong', () => {
  assert.deepEqual(checkRoutes(file([route()]), kinds), [route()]);
  assert.deepEqual(checkRoutes(file([]), kinds), []);
  const bad = [
    ['{', /not valid JSON/u],
    ['[]', /must be a JSON object with a routes list/u],
    [file([route({ kind: 'no-such' })]), /routes\[0\]\.kind no-such is not a kind in rules\/correction-kinds\.json/u],
    [file([route({ home: 'wiki' })]), /routes\[0\]\.home must be check, agents, skill or rule/u],
    [file([route({ landed: '2026-13-01' })]), /routes\[0\]\.landed must be a date \(YYYY-MM-DD\)/u],
    [file([route({ landed: '2026-02-30' })]), /routes\[0\]\.landed must be a date/u],
    [file([route({ after: '' })]), /routes\[0\]\.after must be a session ID/u],
    [file([route({ after: `x${cp(0x202e)}` })]), /routes\[0\]\.after must be a session ID/u],
    [file([route(), route()]), /routes\[1\] repeats the kind unsafe-output/u],
  ];
  for (const [text, message] of bad) assert.throws(() => checkRoutes(text, kinds), message, text);
});

test('E2: before and after count sessions by import order around the marker', () => {
  // Newest import first, as store.list gives them: s7 .. s1. The marker s4 and older are before:
  // the kind in 2 of 4 sessions before (s3, s1; s1 twice counts once) and 0 of 3 after, as the eval says.
  const order = ['s7', 's6', 's5', 's4', 's3', 's2', 's1'];
  const [effect] = effectOf(order, resultWith({ 'unsafe-output': ['s3', 's1', 's1'] }), [route({ after: 's4' })]);
  assert.deepEqual(effect, {
    kind: 'unsafe-output', home: 'check', landed: '2026-12-01', marker: 's4',
    before: { sessions: 4, with: 2 }, after: { sessions: 3, with: 0 }, tooEarly: true, missing: false,
  });
  // The boundary exactly (Codex round 1 after merge): 4 sessions after is too early, 5 is enough.
  const four = effectOf(['s8', ...order], resultWith({}), [route({ after: 's4' })])[0];
  assert.deepEqual([four.after.sessions, four.tooEarly], [4, true], 'four sessions after is too early');
  const five = effectOf(['s9', 's8', ...order], resultWith({}), [route({ after: 's4' })])[0];
  assert.deepEqual([five.after.sessions, five.tooEarly], [5, false], 'five sessions after is enough');
});

test('E3: a marker session that is gone is reported on its route only', () => {
  const effects = effectOf(['s2', 's1'], resultWith({ 'git-workflow': ['s1'] }), [route({ after: 'gone' }), route({ kind: 'git-workflow', home: 'agents', after: 's1' })]);
  assert.deepEqual(effects[0], {
    kind: 'unsafe-output', home: 'check', landed: '2026-12-01', marker: 'gone',
    before: null, after: null, tooEarly: null, missing: true,
  });
  assert.deepEqual(Object.keys(effects[0]), Object.keys(effects[1]), 'a missing route has the same keys as a measured one');
  assert.deepEqual(effects[1].before, { sessions: 1, with: 1 });
  assert.deepEqual(effects[1].after, { sessions: 1, with: 0 });
});

test('E4: the report gives counts and rates, the limits, the newest session, and escapes stored values', () => {
  const order = ['s7', 's6', 's5', 's4', 's3', 's2', 's1'];
  const effects = effectOf(order, resultWith({ 'unsafe-output': ['s3', 's1'], 'verify-before-claiming': ['s6'] }), [
    route(),
    route({ kind: 'verify-before-claiming', home: 'skill', after: 's4' }),
    route({ kind: 'scope', home: 'agents', after: `gone` }),
  ]);
  const text = effectReport(effects, order[0]);
  assert.match(text, /^unsafe-output \(check, landed 2026-12-01\): before 2 of 3 sessions \(67%\), after 0 of 4 sessions \(0%\)\. Too early to judge: fewer than 5 sessions after\.$/mu);
  assert.match(text, /^verify-before-claiming \(skill, landed 2026-12-01\): before 0 of 4 sessions \(0%\), after 1 of 3 sessions \(33%\)\. Too early/mu);
  assert.match(text, /Whether sessions read the skill cannot be measured: the ledger keeps message text, not tool calls\./u);
  assert.match(text, /^scope \(agents, landed 2026-12-01\): its marker session gone is not in the ledger; set after to a session ID that is\.$/mu);
  assert.match(text, /Before and after follow import order, not when a session ran/u);
  assert.match(text, /^A session deleted and imported again counts as newly imported; if the marker session was deleted, set after to a session that is in the ledger\.$/mu);
  assert.match(text, /Newest session: s7/u);
  assert.equal(effectReport([], 's7'), 'corrections: no routes in rules/correction-routes.json yet. Newest session: s7');
  assert.equal(effectReport([], undefined), 'corrections: no imported sessions');
  const hostile = effectReport(effectOf([`n${cp(0x1b)}x`], resultWith({}), []), `n${cp(0x1b)}x`);
  assert.doesNotMatch(hostile, /\p{Cc}/u);
  // Through the populated report too (Codex round 1 after merge): a measured route, a missing
  // marker and the newest ID, each holding an escape, a bidi override and a line separator.
  const odd = `n${cp(0x1b)}[2J${cp(0x202e)}${cp(0x2028)}x`;
  const populated = effectReport(effectOf([odd, 's1'], resultWith({ 'unsafe-output': [odd] }), [route({ after: 's1' }), route({ kind: 'scope', after: odd + 'gone' })]), odd);
  for (const line of populated.split('\n')) assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, 'only the line breaks between lines are left');
  assert.match(populated, /^unsafe-output \(check, landed 2026-12-01\): before 0 of 1 session \(0%\), after 1 of 1 session \(100%\)\./mu);
  assert.match(populated, /its marker session n\\u001b\[2J\\u202e\\u2028xgone is not in the ledger/u);
  assert.match(populated, /^Newest session: n\\u001b\[2J\\u202e\\u2028x$/mu);
});

test('E5: the command reports the effect from a ledger and a routes file, and --json gives the same numbers', async t => {
  const { dir, path } = ledgerWith([
    { turns: [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']] },
    { turns: [['user', 'Show names.'], ['assistant', 'Done.'], ['user', 'You forgot to escape it.']] },
    { turns: [['user', 'Add a page.'], ['assistant', 'Done.']] },
    { turns: [['user', 'Add a list.'], ['assistant', 'Done.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sessions = JSON.parse((await run(path, ['--json'])).stdout);
  assert.equal(sessions.sessions, 4);
  const listed = (await import('../../src/store.mjs')).openStore(path);
  const order = listed.list('', undefined, undefined).map(summary => summary.id);
  listed.close();
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: order[2] })]));
  const { stdout } = await run(path, ['--effect', '--routes', routes]);
  assert.match(stdout, /^unsafe-output \(check, landed 2026-12-01\): before 2 of 2 sessions \(100%\), after 0 of 2 sessions \(0%\)\./mu);
  assert.match(stdout, new RegExp(`Newest session: ${order[0]}`, 'u'));
  assert.doesNotMatch(stdout, /escape the label|forgot/u, 'no transcript text');
  const raw = (await run(path, ['--effect', '--json', '--routes', routes])).stdout;
  const json = JSON.parse(raw);
  assert.deepEqual(json.effects[0].before, { sessions: 2, with: 2 });
  assert.deepEqual(json.effects[0].after, { sessions: 2, with: 0 });
  assert.equal(json.newest, order[0]);
  // The whole JSON is aggregate numbers (Codex round 1 after merge): no citation payload, no text.
  assert.deepEqual(json, {
    sessions: 4,
    effects: [{ kind: 'unsafe-output', home: 'check', landed: '2026-12-01', marker: order[2], before: { sessions: 2, with: 2 }, after: { sessions: 2, with: 0 }, tooEarly: true, missing: false }],
    newest: order[0],
  });
  assert.doesNotMatch(raw, /escape the label|forgot|citations|excerpt/u, 'no transcript text in --json');
  writeFileSync(routes, file([route({ kind: 'no-such' })]));
  await assert.rejects(run(path, ['--effect', '--routes', routes]), error => /routes\[0\]\.kind no-such is not a kind/u.test(error.stderr));
});

test('E6: --effect does not combine with --draft or --out', async () => {
  const missing = join('no', 'such', 'ledger.sqlite');
  await assert.rejects(run(missing, ['--effect', '--draft', 'scope', '--out', 'x']), error => /Usage:/u.test(error.stderr));
  await assert.rejects(run(missing, ['--effect', '--out', 'x']), error => /Usage:/u.test(error.stderr));
  await assert.rejects(run(missing, ['--routes', 'x']), error => /Usage:/u.test(error.stderr), '--routes only with --effect');
});

// Session IDs newest import first, as store.list gives them.
const importOrder = path => {
  const store = openStore(path);
  try {
    return store.list('', undefined, undefined).map(summary => summary.id);
  } finally {
    store.close();
  }
};

test('E7: with --project, a marker in another project or newer than every scanned session is found, and only scanned sessions count', async t => {
  // Imported oldest first: a0 a1 (alpha, corrected), b2 (beta), a3 a4 (alpha), b5 (beta, newest).
  const { dir, path } = ledgerWith([
    { project: 'alpha', turns: [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']] },
    { project: 'alpha', turns: [['user', 'Show names.'], ['assistant', 'Done.'], ['user', 'You forgot to escape it.']] },
    { project: 'beta', turns: [['user', 'Beta work.'], ['assistant', 'Done.']] },
    { project: 'alpha', turns: [['user', 'Add a page.'], ['assistant', 'Done.']] },
    { project: 'alpha', turns: [['user', 'Add a list.'], ['assistant', 'Done.']] },
    { project: 'beta', turns: [['user', 'More beta work.'], ['assistant', 'Done.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [b5, , , b2] = importOrder(path);
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: b2 })]));
  const { stdout } = await run(path, ['--effect', '--project', 'alpha', '--routes', routes]);
  assert.match(stdout, /^unsafe-output \(check, landed 2026-12-01\): before 2 of 2 sessions \(100%\), after 0 of 2 sessions \(0%\)\./mu);
  assert.doesNotMatch(stdout, /not in the ledger/u);
  assert.match(stdout, new RegExp(`Newest session: ${b5}$`, 'mu'), 'the newest session of the whole ledger, valid without a filter');
  // A marker newer than every alpha session: nothing after yet.
  writeFileSync(routes, file([route({ after: b5 })]));
  const json = JSON.parse((await run(path, ['--effect', '--json', '--project', 'alpha', '--routes', routes])).stdout);
  assert.deepEqual(json.effects[0], {
    kind: 'unsafe-output', home: 'check', landed: '2026-12-01', marker: b5,
    before: { sessions: 4, with: 2 }, after: { sessions: 0, with: 0 }, tooEarly: true, missing: false,
  });
  assert.equal(json.newest, b5);
});

test('E8: a session deleted and imported again counts as after, and a deleted marker is reported missing', async t => {
  const first = [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']];
  const { dir, path } = ledgerWith([
    { turns: first },
    { turns: [['user', 'Add a page.'], ['assistant', 'Done.']] },
    { turns: [['user', 'Add a list.'], ['assistant', 'Done.']] },
    { turns: [['user', 'Add a form.'], ['assistant', 'Done.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [, marker, , oldest] = importOrder(path);
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: marker })]));
  let { stdout } = await run(path, ['--effect', '--routes', routes]);
  assert.match(stdout, /before 1 of 3 sessions \(33%\), after 0 of 1 session \(0%\)/u);
  assert.match(stdout, /^A session deleted and imported again counts as newly imported; if the marker session was deleted, set after to a session that is in the ledger\.$/mu);
  const store = openStore(path);
  assert.equal(store.deleteSession(oldest), true);
  store.importTranscript({ provider: 'claude', source: 's0.jsonl', transcript: claudeLines(first) });
  store.close();
  assert.equal(importOrder(path)[0], oldest, 'the same ID, now the newest import');
  ({ stdout } = await run(path, ['--effect', '--routes', routes]));
  assert.match(stdout, /before 0 of 2 sessions \(0%\), after 1 of 2 sessions \(50%\)/u);
  const again = openStore(path);
  assert.equal(again.deleteSession(marker), true);
  again.close();
  ({ stdout } = await run(path, ['--effect', '--routes', routes]));
  assert.match(stdout, new RegExp(`its marker session ${marker} is not in the ledger`, 'u'));
});

test('E9: --json gives a missing route the same keys as a measured one', async t => {
  const { dir, path } = ledgerWith([{ turns: [['user', 'Add a page.'], ['assistant', 'Done.']] }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [only] = importOrder(path);
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: 'gone' }), route({ kind: 'git-workflow', home: 'agents', after: only })]));
  const { effects } = JSON.parse((await run(path, ['--effect', '--json', '--routes', routes])).stdout);
  assert.deepEqual(effects[0], { kind: 'unsafe-output', home: 'check', landed: '2026-12-01', marker: 'gone', before: null, after: null, tooEarly: null, missing: true });
  assert.deepEqual(Object.keys(effects[0]), Object.keys(effects[1]));
});

test('E10: --effect without --routes reads the shipped empty routes file; a marker equal to the newest session has none after', async t => {
  const { dir, path } = ledgerWith([{ turns: [['user', 'Add a page.'], ['assistant', 'Done.']] }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [only] = importOrder(path);
  const { stdout } = await run(path, ['--effect']);
  assert.equal(stdout.trim(), `corrections: no routes in rules/correction-routes.json yet. Newest session: ${only}`);
  const order = ['s3', 's2', 's1'];
  const [effect] = effectOf(order, resultWith({ 'unsafe-output': ['s2'] }), [route({ after: 's3' })]);
  assert.deepEqual(effect.after, { sessions: 0, with: 0 });
  assert.deepEqual(effect.before, { sessions: 3, with: 1 });
  assert.equal(effect.tooEarly, true);
  assert.match(effectReport([effect], 's3'), /before 1 of 3 sessions \(33%\), after 0 of 0 sessions \(none\)\. Too early to judge/u);
});

test('E11: F2 and F4 share one session-ID pattern, capped at 200 characters', () => {
  assert.equal(draftSessionId.test('a'.repeat(200)), true);
  assert.equal(draftSessionId.test('a'.repeat(201)), false);
  assert.throws(() => checkRoutes(file([route({ after: 'a'.repeat(201) })]), kinds), /after must be a session ID/u);
  assert.deepEqual(checkRoutes(file([route({ after: 'a'.repeat(200) })]), kinds)[0].after, 'a'.repeat(200));
  // F2's draft generator filters its citations with that pattern (Codex round 1 after merge):
  // a citation whose session ID fails it is left out of the draft.
  const citations = [{ sessionId: 'a'.repeat(64), line: 3 }, { sessionId: `x${cp(0x202e)}leak`, line: 4 }];
  const readme = draftFiles({ id: 'unsafe-output', label: 'Unsafe text output', home: 'check', corrections: 2, sessions: 2, citations }, ['escape']).get('README.md');
  assert.match(readme, new RegExp(`^- ${'a'.repeat(12)} line 3$`, 'mu'));
  assert.ok(!readme.includes('leak') && !readme.includes(cp(0x202e)), 'the citation with a bad session ID is left out');
});

// Codex round 1 after merge (docs/evals/F4.md): tests E12 to E18.

test('E12: the scan and the report read one list of sessions, so a re-import during the scan cannot move a counted session', () => {
  const corrected = { id: 'a', messages: [assistant, user('No, escape the label first.')] };
  const plain = id => ({ id, messages: [assistant, user('Thanks.')] });
  // The first read: b (the marker) newest, then a. Any later read: a imported again as the newest, and c new.
  const first = [{ id: 'b' }, { id: 'a' }];
  const later = [{ id: 'a' }, { id: 'c' }, { id: 'b' }];
  let reads = 0;
  const store = {
    list: () => (reads++ === 0 ? first : later),
    get: id => (id === 'a' ? corrected : plain(id)),
  };
  const { result, order, counted } = scanLedger(store, catalogue, undefined);
  assert.equal(reads, 1, 'one read of the session list');
  assert.deepEqual(order, ['b', 'a']);
  assert.deepEqual([...counted].sort(), ['a', 'b']);
  const [effect] = effectOf(order, result, [route({ after: 'b' })], counted);
  assert.deepEqual([effect.before, effect.after], [{ sessions: 2, with: 1 }, { sessions: 0, with: 0 }], 'a stays before, with its correction');
  assert.match(effectReport([effect], order[0]), /^Newest session: b$/mu, 'not c, which the scan never saw');
});

test('E13: a parcel session completed after the marker keeps its place before, and the report says so', async t => {
  const first = [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']];
  const { dir, path } = ledgerWith([{ turns: first }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // As R1's receive marks a parcel's session: it holds excerpts only, so the scan skips it.
  const database = new DatabaseSync(path);
  database.exec("INSERT INTO session_excerpts (session_id, received_at) SELECT id, '2026-12-05T00:00:00.000Z' FROM sessions");
  database.close();
  const store = openStore(path);
  store.importTranscript({ provider: 'claude', source: 'm.jsonl', transcript: claudeLines([['user', 'Add a page.'], ['assistant', 'Done.']]) });
  const [marker, parcel] = store.list('', undefined, undefined).map(summary => summary.id);
  // The full transcript arrives after the marker: the store completes the parcel's row in place.
  store.importTranscript({ provider: 'claude', source: 's0.jsonl', transcript: claudeLines(first) });
  assert.deepEqual(store.list('', undefined, undefined).map(summary => summary.id), [marker, parcel], 'the row keeps its place');
  assert.equal(store.get(parcel).excerpts, undefined, 'no longer a parcel');
  store.close();
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: marker })]));
  const { stdout } = await run(path, ['--effect', '--routes', routes]);
  assert.match(stdout, /before 1 of 2 sessions \(50%\), after 0 of 0 sessions \(none\)/u);
  assert.match(stdout, /^A session first received in a parcel keeps the parcel's place: importing its full transcript later does not move it to after\.$/mu);
});

test('E14: an empty ledger with routes still lists each route with its missing marker, and the skill note', async t => {
  const { dir, path } = ledgerWith([{ turns: [['user', 'Add a page.'], ['assistant', 'Done.']] }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [only] = importOrder(path);
  const store = openStore(path);
  assert.equal(store.deleteSession(only), true);
  store.close();
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: only }), route({ kind: 'verify-before-claiming', home: 'skill', after: only })]));
  const { stdout } = await run(path, ['--effect', '--routes', routes]);
  assert.match(stdout, new RegExp(`^unsafe-output \\(check, landed 2026-12-01\\): its marker session ${only} is not in the ledger`, 'mu'));
  assert.match(stdout, new RegExp(`^verify-before-claiming \\(skill, landed 2026-12-01\\): its marker session ${only} is not in the ledger`, 'mu'));
  assert.match(stdout, /^Whether sessions read the skill cannot be measured/mu);
  assert.match(stdout, /^Newest session: none; the ledger has no imported sessions\.$/mu);
  assert.doesNotMatch(stdout, /^corrections: no imported sessions$/mu);
  const json = JSON.parse((await run(path, ['--effect', '--json', '--routes', routes])).stdout);
  assert.deepEqual([json.sessions, json.newest, json.effects.map(effect => effect.missing)], [0, null, [true, true]]);
  // With no routes, the one-line answer stays.
  assert.equal(effectReport([], undefined), 'corrections: no imported sessions');
});

test('E15: messages about a custom routes file name "the routes file", never the shipped file or the path', async t => {
  const { dir, path } = ledgerWith([{ turns: [['user', 'Add a page.'], ['assistant', 'Done.']] }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [only] = importOrder(path);
  const routes = join(dir, 'broken-routes.json');
  writeFileSync(routes, '{');
  await assert.rejects(run(path, ['--effect', '--routes', routes]), error => /Correction routes: the routes file is not valid JSON\./u.test(error.stderr)
    && !error.stderr.includes('correction-routes.json') && !error.stderr.includes('broken-routes'));
  writeFileSync(routes, '[]');
  await assert.rejects(run(path, ['--effect', '--routes', routes]), error => /Correction routes: the routes file must be a JSON object with a routes list\./u.test(error.stderr));
  writeFileSync(routes, '{"routes":[]}');
  const { stdout } = await run(path, ['--effect', '--routes', routes]);
  assert.equal(stdout.trim(), `corrections: no routes in the routes file yet. Newest session: ${only}`);
  // The shipped file is still named by its path.
  assert.throws(() => checkRoutes('{', kinds), /Correction routes: rules\/correction-routes\.json is not valid JSON\./u);
  assert.throws(() => checkRoutes('{', kinds, customRoutes), /Correction routes: the routes file is not valid JSON\./u);
});

test('E16: the help never offers --json with --draft, which the command refuses', async () => {
  const lines = usage.split('\n').filter(line => line.includes(' corrections '));
  assert.equal(lines.length, 2);
  for (const line of lines) assert.ok(!(line.includes('--json') && line.includes('--draft')), line);
  assert.ok(lines.some(line => line.includes('--effect [--routes <file>]')) && lines.some(line => line.includes('--draft <kind> --out <new folder>')));
  await assert.rejects(run(join('no', 'such', 'ledger.sqlite'), ['--json', '--draft', 'scope', '--out', 'x']), error => /Usage:/u.test(error.stderr));
});

test('E17: a parcel marker is found and not counted; a broken row in scope fails the whole scan', async t => {
  const { dir, path } = ledgerWith([
    { turns: [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']] },
    { turns: [['user', 'Received.'], ['assistant', 'Done.']] },
    { turns: [['user', 'Add a page.'], ['assistant', 'Done.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [newest, marker] = importOrder(path);
  const database = new DatabaseSync(path);
  database.prepare("INSERT INTO session_excerpts (session_id, received_at) VALUES (?, '2026-12-05T00:00:00.000Z')").run(marker);
  database.close();
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: marker })]));
  const { stdout } = await run(path, ['--effect', '--routes', routes]);
  assert.match(stdout, /before 1 of 1 session \(100%\), after 0 of 1 session \(0%\)/u, 'the parcel marker places the split and is not counted');
  assert.doesNotMatch(stdout, /not in the ledger/u);
  // A session in scope whose stored message is not valid JSON is not skipped: the scan stops
  // with the fixed message (inherited from F1), and no report is printed.
  const broken = new DatabaseSync(path);
  broken.prepare(`UPDATE messages SET text_json = '"leakme-fragment' WHERE session_id = ? AND role = 'user'`).run(newest);
  broken.close();
  await assert.rejects(run(path, ['--effect', '--routes', routes]), error => /Cannot read the ledger database\./u.test(error.stderr) && !error.stderr.includes('leakme') && error.stdout === '');
});
