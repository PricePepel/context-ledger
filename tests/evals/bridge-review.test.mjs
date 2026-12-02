// X1: regression tests for the Codex review of the bridge harness (docs/evals/X1.md, "X1: review").
// Synthetic data and fake CLIs only; no test calls a model. Each test goes through the entry point
// the finding named: call(), runArm2/pilot2, pilot, the graders and the CLI path checks.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { call, isLimit } from '../../evals/bridge/cli.mjs';
import { gradeOne } from '../../evals/bridge/grade2.mjs';
import { makeContext } from '../../evals/bridge/items.mjs';
import { makeContext2 } from '../../evals/bridge/items2.mjs';
import { MIN_RECORDS, loadMemory, saveMemory } from '../../evals/bridge/memory.mjs';
import { regrade } from '../../evals/bridge/regrade2.mjs';
import { calibrate, futility, futilitySample, pilot } from '../../evals/bridge/run.mjs';
import { listArg, pilot2, queriesOf, runArm2 } from '../../evals/bridge/run2.mjs';
import { benchDir, benchFile, insideBench, jsonLine } from '../../evals/bridge/safe.mjs';

const fake = fileURLToPath(new URL('../../evals/bridge/fake-cli.mjs', import.meta.url));
const fakeCli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
  astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };
const base = { fable: { baseline: 1000 }, astra: { baseline: 25000 } };
const bidi = String.fromCodePoint(0x202e);
const lineSep = String.fromCodePoint(0x2028);
const rowsOf = path => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l));

/** A one-off CLI: a node script whose body handles stdin `s`; `delegate(kind)` passes to the fake CLI. */
function script(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, `const {spawnSync}=require('node:child_process');const delegate=(s,k)=>{const r=spawnSync(process.execPath,` +
    `[${JSON.stringify(fake)},k],{input:s,encoding:'utf8'});process.stdout.write(r.stdout)};let s='';` +
    `process.stdin.on('data',c=>s+=c).on('end',()=>{${body}});`);
  return { command: process.execPath, prefix: [path], shell: false };
}

test('X1 review 1: call() never hands back an incomplete call as an answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    const cases = {
      'claude {}': ['fable', "process.stdout.write('{}')"],
      'codex completed without a message': ['astra', `process.stdout.write(JSON.stringify({type:'turn.completed',usage:{input_tokens:5}})+'\\n')`],
      'nonzero exit with good output': ['fable', "delegate(s,'claude');process.exitCode=2"],
      'codex empty output': ['astra', 'process.exit(1)'],
    };
    for (const [label, [who, body]] of Object.entries(cases)) {
      const cli = { [who]: script(dir, `${label.replace(/\W+/gu, '-')}.cjs`, body) };
      const result = await call(who, { system: 'x', message: 'q1 (value): what?', cli });
      assert.ok(result.infra, label);
      assert.equal(result.ok, false, label);
    }
    const notice = { fable: script(dir, 'limit.cjs', `process.stdout.write(JSON.stringify({type:'result',is_error:false,result:"You've hit your 5-hour limit · resets 3am",usage:{}}))`) };
    const limited = await call('fable', { system: 'x', message: 'y', cli: notice });
    assert.ok(isLimit(limited.infra), 'a 5-hour notice is a limit');
    const good = await call('fable', { system: 'x', message: 'q1 (value): what?', cli: fakeCli });
    assert.equal(good.infra, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 review 1: a memory needs distinct usable records; a small or duplicate one is neither saved nor reused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    const same = Array.from({ length: MIN_RECORDS + 5 }, () => ({ entity: 'e', attribute: 'a', value: 'v' }));
    assert.throws(() => saveMemory(dir, 'astra', 'c1', { records: same }), /refusing to save/u);
    mkdirSync(join(dir, 'memory'));
    writeFileSync(join(dir, 'memory', 'astra-c1.json'), JSON.stringify({ records: same }));
    assert.equal(loadMemory(dir, 'astra', 'c1'), null, 'an old duplicate-only memory is built again');
    const records = Array.from({ length: MIN_RECORDS }, (_, i) => ({ entity: `e${i}`, attribute: 'a', value: `v${bidi}` }));
    saveMemory(dir, 'astra', 'c2', { records });
    assert.ok(!readFileSync(join(dir, 'memory', 'astra-c2.json'), 'utf8').includes(bidi), 'saved escaped');
    assert.equal(loadMemory(dir, 'astra', 'c2').records[0].value, `v${bidi}`, 'and lossless');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 review 2: the v2 spend cap counts builds once, failed calls, and builds from an interrupted run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    writeFileSync(join(dir, 'bridge-baseline.json'), JSON.stringify(base));
    const options = { dir, cli: fakeCli, receivers: ['fable'], arms: ['memory-all'], contexts: 1, tokens: 12000, parallel: 1, maxUsd: 100 };
    await pilot2(options);
    const [row] = rowsOf(join(dir, 'bridge2-test-rows.jsonl'));
    assert.ok(row.builtMemory && row.charged > row.cost, 'the building row carries the build');
    const again = await runArm2('fable', makeContext2(60000, 12000), 'memory-all', base, { dir, cli: fakeCli }, 'astra');
    assert.ok(Math.abs(again.charged - again.cost) < 1e-12 && !again.builtMemory, 'a reused memory is not charged twice');
    // An interrupted run: the memory was saved but its row never written. A resume still counts the build.
    rmSync(join(dir, 'bridge2-test-rows.jsonl'));
    const capped = await pilot2({ ...options, arms: ['full'], maxUsd: row.charged - row.cost - 1e-9 });
    assert.match(String(capped.stopped), /Spend cap/u);
    // The query succeeds, the answer call fails: the query is still charged.
    const cli = { ...fakeCli, astra: script(dir, 'fail-answer.cjs', "if(s.includes('whose keys are the checklist ids'))process.exit(1);delegate(s,'codex')") };
    const failed = await runArm2('astra', makeContext2(61000, 12000), 'pull', base, { dir, cli }, 'fable');
    assert.match(failed.infra, /^failed:/u);
    assert.ok(failed.charged > 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 review 2: a v1 row records retries, and a resumed v1 run counts them against the cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    await calibrate({ dir, cli: fakeCli });
    // Each prompt fails once with billed usage, then succeeds.
    const flaky = script(dir, 'flaky.cjs', `const f=require('node:path').join(${JSON.stringify(dir)},'seen-'+require('node:crypto').createHash('sha1').update(process.argv.join('\\u0000')+s).digest('hex'));` +
      `if(!require('node:fs').existsSync(f)){require('node:fs').writeFileSync(f,'');process.stdout.write(JSON.stringify({type:'result',is_error:true,result:'overloaded',total_cost_usd:0.5,usage:{input_tokens:10,output_tokens:1}}));return}delegate(s,'claude')`);
    const options = { dir, cli: { ...fakeCli, fable: flaky }, maxUsd: 75, limit: 1, receivers: ['fable'] };
    await pilot(options);
    const rows = rowsOf(join(dir, 'bridge-rows.jsonl'));
    for (const row of rows) assert.ok(row.chargedUsd >= row.grossUsd + 0.5 - 1e-9, `${row.arm} counts the failed attempt`);
    const gross = rows.reduce((s, r) => s + r.grossUsd, 0);
    const charged = rows.reduce((s, r) => s + r.chargedUsd, 0);
    await assert.rejects(pilot({ ...options, limit: 2, maxUsd: (gross + charged) / 2 }), /Spend cap/u);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 review 3: counts and reasons give credit only for the right answer', () => {
  const count = { type: 'count', answer: 3 };
  assert.deepEqual(['-3', 3, '3', '3.0', 'three'].map(v => gradeOne(count, v)), [0, 1, 1, 0, 0]);
  const reason = { type: 'reason', answer: 'Riobrior', candidates: ['Riobrior', 'Nimai'] };
  const cases = { 'not Riobrior': 0, 'Riobrior and Nimai': 0, 'the Riobrior compliance rules': 1, Nimai: 0,
    'Riobrior compliance rules prevented the move': 1, "Riobrior didn't apply": 0 };
  for (const [answer, want] of Object.entries(cases)) assert.equal(gradeOne(reason, answer), want, answer);
});

test('X1 review 4: malformed query output falls back to the task text instead of aborting', async () => {
  assert.deepEqual(queriesOf('{"queries":"gateway"}'), []);
  assert.deepEqual(queriesOf('{"queries":["a", 3, " ", "b"]}'), ['a', 'b']);
  const dir = mkdtempSync(join(tmpdir(), 'x1rev-'));
  try {
    const cli = { ...fakeCli, fable: script(dir, 'bad-queries.cjs', "if(!s.includes('Shared work log')){process.stdout.write(JSON.stringify({type:'result',is_error:false,result:'{\"queries\":\"gateway\"}',usage:{input_tokens:5}}));return}delegate(s,'claude')") };
    const row = await runArm2('fable', makeContext2(60000, 12000), 'pull', base, { dir, cli }, 'astra');
    assert.equal(row.infra, undefined);
    assert.equal(row.queriesFallback, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("X1 review 5: the futility look uses each receiver's first ten planned contexts only", () => {
  // Fable's 30 contexts finish before Astra's tenth, and a resume can see later Astra rows.
  const items = [...Array.from({ length: 30 }, (_, k) => ({ receiver: 'fable', seed: 9000 + k, tokens: 12000 })),
    ...Array.from({ length: 30 }, (_, k) => ({ receiver: 'astra', seed: 9100 + k, tokens: 12000 }))];
  const sample = futilitySample(items);
  assert.equal(sample.size, 20);
  const rows = items.flatMap((item, i) => {
    const context = makeContext(item.seed, item.tokens).id;
    const goal = sample.has(`${item.receiver}|${context}`) ? 1 - (i % 2) * 0.02 : 0;
    return [{ receiver: item.receiver, context, arm: 'full', accuracy: 1, cost: 1, criticalAccuracy: 1, ms: 1 },
      { receiver: item.receiver, context, arm: 'goal', accuracy: goal, cost: 0.1, criticalAccuracy: 1, ms: 1 }];
  });
  const everything = new Set(rows.map(r => `${r.receiver}|${r.context}`));
  assert.equal(futility(rows, new Set(), everything).has('all'), true, 'the later rows alone would stop it');
  assert.equal(futility(rows, new Set(), sample).has('all'), false, 'the first ten per receiver do not');
});

test('X1 review 6: saved rows are escaped, and CLI paths stay in the benchmark folder through links', () => {
  const line = jsonLine({ reply: `a${bidi}b${lineSep}c` });
  assert.ok(!line.includes(bidi) && !line.includes(lineSep));
  assert.deepEqual(JSON.parse(line), { reply: `a${bidi}b${lineSep}c` });
  const root = mkdtempSync(join(tmpdir(), 'x1root-'));
  const outside = mkdtempSync(join(tmpdir(), 'x1out-'));
  try {
    assert.equal(benchDir(undefined, root), root);
    assert.equal(benchDir(join(root, 'sub'), root), join(root, 'sub'));
    assert.throws(() => benchDir(join(root, '..'), root), /inside/u);
    symlinkSync(outside, join(root, 'link'), 'junction');
    assert.throws(() => benchDir(join(root, 'link'), root), /inside/u, 'a junction out of the folder');
    assert.throws(() => insideBench(join(root, 'link', 'rows.jsonl'), root), /not inside/u);
    for (const bad of ['../x.jsonl', 'a/b.jsonl', 'x.json', '..jsonl']) assert.throws(() => benchFile(bad), /plain/u, bad);
    assert.throws(() => listArg(`fable,gpt${bidi}`, ['fable', 'astra'], '--receivers'), e => /unknown/u.test(e.message) && !e.message.includes(bidi));
    const path = join(root, 'other.jsonl');
    writeFileSync(path, '{"name":"not a rows file"}\n');
    assert.throws(() => regrade(path), /not an X1 rows file/u);
    assert.ok(existsSync(path) && readFileSync(path, 'utf8').includes('not a rows file'), 'left untouched');
  } finally {
    // Remove the junction itself first (rmdir never follows it), so nothing outside is touched.
    try { rmdirSync(join(root, 'link')); } catch { /* not created */ }
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
