// Card F4: `ledger corrections --effect` (docs/evals/F4.md). Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkRoutes, effectOf, effectReport } from '../../src/corrections-effect.mjs';
import { catalogue, cp, ledgerWith, run } from './corrections-fixtures.mjs';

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
  // Newest import first, as store.list gives them: s7 .. s1. The marker s3 and older are before.
  const order = ['s7', 's6', 's5', 's4', 's3', 's2', 's1'];
  const [effect] = effectOf(order, resultWith({ 'unsafe-output': ['s3', 's1', 's1'] }), [route()]);
  assert.deepEqual(effect, {
    kind: 'unsafe-output', home: 'check', landed: '2026-12-01',
    before: { sessions: 3, with: 2 }, after: { sessions: 4, with: 0 }, tooEarly: true, missing: false,
  });
  const many = ['s9', 's8', ...order];
  assert.equal(effectOf(many, resultWith({}), [route()])[0].tooEarly, false, 'five sessions after is enough');
});

test('E3: a marker session that is gone is reported on its route only', () => {
  const effects = effectOf(['s2', 's1'], resultWith({ 'git-workflow': ['s1'] }), [route({ after: 'gone' }), route({ kind: 'git-workflow', home: 'agents', after: 's1' })]);
  assert.equal(effects[0].missing, true);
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
  assert.match(text, /Newest session: s7/u);
  assert.equal(effectReport([], 's7'), 'corrections: no routes in rules/correction-routes.json yet. Newest session: s7');
  assert.equal(effectReport([], undefined), 'corrections: no imported sessions');
  const hostile = effectReport(effectOf([`n${cp(0x1b)}x`], resultWith({}), []), `n${cp(0x1b)}x`);
  assert.doesNotMatch(hostile, /\p{Cc}/u);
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
  const json = JSON.parse((await run(path, ['--effect', '--json', '--routes', routes])).stdout);
  assert.deepEqual(json.effects[0].before, { sessions: 2, with: 2 });
  assert.deepEqual(json.effects[0].after, { sessions: 2, with: 0 });
  assert.equal(json.newest, order[0]);
  writeFileSync(routes, file([route({ kind: 'no-such' })]));
  await assert.rejects(run(path, ['--effect', '--routes', routes]), error => /routes\[0\]\.kind no-such is not a kind/u.test(error.stderr));
});

test('E6: --effect does not combine with --draft or --out', async () => {
  const missing = join('no', 'such', 'ledger.sqlite');
  await assert.rejects(run(missing, ['--effect', '--draft', 'scope', '--out', 'x']), error => /Usage:/u.test(error.stderr));
  await assert.rejects(run(missing, ['--effect', '--out', 'x']), error => /Usage:/u.test(error.stderr));
  await assert.rejects(run(missing, ['--routes', 'x']), error => /Usage:/u.test(error.stderr), '--routes only with --effect');
});
