// X1 v3: held-out questions and the broad-brief runner (docs/evals.md, "X1 v3"). Synthetic data and the
// fake CLI only; no test calls a model.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WRITER_BROAD, heldOut } from '../../evals/bridge/heldout3.mjs';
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
      assert.ok(q.earlier > 0, 'the kind repeats, so "most recent" matters');
    }
  }
  assert.deepEqual(heldOut(makeContext2(61000, 48000)), heldOut(makeContext2(61000, 48000)), 'deterministic');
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

test('X1 v3: the runner builds the broad memory once, reuses the named one, grades both, resumes and reports', async () => {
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
    assert.match(String((await run3({ ...options, seeds: [61001], maxUsd: 0 })).stopped), /Spend cap/u);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
