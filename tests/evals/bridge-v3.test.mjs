// X1 v3: held-out questions and the broad-brief runner (docs/evals.md, "X1 v3"). Synthetic data and the
// fake CLI only; no test calls a model.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { KINDS, WRITER_BROAD, heldOut } from '../../evals/bridge/heldout3.mjs';
import { SERVICES, makeContext2 } from '../../evals/bridge/items2.mjs';
import { WRITER_SYSTEM } from '../../evals/bridge/memory.mjs';
import { message3, report3, run3 } from '../../evals/bridge/run3.mjs';

const fake = fileURLToPath(new URL('../../evals/bridge/fake-cli.mjs', import.meta.url));
const fakeCli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
  astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };

test('X1 v3: held-out questions ask, by role, for the most recent observation of an unnamed kind', () => {
  for (const seed of [61000, 61001, 61002, 60000]) {
    const c = makeContext2(seed, 48000);
    const { questions, missing } = heldOut(c);
    assert.deepEqual(missing, []);
    assert.deepEqual(questions.map(q => q.id), ['h1', 'h2', 'h3']);
    for (const q of questions) {
      assert.ok(q.question.includes(SERVICES[q.service]) && !q.question.includes(` ${q.service} `), `${q.id} names the service by role`);
      const line = Number(q.source[0].slice(1));
      assert.ok(c.lines[line - 1].text.includes(q.grade.answer), `${c.id} ${q.id}: the answer is on its line`);
      const kindWord = { 'held-latency': 'p95 latency', 'held-memory': 'memory use peaked', 'held-runbook': 'runbook' }[q.kind];
      const later = c.lines.slice(line).some(l => l.text.includes(q.service) && l.text.includes(kindWord));
      assert.equal(later, false, `${c.id} ${q.id}: no later observation of the same kind for the service`);
      // "Most recent" matters only if an earlier observation would give a different answer.
      const k = KINDS.find(x => x.id === q.id);
      const earlier = c.facts.filter(f => f.entity === q.service && f.attribute === k.attribute && f.source[0] !== q.source[0]);
      assert.equal(earlier.length, q.earlier);
      assert.ok(earlier.some(f => k.answer(f.value) !== q.grade.answer), `${c.id} ${q.id}: an earlier observation differs`);
    }
  }
  assert.deepEqual(heldOut(makeContext2(61000, 48000)), heldOut(makeContext2(61000, 48000)), 'deterministic');
});

test('X1 v3: each held-out kind keeps its id when another kind is missing', () => {
  const c = makeContext2(61000, 48000);
  const without = { ...c, facts: c.facts.filter(f => f.attribute !== 'p95 latency') };
  const { questions, missing } = heldOut(without);
  assert.deepEqual(missing, ['held-latency']);
  assert.deepEqual(questions.map(q => [q.id, q.kind]), [['h2', 'held-memory'], ['h3', 'held-runbook']]);
});

test('X1 v3: the broad brief names no checklist category; the named brief does', () => {
  for (const word of ['freeze', 'blocker', 'vendor', 'ticket', 'cluster', 'outage', 'verified fix', 'disagreement']) {
    assert.ok(!WRITER_BROAD.toLowerCase().includes(word), `broad brief mentions ${word}`);
  }
  assert.ok(WRITER_SYSTEM.includes('release blockers') && WRITER_SYSTEM.includes('cluster membership'));
});

test('X1 v3: the reader sees every record and the held-out questions after the checklist', () => {
  const c = makeContext2(61000, 12000);
  const memory = { records: [{ entity: 'e', attribute: 'a', value: 'v' }, { entity: 'f', attribute: 'b', value: 'w' }] };
  const held = heldOut(c).questions;
  const text = message3(c, memory, held);
  assert.ok(text.includes('M1 e | a | v') && text.includes('M2 f | b | w'));
  assert.ok(text.indexOf('q1 (') < text.indexOf('h1 ('), 'held-out questions come last');
});

test('X1 v3: the runner builds each brief\'s memory once, grades both, resumes without a repeat call, and reports', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1v3-'));
  try {
    writeFileSync(join(dir, 'bridge-baseline.json'), JSON.stringify({ fable: { baseline: 1000 }, astra: { baseline: 25000 } }));
    const options = { dir, cli: fakeCli, seeds: [61000], tokens: 12000, maxUsd: 50 };
    const first = await run3(options);
    assert.equal(first.stopped, null);
    const rows = readFileSync(join(dir, 'bridge3-rows.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(rows.map(r => r.brief), ['named', 'broad']);
    for (const r of rows) {
      assert.ok(typeof r.accuracy === 'number' && typeof r.heldOut === 'number', r.brief);
      assert.deepEqual(Object.keys(r.heldScores), ['h1', 'h2', 'h3']);
      assert.ok(r.builtMemory && r.charged > r.readCost, `${r.brief} built its memory and is charged for it`);
    }
    assert.ok(existsSync(join(dir, 'memory', 'fable-v2-61000-12000.json')) && existsSync(join(dir, 'memory', 'fable-broad-v2-61000-12000.json')));
    await run3(options);
    assert.equal(readFileSync(join(dir, 'bridge3-rows.jsonl'), 'utf8').trim().split('\n').length, 2, 'a resume repeats no call');
    const out = report3(dir);
    assert.equal(out.named.contexts, 1);
    assert.equal(out.pass.pairs, 1);
    assert.equal(out.pass.passes, false, 'one context cannot pass a three-context rule');
    assert.ok(out.named.memoryTokens > 0 && out.named.messageTokens > out.named.memoryTokens, 'memory measured apart from the message');
    assert.match(String((await run3({ ...options, seeds: [61001], maxUsd: 0 })).stopped), /Spend cap/u);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 v3: a read that hits the usage limit after a build is charged, not graded, stops the run, and resumes without a second build', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1v3-limit-'));
  try {
    writeFileSync(join(dir, 'bridge-baseline.json'), JSON.stringify({ fable: { baseline: 1000 }, astra: { baseline: 25000 } }));
    const flag = join(dir, 'limit-on');
    writeFileSync(flag, '');
    const cli = { ...fakeCli, astra: { ...fakeCli.astra, prefix: [fake, 'codex', '--limit-file', flag] } };
    const options = { dir, cli, seeds: [61000], briefs: ['broad'], tokens: 12000, maxUsd: 50 };
    const first = await run3(options);
    const rowsOf = () => readFileSync(join(dir, 'bridge3-rows.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const [limited] = rowsOf();
    assert.match(String(first.stopped), /usage limit/u);
    assert.match(limited.infra, /^infra: /u);
    assert.equal(limited.accuracy, undefined, 'an infra row is never graded');
    assert.ok(limited.builtMemory && limited.charged > limited.buildCost, 'charged for the build and the limited read');
    rmSync(flag);
    const second = await run3(options);
    assert.equal(second.stopped, null);
    const rows = rowsOf();
    assert.equal(rows.length, 2);
    assert.equal(rows.filter(r => r.builtMemory).length, 1, 'the resume reuses the saved memory');
    assert.equal(typeof rows[1].accuracy, 'number');
    assert.ok(Math.abs(second.spent - rows.reduce((s, r) => s + r.charged, 0)) < 1e-9, 'spend counts each row once');
    assert.ok(Math.abs(rows[1].charged - rows[1].readCost) < 1e-9, 'no second build charge');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('X1 v3: the pass rule needs 3 pairs, 2 held-out wins, and broad no more than 0.05 below named; infra and superseded rows are ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1v3-report-'));
  const row = (context, brief, accuracy, heldOut, more = {}) =>
    ({ context, brief, accuracy, heldOut, records: 10, memoryTokens: 100, messageTokens: 200, buildCost: 1, ...more });
  const write = rows => writeFileSync(join(dir, 'bridge3-rows.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  // Named scores 1.00 everywhere, held-out 0; broad gets the given checklist and held-out per context.
  const set = broad => broad.flatMap(([acc, held], i) => [row(`c${i}`, 'named', 1, 0), row(`c${i}`, 'broad', acc, held)]);
  try {
    write(set([[0.95, 1], [0.95, 1], [1, 0]]));
    let p = report3(dir).pass;
    assert.deepEqual(p, { pairs: 3, heldWins: 2, checklistNotLowerBy005: true, passes: true }, 'exactly 0.05 lower and exactly 2 wins pass');
    write(set([[0.94, 1], [1, 1], [1, 1]]));
    p = report3(dir).pass;
    assert.equal(p.checklistNotLowerBy005, false);
    assert.equal(p.passes, false, '0.06 lower fails');
    write(set([[1, 1], [1, 0], [1, 0]]));
    assert.equal(report3(dir).pass.passes, false, '1 win of 3 fails');
    write(set([[1, 1], [1, 1]]));
    assert.equal(report3(dir).pass.passes, false, '2 pairs cannot pass');
    // An infra row and an older broad row that a later one superseded change nothing.
    write([...set([[0.5, 0], [1, 1], [1, 1]]).slice(1, 2), row('c0', 'broad', 0.2, 0, { infra: 'infra: x' }),
      ...set([[1, 1], [1, 1], [1, 1]])]);
    p = report3(dir).pass;
    assert.deepEqual(p, { pairs: 3, heldWins: 3, checklistNotLowerBy005: true, passes: true });
    assert.equal(report3(dir).broad.contexts, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
