// X1 v2: the hand-off checklist data set, its grader and its runner. Synthetic data and the
// fake CLI only; no test calls a model.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { diagnose } from '../../evals/bridge/diagnose2.mjs';
import { canon, gradeOne, gradeReply2 } from '../../evals/bridge/grade2.mjs';
import { DEV_SEEDS, SERVICES, TEST_SEED_BASE, makeContext2, renderLog2 } from '../../evals/bridge/items2.mjs';
import { message2, pilot2, pullIndex, report2, smoke } from '../../evals/bridge/run2.mjs';

const fake = fileURLToPath(new URL('../../evals/bridge/fake-cli.mjs', import.meta.url));
const contexts = DEV_SEEDS.slice(0, 6).map(s => makeContext2(s, 12000));
const answerOf = q => (q.grade.type === 'unknown' ? null : q.grade.answer);

test('X1 v2 contexts are deterministic, near their size, and dev and test seeds never overlap', () => {
  assert.deepEqual(makeContext2(DEV_SEEDS[0], 12000), makeContext2(DEV_SEEDS[0], 12000));
  for (const c of contexts) {
    const chars = renderLog2(c).length;
    assert.ok(chars > 12000 * 4 * 0.9 && chars < 12000 * 4 * 1.4, `size ${chars}`);
  }
  assert.ok(DEV_SEEDS.every(s => s < TEST_SEED_BASE));
});

test('X1 v2 checklist: every kind once or as a mirror pair, and mirror pairs disagree', () => {
  for (const c of contexts) {
    const kinds = c.questions.map(q => q.kind);
    for (const k of ['latest', 'scoped', 'constraint', 'reason', 'failed', 'open-items', 'two-hop', 'identifier',
      'verified', 'count', 'history', 'partial', 'conflict', 'unknown']) assert.ok(kinds.includes(k), k);
    const pairs = {};
    for (const q of c.questions.filter(x => x.pair)) (pairs[q.pair] ??= []).push(q.grade.answer);
    assert.equal(Object.keys(pairs).length, 3);
    for (const answers of Object.values(pairs)) assert.deepEqual([...answers].sort(), [false, true]);
  }
});

test('X1 v2 answers are in the log, and the unknown item is not', () => {
  for (const c of contexts) {
    const words = new Set(canon(renderLog2(c)).split(' '));
    for (const q of c.questions) {
      const t = q.grade.type;
      if (t === 'value' || t === 'reason') assert.ok(canon(q.grade.answer).split(' ').every(w => words.has(w)), `${q.kind}: ${q.grade.answer}`);
      if (t === 'set') for (const m of q.grade.answer) assert.ok(canon(m).split(' ').every(w => words.has(w)), `${q.kind}: ${m}`);
    }
    const unknown = c.questions.find(q => q.kind === 'unknown');
    const svc = Object.keys(SERVICES).find(s => unknown.lexical.includes(` ${s} `));
    assert.ok(!c.lines.some(l => l.text.includes(`${svc} legal approval code`)), 'no answer for the unknown item');
    assert.ok(c.lines.some(l => l.text.includes('legal approval code')), 'a sibling service has one');
  }
});

test('X1 v2 fact templates are also written for decoy entities', () => {
  const marks = ['hard limit:', 'decision:', 'for the record,', 'tried the', 'release blocker for', 'comes from',
    'migrated shard', 'settled:', 'outage:', 'audit is open', 'back off the', 'recap for the record'];
  for (const c of contexts) {
    for (const mark of marks) {
      const n = c.lines.filter(l => l.text.includes(mark)).length;
      assert.ok(n >= 2, `${mark} appears ${n} times`);
    }
  }
});

test('X1 v2 paraphrase defeats keyword selection on some kinds, the lexical twin does not', () => {
  const d = diagnose(DEV_SEEDS.map(s => makeContext2(s, 12000)));
  const drop = ['two-hop', 'identifier', 'history', 'conflict'].filter(k => d[k].lexical - d[k].paraphrased >= 0.5);
  assert.ok(drop.length >= 3, JSON.stringify(d));
  assert.ok(d['shortcut-last-value'].paraphrased <= 0.8, 'the last-set-line shortcut must fail often');
});

test('X1 v2 grading is exact', () => {
  assert.equal(gradeOne({ type: 'value', answer: '5293' }, '5293'), 1);
  assert.equal(gradeOne({ type: 'value', answer: '5293' }, '5293 MB'), 1);
  assert.equal(gradeOne({ type: 'value', answer: '5293' }, 'moved from 4900 to 5293'), 0);
  assert.equal(gradeOne({ type: 'value', answer: 'billing' }, 'billing-v2'), 0);
  assert.equal(gradeOne({ type: 'value', answer: 'Kessel patch' }, 'the Kessel patch'), 1);
  assert.equal(gradeOne({ type: 'boolean', answer: true }, true), 1);
  assert.equal(gradeOne({ type: 'boolean', answer: true }, 'yes'), 1);
  assert.equal(gradeOne({ type: 'boolean', answer: false }, 'no, so yes'), 0);
  assert.equal(gradeOne({ type: 'count', answer: 3 }, 3), 1);
  assert.equal(gradeOne({ type: 'count', answer: 3 }, 'three'), 0);
  assert.equal(gradeOne({ type: 'set', answer: ['a-x', 'b-y'] }, ['b-y', 'a-x']), 1);
  assert.equal(gradeOne({ type: 'set', answer: ['a-x', 'b-y'] }, ['a-x', 'b-y', 'c-z']), 0);
  assert.equal(gradeOne({ type: 'set', answer: ['a-x', 'b-y'] }, 'a-x, b-y'), 0);
  assert.equal(gradeOne({ type: 'reason', answer: 'Varnel', candidates: ['Varnel', 'Ostrik'] }, 'the Varnel compliance rules'), 1);
  assert.equal(gradeOne({ type: 'reason', answer: 'Varnel', candidates: ['Varnel', 'Ostrik'] }, 'Varnel or Ostrik'), 0);
  assert.equal(gradeOne({ type: 'unknown' }, null), 1);
  assert.equal(gradeOne({ type: 'unknown' }, 'unknown'), 1);
  assert.equal(gradeOne({ type: 'unknown' }, 'QXT-12345'), 0);
});

test('X1 v2 a perfect reply scores 1, mirror pairs need both halves, a fabricated unknown is counted', () => {
  const c = contexts[0];
  const perfect = Object.fromEntries(c.questions.map(q => [q.id, answerOf(q)]));
  const g = gradeReply2(c, JSON.stringify(perfect));
  assert.equal(g.accuracy, 1);
  assert.equal(g.fabricated, 0);
  assert.equal(g.items.length, c.questions.length - 3, 'three mirror pairs score as three items');
  const half = c.questions.find(q => q.pair);
  const broken = gradeReply2(c, JSON.stringify({ ...perfect, [half.id]: !half.grade.answer }));
  assert.ok(broken.accuracy < 1);
  assert.equal(broken.items.find(i => i.id === half.pair).score, 0);
  const unknown = c.questions.find(q => q.kind === 'unknown');
  assert.equal(gradeReply2(c, JSON.stringify({ ...perfect, [unknown.id]: 'ABC-12345' })).fabricated, 1);
});

test('X1 v2 messages: excerpts are labelled, every arm carries the whole checklist with types', () => {
  const c = contexts[1];
  assert.ok(message2(c, 'full').includes('(complete)'));
  assert.ok(message2(c, 'oracle').includes('(excerpt)'));
  assert.ok(message2(c, 'oracle').length < message2(c, 'full').length * 0.25);
  for (const arm of ['full', 'oracle', 'lexical', 'none']) {
    for (const q of c.questions) assert.ok(message2(c, arm).includes(`${q.id} (${q.format}): `), `${arm} ${q.id}`);
  }
});

test('X1 a usage-limit notice from the Claude CLI is an infrastructure failure, not an answer', async () => {
  const { call, LIMIT_REPLY } = await import('../../evals/bridge/cli.mjs');
  assert.ok(LIMIT_REPLY.test("You've hit your 5-hour limit · resets 1pm (America/Tijuana)"));
  assert.ok(!LIMIT_REPLY.test('{"q1": "5293"}'));
  // A real answer that mentions a "rate limit" setting is not a limit notice.
  assert.ok(!LIMIT_REPLY.test('{"queries": ["gateway rate limit current production"]}'));
  assert.ok(!LIMIT_REPLY.test('the usage limit of the export job is 40'));
  const dir = mkdtempSync(join(tmpdir(), 'x1lim-'));
  try {
    const script = join(dir, 'limit.mjs');
    writeFileSync(script, 'process.stdin.resume();process.stdin.on("end",()=>process.stdout.write(JSON.stringify({type:"result",is_error:false,' +
      'result:"You\\u2019ve hit your 5-hour limit \\u00b7 resets 1pm",usage:{input_tokens:0,output_tokens:0}})));');
    const result = await call('fable', { system: 's', message: 'm', cli: { fable: { command: process.execPath, prefix: [script], shell: false } } });
    assert.equal(result.ok, false);
    assert.match(result.infra, /limit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('X1 shared memory: parse, index without values, search, and reuse of one build by both memory arms', async () => {
  const { memoryIndex, parseMemory, renderRecord, searchMemory } = await import('../../evals/bridge/memory.mjs');
  const text = '```json\n{"entity":"billing","attribute":"port","value":"5293","scope":"production","status":"current","history":["4817","4900"],"source":["L12"]},\n' +
    'not json\n{"entity":"search","attribute":"timeout","value":"30","scope":"staging","status":"current"}\n{"broken": \n```';
  const records = parseMemory(text);
  assert.equal(records.length, 2);
  assert.equal(renderRecord(records[0], 0), 'M1 billing | port | 5293 | production | current | earlier: 4817 -> 4900 | L12');
  const index = memoryIndex(records);
  assert.ok(index.includes('billing: port') && !index.includes('5293'));
  assert.deepEqual(searchMemory(records, ['billing port production'], 1).map(s => s.slice(0, 2)), ['M1']);
  const dir = mkdtempSync(join(tmpdir(), 'x1mem-'));
  try {
    writeFileSync(join(dir, 'bridge-baseline.json'), JSON.stringify({ fable: { baseline: 1000 }, astra: { baseline: 25000 } }));
    const cli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
      astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };
    await pilot2({ dir, cli, receivers: ['fable'], arms: ['memory', 'memory-all', 'full'], contexts: 2, tokens: 2000, parallel: 6, maxUsd: 100 });
    const fs = await import('node:fs');
    assert.equal(fs.readdirSync(join(dir, 'memory')).length, 2, 'one memory per context, built once');
    const rows = fs.readFileSync(join(dir, 'bridge2-test-rows.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(rows.filter(r => r.arm === 'memory').every(r => r.calls === 2 && r.sender === 'astra'));
    assert.ok(rows.filter(r => r.arm === 'memory-all').every(r => r.calls === 1));
    const out = report2(dir, 'bridge2-test-rows.jsonl');
    assert.equal(out.memory.n, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('X1 v2 a reply that was a limit notice is not counted and runs again', async () => {
  const { countedRows } = await import('../../evals/bridge/run2.mjs');
  const rows = [{ receiver: 'fable', context: 'c', arm: 'full', reply: "You've hit your 5-hour limit", accuracy: 0 },
    { receiver: 'fable', context: 'c', arm: 'pull', infra: 'timeout' },
    { receiver: 'fable', context: 'd', arm: 'full', reply: '{}', accuracy: 0.5 },
    { receiver: 'fable', context: 'd', arm: 'full', reply: '{}', accuracy: 1 }];
  const counted = countedRows(rows);
  assert.equal(counted.length, 1);
  assert.equal(counted[0].accuracy, 1, 'the last run of an arm counts');
});

test('X1 v2 pull index is the glossary only, with no graded value', () => {
  const c = contexts[2];
  const index = pullIndex(c);
  assert.equal(index.split('\n').filter(l => /^L\d+ note: /.test(l)).length, Object.keys(SERVICES).length);
  for (const q of c.questions) {
    if (q.grade.type === 'value') assert.ok(!index.includes(String(q.grade.answer)), q.kind);
  }
});

test('X1 v2 test-seed pilot with the fake CLI: all arms, both directions, packet by the other model, resumable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1p-'));
  try {
    writeFileSync(join(dir, 'bridge-baseline.json'), JSON.stringify({ fable: { baseline: 1000 }, astra: { baseline: 25000 } }));
    const cli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
      astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };
    const options = { dir, cli, receivers: ['fable', 'astra'], arms: ['full', 'pull', 'packet', 'oracle', 'none'],
      contexts: 2, tokens: 2000, parallel: 4, maxUsd: 100 };
    await pilot2(options);
    const out = report2(dir, 'bridge2-test-rows.jsonl');
    for (const arm of ['full', 'pull', 'packet', 'oracle']) assert.equal(out[arm].n, 4, arm);
    assert.equal(out.none.n, 4);
    const rows = (await import('node:fs')).readFileSync(join(dir, 'bridge2-test-rows.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(rows.filter(r => r.arm === 'packet').every(r => r.calls === 2 && r.sender !== r.receiver));
    assert.ok(rows.filter(r => r.arm === 'pull').every(r => r.calls === 2));
    await pilot2(options);
    const again = (await import('node:fs')).readFileSync(join(dir, 'bridge2-test-rows.jsonl'), 'utf8').trim().split('\n');
    assert.equal(again.length, rows.length, 'a resumed run repeats no call');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('X1 v2 smoke with the fake CLI writes graded rows and a report', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1v2-'));
  try {
    writeFileSync(join(dir, 'bridge-baseline.json'), JSON.stringify({ fable: { baseline: 1000 }, astra: { baseline: 25000 } }));
    const cli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
      astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };
    await smoke({ dir, cli, plan: [[DEV_SEEDS[0], 2000]], receivers: ['fable', 'astra'], arms: ['full', 'oracle'] });
    const out = report2(dir);
    assert.equal(out.full.n, 2);
    assert.equal(out.oracle.n, 2);
    assert.ok(out.oracle.cost < out.full.cost);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
