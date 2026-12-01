// X1: regression tests for the Codex review of the bridge harness (docs/evals.md, "X1: review").
// Synthetic data and the fake CLI only; no test calls a model.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { failure } from '../../evals/bridge/cli.mjs';
import { gradeOne } from '../../evals/bridge/grade2.mjs';
import { makeContext2 } from '../../evals/bridge/items2.mjs';
import { MIN_RECORDS, loadMemory, saveMemory } from '../../evals/bridge/memory.mjs';
import { regrade } from '../../evals/bridge/regrade2.mjs';
import { futility, futilitySample, pilot, calibrate } from '../../evals/bridge/run.mjs';
import { queriesOf, runArm2 } from '../../evals/bridge/run2.mjs';
import { benchDir, benchFile, jsonLine } from '../../evals/bridge/safe.mjs';

const fake = fileURLToPath(new URL('../../evals/bridge/fake-cli.mjs', import.meta.url));
const fakeCli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
  astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };
const base = { fable: { baseline: 1000 }, astra: { baseline: 25000 } };
const bidi = String.fromCodePoint(0x202e);
const lineSep = String.fromCodePoint(0x2028);

test('X1 review 1: a call that did not complete is an infrastructure failure, never an answer', () => {
  const res = { ms: 5, code: 1, stderr: 'boom', timedOut: false };
  const empty = failure({ reply: '', ok: false, error: 'no completed turn' }, res);
  assert.equal(empty.ok, false);
  assert.match(empty.infra, /^failed: exit 1/u, 'an empty Codex run is not graded');
  const notice = failure({ reply: "You've hit your usage limit. Try again later.", ok: true, error: null }, { ...res, code: 0 });
  assert.match(notice.infra, /^infra: You've hit your usage limit/u, 'a Codex limit notice is caught too');
  assert.equal(failure({ reply: '{}', ok: true, error: null }, { ...res, code: 0 }).infra, null);
  assert.equal(failure({ reply: '', ok: false, error: 'x' }, { ...res, timedOut: true }).infra, 'timeout');
  const escaped = failure({ reply: '', ok: false, error: `bad${bidi}` }, res).infra;
  assert.ok(!escaped.includes(bidi) && escaped.includes('\\u202e'), 'error text is one escaped line');
});

test('X1 review 1: a memory build with too few records is not saved and not reused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    assert.throws(() => saveMemory(dir, 'astra', 'c1', { records: [] }), /refusing to save/u);
    mkdirSync(join(dir, 'memory'));
    writeFileSync(join(dir, 'memory', 'astra-c1.json'), JSON.stringify({ records: [{ entity: 'x' }] }));
    assert.equal(loadMemory(dir, 'astra', 'c1'), null, 'an old empty memory is built again');
    const records = Array.from({ length: MIN_RECORDS }, (_, i) => ({ entity: `e${i}`, attribute: 'a', value: `v${bidi}` }));
    saveMemory(dir, 'astra', 'c2', { records });
    const raw = readFileSync(join(dir, 'memory', 'astra-c2.json'), 'utf8');
    assert.ok(!raw.includes(bidi), 'saved memory escapes bidi characters');
    assert.equal(loadMemory(dir, 'astra', 'c2').records[0].value, `v${bidi}`, 'losslessly');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 review 2: the spend cap counts the memory build and calls before a failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    const context = makeContext2(60000, 12000);
    const row = await runArm2('fable', context, 'memory-all', base, { dir, cli: fakeCli }, 'astra');
    assert.ok(row.charged > row.cost, 'the arm that built the memory is charged for it');
    const again = await runArm2('fable', context, 'memory-all', base, { dir, cli: fakeCli }, 'astra');
    assert.ok(Math.abs(again.charged - again.cost) < 1e-12, 'a reused memory is not charged twice');
    // The query succeeds and the answer call fails: the query's cost still counts.
    const failing = join(dir, 'fail-answer.mjs');
    writeFileSync(failing, `let s='';process.stdin.on('data',c=>s+=c).on('end',async()=>{if(s.includes('whose keys are the checklist ids')){process.exit(1)}` +
      `const {spawnSync}=await import('node:child_process');const r=spawnSync(process.execPath,[${JSON.stringify(fake)},'codex'],{input:s,encoding:'utf8'});process.stdout.write(r.stdout)});`);
    const cli = { ...fakeCli, astra: { command: process.execPath, prefix: [failing], shell: false } };
    const failed = await runArm2('astra', context, 'pull', base, { dir, cli }, 'fable');
    assert.match(failed.infra, /^failed:/u);
    assert.ok(failed.charged > 0, 'the successful query call is charged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 review 3: counts and reasons give no credit for wrong answers', () => {
  const count = { type: 'count', answer: 3 };
  assert.equal(gradeOne(count, '-3'), 0);
  assert.equal(gradeOne(count, 3), 1);
  assert.equal(gradeOne(count, '3'), 1);
  const reason = { type: 'reason', answer: 'Riobrior', candidates: ['Riobrior', 'Nimai'] };
  assert.equal(gradeOne(reason, 'not Riobrior'), 0);
  assert.equal(gradeOne(reason, 'Riobrior and Nimai'), 0);
  assert.equal(gradeOne(reason, 'the Riobrior compliance rules'), 1);
  assert.equal(gradeOne(reason, 'Nimai'), 0);
});

test('X1 review 4: malformed query output falls back instead of aborting', () => {
  assert.deepEqual(queriesOf('{"queries":"gateway"}'), []);
  assert.deepEqual(queriesOf('{"queries":["a", 3, " ", "b"]}'), ['a', 'b']);
  assert.deepEqual(queriesOf('not json'), []);
});

test('X1 review 5: the futility look uses each receiver\'s first ten planned contexts only', () => {
  // Fable's 30 contexts are all done before Astra's tenth (and a resume sees later Astra rows too).
  const items = [...Array.from({ length: 30 }, (_, k) => ({ receiver: 'fable', seed: 9000 + k, tokens: 12000 })),
    ...Array.from({ length: 30 }, (_, k) => ({ receiver: 'astra', seed: 9100 + k, tokens: 12000 }))];
  const sample = futilitySample(items);
  assert.equal(sample.size, 20);
  // Inside the sample the goal arm ties full; outside it, it is far worse. Only the sample may decide.
  const rows = items.flatMap((item, i) => {
    const context = `ctx-${item.receiver}-${item.seed}`;
    const inside = i % 30 < 10;
    return [{ receiver: item.receiver, context, arm: 'full', accuracy: 1, cost: 1, criticalAccuracy: 1, ms: 1 },
      { receiver: item.receiver, context, arm: 'goal', accuracy: inside ? 1 - (i % 2) * 0.02 : 0, cost: 0.1, criticalAccuracy: 1, ms: 1 }];
  });
  const first = new Set(items.filter((_, i) => i % 30 < 10).map(item => `${item.receiver}|ctx-${item.receiver}-${item.seed}`));
  const everything = new Set(items.map(item => `${item.receiver}|ctx-${item.receiver}-${item.seed}`));
  assert.equal(futility(rows, new Set(), everything).has('all'), true, 'the later rows alone would stop it');
  assert.equal(futility(rows, new Set(), first).has('all'), false, 'the first ten per receiver do not');
});

test('X1 review 6: saved rows and paths are safe', () => {
  const line = jsonLine({ reply: `a${bidi}b${lineSep}c` });
  assert.ok(!line.includes(bidi) && !line.includes(lineSep));
  assert.deepEqual(JSON.parse(line), { reply: `a${bidi}b${lineSep}c` });
  const root = mkdtempSync(join(tmpdir(), 'x1root-'));
  try {
    assert.equal(benchDir(undefined, root), root);
    assert.equal(benchDir(join(root, 'sub'), root), join(root, 'sub'));
    assert.throws(() => benchDir(join(root, '..'), root), /inside/u);
    assert.throws(() => benchDir(tmpdir(), root), /inside/u);
    assert.equal(benchFile('bridge2-rows.jsonl'), 'bridge2-rows.jsonl');
    for (const bad of ['../x.jsonl', 'a/b.jsonl', 'x.json', '..jsonl']) assert.throws(() => benchFile(bad), /plain/u, bad);
    const path = join(root, 'other.jsonl');
    writeFileSync(path, '{"name":"not a rows file"}\n');
    assert.throws(() => regrade(path), /not an X1 rows file/u);
    assert.ok(existsSync(path) && readFileSync(path, 'utf8').includes('not a rows file'), 'left untouched');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('X1 review 2: a v1 row records every attempt it was charged for', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    const options = { dir, cli: fakeCli, maxUsd: 75, limit: 1, receivers: ['fable'] };
    await calibrate(options);
    await pilot(options);
    const rows = readFileSync(join(dir, 'bridge-rows.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    for (const row of rows) assert.ok(row.chargedUsd > 0 && row.chargedUsd >= row.grossUsd - 1e-12, row.arm);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
