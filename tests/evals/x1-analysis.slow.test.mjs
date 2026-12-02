// The X1 analysis scripts in docs/x1-sync-memory-analysis/ (PR #155): regression tests for the findings
// of its review. Each test builds memories from the generator's own fact list, so the right score is
// known, and runs the script as it is run by hand. Synthetic data only; no test calls a model.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeContext2 } from '../../evals/bridge/items2.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPTS = join(ROOT, 'docs', 'x1-sync-memory-analysis');
// The 12 memories the report uses (x1paths.mjs pins the same list).
const PINNED = [
  ...[60000, 60001, 60002, 60003, 60004, 60005, 61000].map(seed => ['astra', seed]),
  ...[61000, 61001, 61002, 61003, 61004].map(seed => ['fable', seed]),
];
const contexts = new Map();
const context = seed => contexts.get(seed) ?? contexts.set(seed, makeContext2(seed, 48000)).get(seed);
const text = v => (typeof v === 'string' ? v : JSON.stringify(v));

/** A memory that holds every named fact exactly as the generator states it. */
const perfect = seed => context(seed).facts.filter(f => !f.unnamed)
  .map(({ entity, attribute, value, scope, status, history, source }) => ({ entity, attribute, value, scope, status, history: [...history], source: [...source] }));

/** A benchmark folder with the 12 memories; `change(records, writer, seed)` may return other records. */
function bench(change = records => records) {
  const dir = mkdtempSync(join(tmpdir(), 'x1-analysis-'));
  mkdirSync(join(dir, 'memory'));
  for (const [writer, seed] of PINNED) {
    writeFileSync(join(dir, 'memory', `${writer}-v2-${seed}-48000.json`), JSON.stringify({ records: change(perfect(seed), writer, seed) }));
  }
  return dir;
}

function run(script, dir, args = []) {
  return spawnSync(process.execPath, [join(SCRIPTS, script), ...args],
    { cwd: SCRIPTS, encoding: 'utf8', env: { ...process.env, X1_ROOT: ROOT, X1_BENCH: dir } });
}

/** The "Values, by writer" rows of writestage.mjs, keyed `writer named|unnamed`. */
function score(dir, args = []) {
  const result = run('writestage.mjs', dir, args);
  assert.equal(result.status, 0, result.stderr);
  const rows = {};
  for (const line of result.stdout.split('\n')) {
    const cells = line.split('|').map(c => c.trim());
    if (!['astra', 'fable'].includes(cells[1]) || !['named', 'unnamed'].includes(cells[2])) continue;
    const [, writer, kind, memories, count, kept, history, stale, other, missing, mix, conflict] = cells;
    rows[`${writer} ${kind}`] = { memories: Number(memories), count: Number(count), kept: parseFloat(kept), history: parseFloat(history),
      stale: parseFloat(stale), other: parseFloat(other), missing: parseFloat(missing), mix: Number(mix), conflict: Number(conflict) };
  }
  assert.ok(rows['astra named'] && rows['fable named'], result.stdout.slice(0, 400));
  return rows;
}

const withBench = (change, body) => {
  const dir = bench(change);
  try { return body(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test('X1 analysis: a memory that holds every named fact scores 100% kept, and the controls fail it', () => {
  withBench(undefined, dir => {
    const plain = score(dir);
    for (const writer of ['astra', 'fable']) {
      const row = plain[`${writer} named`];
      assert.equal(row.kept, 100, `${writer}: ${JSON.stringify(row)}`);
      assert.equal(row.stale + row.other + row.missing, 0);
    }
    assert.equal(plain['astra named'].memories, 7);
    assert.equal(plain['fable named'].memories, 5);

    // Review round 1: a stale memory must score stale, not kept.
    const stale = score(dir, ['--control', 'stale']);
    for (const writer of ['astra', 'fable']) {
      assert.ok(stale[`${writer} named`].count > 100, 'the stale control scores the facts that have a history');
      assert.equal(stale[`${writer} named`].stale, 100, JSON.stringify(stale[`${writer} named`]));
      assert.equal(stale[`${writer} named`].kept, 0);
    }
    // Wrong values and wrong lines must not score kept.
    const rotate = score(dir, ['--control', 'rotate']);
    const wrong = score(dir, ['--control', 'wrong-context']);
    for (const writer of ['astra', 'fable']) {
      assert.ok(rotate[`${writer} named`].kept < 10, `rotate ${writer}: ${rotate[`${writer} named`].kept}`);
      assert.ok(wrong[`${writer} named`].kept < 5, `wrong context ${writer}: ${wrong[`${writer} named`].kept}`);
    }
  });
});

test('X1 analysis round 1: a fact is not matched to a record by name alone', () => {
  // The right entity, attribute and value, but no cited line: nothing links the record to the fact.
  withBench(records => records.map(r => ({ ...r, source: [] })), dir => {
    const rows = score(dir);
    for (const writer of ['astra', 'fable']) {
      assert.equal(rows[`${writer} named`].kept, 0);
      assert.equal(rows[`${writer} named`].missing, 100);
    }
  });
});

test('X1 analysis round 1: a live record with an older value is counted, not hidden by the kept one', () => {
  const before = withBench(undefined, dir => score(dir)['astra named'].conflict);
  const after = withBench((records, writer, seed) => {
    if (writer !== 'astra' || seed !== 60000) return records;
    const fact = records.find(r => r.history.some(h => text(h) !== text(r.value)));
    const old = [...fact.history].reverse().find(h => text(h) !== text(fact.value));
    return [...records, { ...fact, attribute: `${fact.attribute} (old copy)`, value: old, history: [] }];
  }, dir => score(dir)['astra named']);
  assert.equal(after.kept, 100, 'the fact itself is still kept');
  assert.ok(after.conflict > before, `older value also live: ${before} before, ${after.conflict} after`);
});

test('X1 analysis round 1: only the 12 pinned memories are read, and a missing one is an error', () => {
  withBench(undefined, dir => {
    // A later memory with another name pattern used to be parsed as seed NaN and scored against a wrong context.
    writeFileSync(join(dir, 'memory', 'fable-broad-v2-61000-48000.json'), JSON.stringify({ records: [] }));
    writeFileSync(join(dir, 'memory', 'astra-v2-69999-48000.json'), JSON.stringify({ records: [] }));
    const rows = score(dir);
    assert.equal(rows['astra named'].memories, 7);
    assert.equal(rows['fable named'].memories, 5);
    assert.equal(rows['fable named'].kept, 100);
    for (const script of ['coverage.mjs', 'uncited.mjs', 'formats.mjs']) {
      const result = run(script, dir);
      assert.equal(result.status, 0, `${script}: ${result.stderr}`);
    }
    assert.match(run('formats.mjs', dir).stdout, /^12 memories, /u);

    rmSync(join(dir, 'memory', 'fable-v2-61004-48000.json'));
    const missing = run('writestage.mjs', dir);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Missing memory fable-v2-61004-48000\.json/u);
  });
});

test('X1 analysis round 1: the reader test makes no call without --run', () => {
  withBench(undefined, dir => {
    const rows = join(dir, 'rows.jsonl');
    const result = run('formats_reader.mjs', dir, [rows]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Nothing run\. Add --run/u);
    assert.equal(existsSync(rows), false, 'no row was written');
    // --dry-run prints the payload sizes and still calls nothing.
    const dry = run('formats_reader.mjs', dir, [rows, '--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /fable v2-60000-48000 blocks \d+ chars/u);
    assert.equal(existsSync(rows), false);
  });
});

test('X1 analysis round 2: a stale main record is stale even when another record mentions the latest value', () => {
  // The setting's own record holds the previous value; an outage note citing one of its lines mentions the latest.
  const rows = withBench((records, writer, seed) => {
    if (writer !== 'fable' || seed !== 61000) return records;
    const fact = records.find(r => r.history.some(h => text(h) !== text(r.value)));
    const old = [...fact.history].reverse().find(h => text(h) !== text(fact.value));
    const note = { entity: fact.entity, attribute: 'outage', value: `down for forty minutes; the last change before it set the ${fact.attribute} to ${fact.value}`,
      scope: 'none', status: 'closed', history: [], source: [fact.source[0], 'L1'] };
    return [...records.map(r => (r === fact ? { ...r, value: old, history: [] } : r)), note];
  }, dir => score(dir)['fable named']);
  assert.ok(rows.stale > 0, `the stale record must be counted: ${JSON.stringify(rows)}`);
  assert.ok(rows.kept < 100);
});

test('X1 analysis round 3: the stale control changes only the main record of a fact', () => {
  const changed = dir => {
    const result = run('writestage.mjs', dir, ['--control', 'stale']);
    assert.equal(result.status, 0, result.stderr);
    return Number(/Stale control: (\d+) records changed/u.exec(result.stdout)?.[1]);
  };
  const plain = withBench(undefined, changed);
  assert.ok(plain > 100, `records changed: ${plain}`);
  // A note that cites one of a setting's lines and mentions its latest value is linked to the fact but is not
  // its main record: the control must leave it alone, and the fact must still score stale.
  withBench((records, writer, seed) => {
    if (writer !== 'fable' || seed !== 61000) return records;
    const fact = records.find(r => r.source.length > 1 && r.history.some(h => text(h) !== text(r.value)));
    return [...records, { entity: fact.entity, attribute: 'outage', value: `the last change before it set the ${fact.attribute} to ${fact.value}`,
      scope: 'none', status: 'closed', history: [], source: [fact.source[0], 'L1'] }];
  }, dir => {
    assert.equal(changed(dir), plain, 'the note is not rewritten');
    assert.equal(score(dir, ['--control', 'stale'])['fable named'].stale, 100);
  });
});

test('X1 analysis round 3: one renderer writes the entity blocks for the size count and the reader test', async () => {
  const { entityBlocks } = await import('../../docs/x1-sync-memory-analysis/blocks.mjs');
  const records = [
    { entity: 'profile', attribute: 'port', value: '4305', scope: 'production', status: 'current', history: ['8839', '3431'], source: ['L115', 'L313'] },
    { entity: 'profile', attribute: 'port', value: 7054, scope: 'production', status: 'proposed', history: [], source: ['L1106'] },
    { entity: 'ledger', attribute: 'cluster', value: null, history: [], source: [] },
  ];
  assert.equal(entityBlocks(records, true),
    '## profile\n- port: 4305 (production) [was 8839 -> 3431] {L115,L313}\n- port: 7054 (production, proposed) {L1106}\n## ledger\n- cluster: ');
  assert.equal(entityBlocks(records, false),
    '## profile\n- port: 4305 (production) [was 8839 -> 3431]\n- port: 7054 (production, proposed)\n## ledger\n- cluster: ');
  for (const script of ['formats.mjs', 'formats_reader.mjs']) {
    const source = readFileSync(join(SCRIPTS, script), 'utf8');
    assert.match(source, /import \{ entityBlocks \} from '\.\/blocks\.mjs';/u, `${script} uses the shared renderer`);
    assert.match(source, /=> entityBlocks\(rs, true\)/u, `${script} renders the blocks with sources through it`);
    assert.match(source, /=> entityBlocks\(rs, false\)/u, `${script} renders the blocks without sources through it`);
  }
});
