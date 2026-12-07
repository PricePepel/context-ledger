// Card F4: `ledger corrections --effect`, tests added for the Codex reviews after the merge
// (docs/evals/F4.md, E12 to E19), split from corrections-effect.test.mjs for the file-size budget.
// Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { correctionsCommand, scanLedger } from '../../src/cli/commands/corrections.mjs';
import { usage } from '../../src/cli/usage.mjs';
import { checkRoutes, customRoutes, effectOf, effectReport } from '../../src/corrections-effect.mjs';
import { openStore } from '../../src/store.mjs';
import { assistant, catalogue, claudeLines, ledgerWith, run, user } from './corrections-fixtures.mjs';

const kinds = new Set(catalogue.kinds.map(kind => kind.id));
const route = (extra = {}) => ({ kind: 'unsafe-output', home: 'check', landed: '2026-12-01', after: 's3', ...extra });
const file = routes => JSON.stringify({ about: 'test', routes });

// Session IDs newest import first, as store.list gives them.
const importOrder = path => {
  const store = openStore(path);
  try {
    return store.list('', undefined, undefined).map(summary => summary.id);
  } finally {
    store.close();
  }
};

// Codex round 1 after merge (E12 to E17) and round 2 (E18, E19).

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

// Runs the corrections command in this process with a store wrapper, and returns what it printed.
async function commandWith(path, args, wrap) {
  const previous = process.env.CONTEXT_LEDGER_DB;
  const log = console.log;
  const printed = [];
  process.env.CONTEXT_LEDGER_DB = path;
  console.log = text => printed.push(String(text));
  try {
    await correctionsCommand(args, { open: async databasePath => wrap(openStore(databasePath, { readOnly: true })) });
  } finally {
    console.log = log;
    if (previous === undefined) delete process.env.CONTEXT_LEDGER_DB;
    else process.env.CONTEXT_LEDGER_DB = previous;
  }
  return printed.join('\n');
}

test('E18: the whole --effect command reads the session list once, so an import during the run is neither counted nor named newest', async t => {
  const { dir, path } = ledgerWith([
    { turns: [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']] },
    { turns: [['user', 'Add a page.'], ['assistant', 'Done.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [marker] = importOrder(path);
  const routes = join(dir, 'routes.json');
  writeFileSync(routes, file([route({ after: marker })]));
  const calls = [];
  // Right after the first list read, another process imports a new session.
  const wrap = store => ({
    get: id => store.get(id),
    close: () => store.close(),
    list: (...args) => {
      calls.push(args);
      const listed = store.list(...args);
      if (calls.length === 1) {
        const writer = openStore(path);
        writer.importTranscript({ provider: 'claude', source: 'late.jsonl', transcript: claudeLines([['user', 'Late work.'], ['assistant', 'Done.']]) });
        writer.close();
      }
      return listed;
    },
  });
  const printed = await commandWith(path, ['--effect', '--routes', routes], wrap);
  assert.equal(calls.length, 1, 'one store.list call in the whole command');
  assert.deepEqual(calls[0], ['', undefined, undefined], 'the whole ledger, for --effect');
  assert.match(printed, /before 1 of 2 sessions \(50%\), after 0 of 0 sessions \(none\)/u);
  assert.match(printed, new RegExp(`^Newest session: ${marker}$`, 'mu'), 'not the session imported during the run');
  assert.notEqual(importOrder(path)[0], marker, 'the late session is in the ledger now');
});

test('E19: without --effect, the report and a draft read only the project\'s sessions', async t => {
  const corrected = [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']];
  const { dir, path } = ledgerWith([
    { project: 'small', turns: corrected },
    { project: 'small', turns: [['user', 'Show names.'], ['assistant', 'Done.'], ['user', 'You forgot to escape it.']] },
    { project: 'big', turns: [['user', 'Big work.'], ['assistant', 'Done.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const wrap = store => ({ get: id => store.get(id), close: () => store.close(), list: (...args) => (calls.push(args), store.list(...args)) });
  const report = JSON.parse(await commandWith(path, ['--project', 'small', '--json'], wrap));
  assert.equal(report.sessions, 2);
  const out = join(dir, 'draft');
  await commandWith(path, ['--project', 'small', '--draft', 'unsafe-output', '--out', out], wrap);
  assert.deepEqual(calls, [['', undefined, 'small'], ['', undefined, 'small']], 'the scoped list, not the whole ledger');
  calls.length = 0;
  await commandWith(path, ['--effect', '--project', 'small'], wrap);
  assert.deepEqual(calls, [['', undefined, undefined]], '--effect still reads the whole ledger');
  const scoped = { list: (...args) => (calls.push(args), []), get: () => undefined };
  calls.length = 0;
  assert.deepEqual(scanLedger(scoped, catalogue, 'small', { whole: false }).order, []);
  assert.deepEqual(calls, [['', undefined, 'small']]);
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
