// Card F4: `ledger corrections --effect` (docs/evals/F4.md). Synthetic sessions only (AGENTS.md section 5).
// E12 to E19, added for the Codex reviews after the merge, are in corrections-effect-review.test.mjs.
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { draftFiles, sessionId as draftSessionId } from '../../src/corrections-draft.mjs';
import { checkRoutes, effectOf, effectReport } from '../../src/corrections-effect.mjs';
import { openStore } from '../../src/store.mjs';
import { catalogue, claudeLines, cp, ledgerWith, run } from './corrections-fixtures.mjs';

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
  // The measured line's own fields (Codex round 2): kind, home and landed are printed on it, so
  // each holds a hostile value here and must reach the line only escaped.
  const measured = effectReport(effectOf([odd, 's1'], resultWith({ [odd]: [odd] }), [route({ kind: odd, home: `c${cp(0x202e)}k`, landed: `d${cp(0x1b)}]0;t${cp(0x07)}`, after: 's1' })]), 's1');
  const [line] = measured.split('\n');
  assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  assert.equal(line, 'n\\u001b[2J\\u202e\\u2028x (c\\u202ek, landed d\\u001b]0;t\\u0007): before 0 of 1 session (0%), after 1 of 1 session (100%). Too early to judge: fewer than 5 sessions after.');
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

test('E10: --effect without --routes reads the shipped routes file; a marker equal to the newest session has none after', async t => {
  const { dir, path } = ledgerWith([{ turns: [['user', 'Add a page.'], ['assistant', 'Done.']] }]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [only] = importOrder(path);
  const { stdout } = await run(path, ['--effect']);
  const shipped = JSON.parse(readFileSync(new URL('../../rules/correction-routes.json', import.meta.url), 'utf8')).routes;
  if (shipped.length === 0) assert.equal(stdout.trim(), `corrections: no routes in rules/correction-routes.json yet. Newest session: ${only}`);
  for (const shippedRoute of shipped) assert.match(stdout, new RegExp(`its marker session ${shippedRoute.after} is not in the ledger`, 'u'));
  assert.match(stdout, new RegExp(`Newest session: ${only}`, 'u'));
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
