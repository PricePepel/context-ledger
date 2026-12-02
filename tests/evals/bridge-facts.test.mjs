// X1 v2: the generator's ground-truth fact list (context.facts) agrees with its own checklist answers
// and with the log it wrote. Synthetic data only; no test calls a model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeContext2 } from '../../evals/bridge/items2.mjs';

const SEEDS = [60000, 60001, 60002, 61000, 61001, 61002, 50000];
const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every(x => b.includes(x));

test('X1 facts: every fact cites real lines, and numbers and identifiers appear in the lines it cites', () => {
  for (const seed of SEEDS) {
    const c = makeContext2(seed, 12000);
    assert.ok(c.facts.length > 60, `${c.id}: ${c.facts.length} facts`);
    for (const f of c.facts) {
      assert.ok(f.source.length > 0, `${c.id} ${f.entity} ${f.attribute}`);
      const lines = f.source.map(s => c.lines[Number(s.slice(1)) - 1]);
      assert.ok(lines.every(Boolean), `${c.id}: a source points past the log`);
      if (typeof f.value === 'string' && /\d/u.test(f.value)) {
        assert.ok(lines.some(l => l.text.includes(f.value)), `${c.id}: ${f.entity} ${f.attribute} ${f.value} not in its lines`);
      }
      for (const key of ['entity', 'attribute', 'scope', 'status', 'history']) assert.ok(key in f, key);
    }
  }
});

test('X1 facts: each checklist answer is the matching fact, rollbacks and scopes included', () => {
  for (const seed of SEEDS) {
    const c = makeContext2(seed, 12000);
    const current = c.facts.filter(f => f.status === 'current');
    for (const q of c.questions) {
      const want = q.grade.answer;
      const label = `${c.id} ${q.id} ${q.kind}`;
      switch (q.kind) {
        case 'latest': case 'scoped': {
          const hits = current.filter(f => f.scope === 'production' && f.value === want);
          assert.equal(hits.length, 1, label);
          const rivals = current.filter(f => f.scope === 'production' && f.entity === hits[0].entity && f.attribute === hits[0].attribute);
          assert.equal(rivals.length, 1, `${label}: one current production value`);
          break;
        }
        case 'history': assert.ok(c.facts.some(f => f.attribute.endsWith('at the outage') && f.value === want), label); break;
        case 'failed': assert.ok(c.facts.some(f => f.status === 'failed' && f.value === want), label); break;
        case 'reason': assert.ok(c.facts.some(f => f.attribute === 'decision reason' && f.value === `the ${want} compliance rules`), label); break;
        case 'two-hop': case 'conflict': assert.ok(current.some(f => f.value === want), label); break;
        case 'identifier': assert.ok(c.facts.some(f => f.attribute === 'issue' && f.entity === want), label); break;
        case 'open-items': {
          const open = c.facts.filter(f => f.attribute === 'release blocker' && f.entity === c.project && f.status === 'open');
          assert.ok(same(open.map(f => f.value), want), label);
          break;
        }
        case 'partial': assert.ok(c.facts.some(f => f.attribute === 'pending shards' && same(f.value, want)), label); break;
        case 'count': assert.ok(c.facts.some(f => f.attribute === 'members' && f.value.length === want), label); break;
        default: break;   // yes/no pairs and the unknown item have no single value
      }
    }
  }
});

test('X1 facts: the line types WRITER_SYSTEM does not name are listed too, marked unnamed', () => {
  const c = makeContext2(61000, 48000);
  const kinds = new Set(c.facts.filter(f => f.unnamed).map(f => f.attribute));
  for (const want of ['availability', 'overnight errors', 'migration script dry run', 'memory peak in the load test (MB)',
    'date', 'p95 latency (ms)', 'cluster test move']) assert.ok(kinds.has(want), want);
  for (const f of c.facts.filter(x => x.unnamed)) {
    assert.ok(!f.history.includes(f.value) || f.history.at(-1) !== f.value, `${f.entity} ${f.attribute}: a repeat is not a change`);
    assert.equal(new Set(f.history.map((h, i) => `${i}:${h}:${f.history[i - 1]}`)).size, f.history.length);
  }
  const named = c.facts.filter(f => !f.unnamed);
  assert.ok(named.length > 100 && named.every(f => !('unnamed' in f)), 'checklist families stay unmarked');
});

test('X1 facts: a latest value that was rolled back keeps the rolled-back value out of the current one', () => {
  let rollbacks = 0;
  for (let seed = 60000; seed < 60030; seed += 1) {
    const c = makeContext2(seed, 12000);
    for (const q of c.questions.filter(x => x.kind === 'latest')) {
      const f = c.facts.find(x => x.status === 'current' && x.scope === 'production' && x.value === q.grade.answer);
      const rolled = f.source.some(s => c.lines[Number(s.slice(1)) - 1].text.startsWith('rolled back'));
      if (rolled) {
        rollbacks += 1;
        assert.equal(f.history.at(-1) !== f.value, true, `${c.id}: history ends with the value that was undone`);
      }
    }
  }
  assert.ok(rollbacks > 5, `rollbacks seen: ${rollbacks}`);
});
