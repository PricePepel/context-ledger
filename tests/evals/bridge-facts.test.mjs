// X1 v2: the generator's ground-truth fact list (context.facts) agrees with its own checklist answers
// and with the log it wrote. Synthetic data only; no test calls a model.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { CHATTER, chatterFacts, finishFacts } from '../../evals/bridge/items2-data.mjs';
import { makeContext2, renderLog2 } from '../../evals/bridge/items2.mjs';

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
      // Every number or identifier in a value appears in a line the fact cites.
      for (const token of typeof f.value === 'string' ? f.value.match(/[\w-]*\d[\w-]*/gu) ?? [] : []) {
        assert.ok(lines.some(l => l.text.includes(token)), `${c.id}: ${f.entity} ${f.attribute} ${token} not in its lines`);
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

test('X1 facts: the generated contexts are pinned, so recording facts cannot change a draw', () => {
  const h = createHash('sha256');
  for (const s of [50000, 60000, 61000]) for (const t of [12000, 48000]) {
    const c = makeContext2(s, t);
    h.update(JSON.stringify([c.id, c.project, c.task, renderLog2(c), c.questions]));
  }
  // Computed on main before the fact list existed; every saved run and memory depends on these contexts.
  assert.equal(h.digest('hex'), 'd4b7ed9bbf2283c6e0896248d049fec6b612ff1c14d7a07cb70e3f00ea7af85e');
});

test('X1 facts: every chatter template maps to all its propositions, marked unnamed', () => {
  const v = { svc: 'billing', person: 'Ada Brix', org: 'Kesax Labs', n: '42' };
  const u = { unnamed: true };
  const open = { unnamed: true, status: 'open' };
  const want = [
    [['billing', 'test suite', 'two flaky cases, both green on retry', u]],
    [['billing', 'dashboard layout', 'pairing with Ada Brix this afternoon', u]],
    [['billing', 'blockers', 'nothing blocking', u], ['Ada Brix', 'availability', 'out tomorrow', u]],
    [['billing', 'overnight errors', '42, all from one client', u]],
    [['billing', 'migration script dry run', 'needed before Thursday', open]],
    [['billing', 'runbook', 'draft by Ada Brix, reviewed with comments', u]],
    [['billing', 'memory peak in the load test', '42 MB', u]],
    [['billing', 'feature flags', 'renamed to match the new naming scheme', u]],
    [['billing', 'docs', 'still mention the old staging host, fix pending', open]],
    [['call with Kesax Labs', 'date', 'moved to next week, agenda unchanged', u]],
    [['billing', 'p95 latency', '42 ms, within budget', u]],
    [['billing', 'deploy alert', 'fires on every deploy, discussion opened', open]],
    [['offsite lunch', 'receipts', 'handled by Ada Brix', u]],
    [['billing', 'repository', 'stale branches cleaned up', u]],
  ];
  assert.equal(CHATTER.length, want.length, 'a new template needs its facts here');
  CHATTER.forEach((tpl, i) => assert.deepEqual(chatterFacts(tpl, v), want[i], tpl));
});

test('X1 facts: in a real context every filler fact line is cited, one observation per line, nothing folded but staging', () => {
  const c = makeContext2(61000, 48000);
  const unnamed = c.facts.filter(f => f.unnamed);
  for (const f of unnamed) {
    assert.equal(f.source.length, 1, `${f.entity} ${f.attribute}: one line each`);
    assert.deepEqual(f.history, []);
    // The names in a fact (its service, a person, an organisation, a cluster) are on the line it cites.
    const text = c.lines[Number(f.source[0].slice(1)) - 1].text;
    const entity = f.entity.replace(/^call with /u, '');
    if (entity !== 'offsite lunch') assert.ok(text.includes(entity), `${f.source[0]}: ${entity} not in "${text}"`);
    for (const name of String(f.value).match(/\b[A-Z][a-z]+ [A-Z][a-z]+\b|\b[A-Z][a-z]+(?=, then back)/gu) ?? []) {
      assert.ok(text.includes(name), `${f.source[0]}: ${name} not in "${text}"`);
    }
  }
  const cited = new Set(unnamed.flatMap(f => f.source));
  c.lines.forEach((line, i) => {
    const chatter = CHATTER.some(tpl => new RegExp(`^${tpl.replace(/[.*+?^$()|[\]\\]/gu, '\\$&').replace(/\{(svc|person|org|n)\}/gu, '.+')}$`, 'u').test(line.text));
    if (chatter || / cluster for a test, then back$/u.test(line.text)) assert.ok(cited.has(`L${i + 1}`), `L${i + 1} ${line.text}`);
  });
  const move = unnamed.find(f => f.attribute === 'cluster test move');
  assert.equal(move.related, 'cluster membership');
  assert.ok(c.facts.filter(f => !f.unnamed).length > 100 && c.facts.filter(f => !f.unnamed).every(f => !('unnamed' in f)));
});

test('X1 facts: folding keeps real changes and drops repeats; unfolded facts pass through unchanged', () => {
  const e = [1, 2, 3, 4, 5].map(t => ({ t }));
  const fold = (value, ev) => ({ entity: 's', attribute: 'port', value, scope: 'staging', status: 'current', history: [], fold: true, events: [ev] });
  const plain = { entity: 'x', attribute: 'role', value: 'v', scope: 'none', status: 'current', history: [], events: [e[4]] };
  const out = finishFacts([fold('A', e[0]), fold('A', e[1]), fold('B', e[2]), fold('A', e[3]), plain], e);
  assert.deepEqual(out, [
    { entity: 'x', attribute: 'role', value: 'v', scope: 'none', status: 'current', history: [], source: ['L5'] },
    { entity: 's', attribute: 'port', value: 'A', scope: 'staging', status: 'current', history: ['A', 'B'], source: ['L1', 'L2', 'L3', 'L4'] },
  ]);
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
