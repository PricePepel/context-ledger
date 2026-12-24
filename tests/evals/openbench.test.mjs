// O1 scoring, grading and export with a fake X1 module (synthetic data only; docs/evals.md, O1).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportCommit, exportContexts } from '../../evals/openbench/export.mjs';
import { checkX1, current, explore, fingerprint, gradeRows, parseRows, summaryObject, tables } from '../../evals/openbench/grade.mjs';
import { ARM_ORDER, COMPARISONS, CONTROLS, EXPLORATORY, asReply, coerce, compare, pairedInterval, summarize, wellFormed, word } from '../../evals/openbench/score.mjs';

test('coerce: booleans need a leading true/yes or false/no', () => {
  assert.equal(coerce('boolean', 'True.'), true);
  assert.equal(coerce('boolean', ' yes, it is allowed'), true);
  assert.equal(coerce('boolean', 'false'), false);
  assert.equal(coerce('boolean', 'No'), false);
  assert.equal(coerce('boolean', 'It is not allowed'), 'It is not allowed', 'no guess from the middle of a sentence');
  assert.equal(coerce('boolean', 'Nothing says so'), 'Nothing says so', '"no" must be a whole word');
});

test('coerce: integers are digits alone', () => {
  assert.equal(coerce('integer', '4.'), 4);
  assert.equal(coerce('integer', ' 12 '), 12);
  assert.equal(coerce('integer', '4 services'), '4 services');
  assert.equal(coerce('integer', '-3'), '-3');
  assert.equal(coerce('integer', '4.5'), '4.5');
});

test('coerce: lists split on commas, semicolons and lines, or parse as JSON', () => {
  assert.deepEqual(coerce('list', '3, 7, 12.'), ['3', '7', '12']);
  assert.deepEqual(coerce('list', '["shard 3", 7]'), ['shard 3', '7']);
  assert.deepEqual(coerce('list', '[3; 7]'), ['3', '7']);
  assert.deepEqual(coerce('list', 'docs review\nload test'), ['docs review', 'load test']);
  assert.deepEqual(coerce('list', ''), []);
});

test('coerce: value or null, and plain values lose quotes and a full stop only', () => {
  assert.equal(coerce('value or null', 'null'), null);
  assert.equal(coerce('value or null', 'Unknown.'), null);
  assert.equal(coerce('value or null', ''), null);
  assert.equal(coerce('value or null', 'AC-4471'), 'AC-4471');
  assert.equal(coerce('value', '"Kessel patch".'), 'Kessel patch');
  assert.equal(coerce('value', '"Kessel patch."'), 'Kessel patch');
  assert.equal(coerce('value', 'v2.1'), 'v2.1', 'a full stop inside a value stays');
  assert.equal(coerce('value', 'M15 profile | port | 4305'), 'M15 profile | port | 4305', 'a copied record line stays as it is');
  assert.equal(coerce('value', undefined), '');
  assert.throws(() => coerce('number', '1'), /unknown answer format/);
});

test('wellFormed follows the type', () => {
  assert.equal(wellFormed('boolean', true), true);
  assert.equal(wellFormed('boolean', 'maybe'), false);
  assert.equal(wellFormed('integer', 3), true);
  assert.equal(wellFormed('integer', '3 things'), false);
  assert.equal(wellFormed('list', []), false);
  assert.equal(wellFormed('value or null', null), true);
  assert.equal(wellFormed('value', ''), false);
});

test('asReply gives every question id, missing replies included', () => {
  const qs = [{ id: 'q1', format: 'integer' }, { id: 'q2', format: 'value or null' }];
  assert.deepEqual(JSON.parse(asReply(qs, { q1: '5' })), { q1: 5, q2: null });
  assert.deepEqual(JSON.parse(asReply(qs, undefined)), { q1: '', q2: null });
});

test('pairedInterval is the t interval of the differences', () => {
  const i = pairedInterval([0.1, 0.2, 0.3]);
  assert.equal(i.n, 3);
  assert.ok(Math.abs(i.mean - 0.2) < 1e-12);
  const half = 4.303 * 0.1 / Math.sqrt(3);
  assert.ok(Math.abs(i.low - (0.2 - half)) < 1e-9 && Math.abs(i.high - (0.2 + half)) < 1e-9);
  assert.equal(pairedInterval([]), null);
  assert.equal(pairedInterval([0.5]).low, -Infinity);
  assert.throws(() => pairedInterval(new Array(23).fill(0)), /t table/);
});

test('word: beats, loses, matches inside ±0.10, else inconclusive', () => {
  assert.equal(word({ n: 11, low: 0.01, high: 0.3 }), 'beats');
  assert.equal(word({ n: 11, low: -0.3, high: -0.01 }), 'loses');
  assert.equal(word({ n: 11, low: -0.10, high: 0.10 }), 'matches');
  assert.equal(word({ n: 11, low: -0.11, high: 0.05 }), 'inconclusive');
  assert.equal(word({ n: 11, low: 0, high: 0 }), 'matches', 'identical arms match');
  assert.equal(word({ n: 1, low: -Infinity, high: Infinity }), 'no verdict');
  assert.equal(word({ n: 2, low: 0.2, high: 0.4 }, 11), 'provisional', 'a partial run claims nothing');
  assert.equal(word({ n: 11, low: 0.2, high: 0.4 }, 11), 'beats');
  assert.equal(word(null), 'no verdict');
});

// A fake X1: each context has two questions; the grader is exact on the coerced object.
const fakeX1 = {
  makeContext2: seed => ({ id: `v2-${seed}-48000`, questions: [{ id: 'q1', kind: 'latest' }, { id: 'q2', kind: 'unknown' }] }),
  gradeReply2: (context, reply) => {
    const parsed = JSON.parse(reply);
    const right = parsed.q1 === 4305 ? 1 : 0;
    return { accuracy: right, fabricated: parsed.q2 === null ? 0 : 1,
      items: [{ id: 'q1', kind: 'latest', score: right }, { id: 'q2', kind: 'unknown', score: parsed.q2 === null ? 1 : 0 }] };
  },
  loadMemory: (dir, writer, id) => (id === 'v2-404-48000' ? null : { records: [{ entity: 'svc' }, { entity: 'db' }] }),
  renderRecord: (r, i) => `M${i + 1} ${r.entity}`,
  DIR: 'unused',
};
const QS = [{ id: 'q1', kind: 'latest', format: 'integer', question: 'Port?' }, { id: 'q2', kind: 'unknown', format: 'value or null', question: 'Code?' }];
const inputs = { contexts: [1, 2, 3].map(seed => ({ key: `astra-v2-${seed}-48000`, seed, writer: 'astra', dev: false, questions: QS }))
  .concat([{ key: 'astra-v2-9-48000', seed: 9, writer: 'astra', dev: true, questions: QS }]) };
const row = (seed, arm, q1, extra = {}) => ({ key: `astra-v2-${seed}-48000`, context: `v2-${seed}-48000`, writer: 'astra', arm,
  replies: { q1, q2: 'null' }, buildMs: 1000, answerMs: 50, peakGiB: 10, kvMiB: 200, memoryTokens: 5800, ...extra });

test('gradeRows grades test rows, keeps dev rows apart and lists failed rows', () => {
  const rows = [row(1, 'text3', '4305'), row(2, 'text3', '4305.'), row(3, 'text3', 'port 4305'), row(9, 'text3', '4305'),
    { key: 'astra-v2-1-48000', context: 'v2-1-48000', arm: 'bridge', error: 'RuntimeError: boom' }];
  const { graded, errors } = gradeRows(fakeX1, inputs, rows);
  assert.deepEqual(graded.map(g => g.accuracy), [1, 1, 0]);
  assert.deepEqual(errors, [{ key: 'astra-v2-1-48000', arm: 'bridge', error: 'RuntimeError: boom' }]);
  assert.equal(graded[2].parseRate, 0.5, 'the port answer is not a bare integer');
  assert.deepEqual(gradeRows(fakeX1, inputs, rows, { dev: true }).graded.map(g => g.key), ['astra-v2-9-48000']);
});

test('dev grading reports parse rates and never calls the answer-key grader', () => {
  const blind = { ...fakeX1, gradeReply2: () => { throw new Error('grader called for the dev context'); },
    makeContext2: () => { throw new Error('answer key built for the dev context'); } };
  const { graded } = gradeRows(blind, inputs, [row(9, 'text3', '4305'), row(9, 'team', 'port 4305')], { dev: true });
  assert.deepEqual(graded.map(g => [g.arm, g.parseRate, g.accuracy]), [['text3', 1, undefined], ['team', 0.5, undefined]]);
  const md = tables(summarize(graded), []);
  assert.match(md, /\| `text3` \| 1 \| — \| — \| 1\.00 \|/);
});

test('current keeps one outcome per (context, arm) for this input', () => {
  const ok = { key: 'k', arm: 'a', inputs: 'f1', replies: { q1: '1' } };
  const failed = { key: 'k', arm: 'a', inputs: 'f1', error: 'boom' };
  const other = { key: 'k', arm: 'b', inputs: 'f0', replies: {} };
  assert.deepEqual(current([failed, ok, { ...failed }], 'f1'), { rows: [ok], stale: 0 }, 'a later failure does not hide a success');
  assert.deepEqual(current([failed], 'f1').rows, [failed]);
  assert.deepEqual(current([ok, other], 'f1'), { rows: [ok], stale: 1 });
  assert.equal(fingerprint(Buffer.from('abc')), 'ba7816bf8f01cfea', 'the first 16 hex of SHA-256, as latent_bench.run');
});

test('gradeRows refuses a row whose context does not match its seed', () => {
  const bad = { ...row(1, 'text3', '4305'), context: 'v2-2-48000' };
  assert.throws(() => gradeRows(fakeX1, inputs, [bad]), /seed gives v2-1-48000/);
});

test('summarize and compare: per arm, per kind and paired over shared contexts', () => {
  const rows = [1, 2, 3].flatMap(s => [row(s, 'text3', '4305'), row(s, 'team', '4305', { buildMs: 900, answerMs: 20 }), row(s, 'none3', 'no idea')]);
  rows.push(row(1, 'bridge', '4305'));
  const { graded } = gradeRows(fakeX1, inputs, rows);
  const summary = summarize(graded);
  assert.equal(summary.text3.accuracy, 1);
  assert.equal(summary.none3.accuracy, 0);
  assert.deepEqual(summary.team.byKind, { latest: { accuracy: 1, n: 3 } }, 'the unknown item is not an accuracy kind');
  assert.equal(summary.team.answerMs, 20);
  const byName = Object.fromEntries(compare(graded, [...COMPARISONS, ...EXPLORATORY], 3).map(c => [`${c.arm}-${c.against}`, c]));
  assert.equal(byName['team-text3'].word, 'matches');
  assert.equal(byName['text3-none3'].word, 'beats');
  assert.equal(byName['bridge-text3'].interval.n, 1, 'only the context both arms ran');
  assert.deepEqual(byName['bridge-text3'].missing, ['astra-v2-2-48000', 'astra-v2-3-48000']);
  assert.equal(byName['bridge-text3'].word, 'no verdict');
  assert.equal(compare(graded)[0].word, 'provisional', 'three contexts are fewer than the eleven a word needs');
  assert.ok(!COMPARISONS.some(([a, b]) => b.startsWith('none') && a.startsWith('text')), 'floors are exploratory');
  const md = tables(summary, compare(graded, COMPARISONS, 3), compare(graded, EXPLORATORY, 3));
  assert.equal(explore(graded).length, EXPLORATORY.length);
  assert.ok(explore(graded).every(c => !('word' in c) && 'interval' in c), 'summary.json gets no reading word for exploratory rows');
  assert.match(md, /\| `team` \| 3 \| 1\.00 \| 0\.00 \| 1\.00 \| 0\.9 \| 20 \| 10\.00 \| — \| 200 \| 5800 \|/);
  assert.match(md, /\| `team` − `text3` \| 3 \| 0\.00 \| 0\.00 to 0\.00 \| matches \|/);
  const explored = md.slice(md.indexOf('Exploratory'));
  assert.ok(md.indexOf('Exploratory') > md.indexOf('`team` − `text3`'), 'exploratory rows come after the fixed ones');
  assert.match(explored, /\| `text3` − `none3` \|/);
  assert.match(explored, /\| Comparison \| Contexts \| Mean difference \| 95% interval \|\r?\n/, 'no Reading column');
  assert.doesNotMatch(explored, /beats|loses|matches|inconclusive|provisional/, 'no reading word for exploratory rows');
  assert.match(md, /\| latest \(3\) \|/);
});

test('O1b: the summary file holds aggregates, no reading word on exploratory rows and no reply text', () => {
  const graded = [1, 2, 3].flatMap(seed => ['text15', 'chunk15', 'bridge', 'none15'].map((arm, i) => ({
    key: `astra-v2-${seed}`, writer: 'astra', arm, accuracy: [0.4, 0.3, 0.1, 0][i], fabricated: 0, parseRate: 1, items: [], replies: { q1: 'secret' } })));
  const out = summaryObject({ x1Commit: 'c', inputs: 'i', graded, errors: [{ key: 'k', arm: 'text3', error: 'secret' }] });
  assert.ok(out.exploratory.length > 0 && out.exploratory.every(c => !('word' in c)), 'exploratory rows get no reading word');
  assert.ok(out.comparisons.every(c => 'word' in c));
  assert.deepEqual(out.comparisons.slice(COMPARISONS.length).map(c => [c.arm, c.against]), [['chunk15', 'text15'], ['bridge', 'chunk15']],
    'a control comparison appears only when both its arms ran');
  assert.deepEqual(out.failed, [{ key: 'k', arm: 'text3' }]);
  assert.ok(!JSON.stringify(out).includes('secret'));
  const dev = summaryObject({ x1Commit: 'c', inputs: 'i', graded, errors: [], dev: true });
  assert.deepEqual([dev.comparisons, dev.exploratory], [[], []], 'the dev context is never compared');
  assert.ok(CONTROLS.flat().every(arm => ARM_ORDER.includes(arm)), 'every control arm has its row in the table');
});

test('exportContexts renders records and keeps only the question fields the arms need', () => {
  const out = exportContexts({ ...fakeX1, makeContext2: seed => ({ id: `v2-${seed}-48000`, questions: [{ id: 'q1', kind: 'latest', format: 'value', question: 'Port?', grade: { type: 'value', answer: 'secret' }, lexical: 'x' }] }) },
    [{ writer: 'fable', seed: 7 }, { writer: 'astra', seed: 8, dev: true }]);
  assert.deepEqual(out[0], { key: 'fable-v2-7-48000', context: 'v2-7-48000', seed: 7, writer: 'fable', dev: false,
    records: ['M1 svc', 'M2 db'], questions: [{ id: 'q1', kind: 'latest', format: 'value', question: 'Port?' }] });
  assert.equal(out[1].dev, true);
  assert.ok(!JSON.stringify(out).includes('secret'), 'answers never reach the models');
  assert.throws(() => exportContexts(fakeX1, [{ writer: 'astra', seed: 404 }]), /no usable astra memory/);
});

test('checkX1 refuses X1 code that differs from the export commit', () => {
  const calls = [];
  checkX1('x1', 'abc', (cmd, args) => { calls.push([cmd, ...args]); });
  assert.deepEqual(calls, [['git', '-C', 'x1', 'diff', '--quiet', 'abc', '--', 'evals/bridge']]);
  assert.throws(() => checkX1('x1', 'abc', () => { throw new Error('exit 1'); }), /differs from abc/);
});

test('exportCommit refuses an X1 worktree whose evals/bridge has uncommitted changes', () => {
  const calls = [];
  const clean = (cmd, args) => { calls.push(args.slice(2, 4).join(' ')); return args[2] === 'rev-parse' ? 'abc123\n' : ''; };
  assert.equal(exportCommit('x1', clean), 'abc123');
  assert.deepEqual(calls, ['status --porcelain', 'rev-parse HEAD'], 'checked before the commit is read');
  const dirty = (cmd, args) => (args[2] === 'status' ? ' M evals/bridge/grade2.mjs\n' : 'abc123');
  assert.throws(() => exportCommit('x1', dirty), /uncommitted changes/);
});

test('parseRows drops only a torn last line, as the runner does', () => {
  const good = JSON.stringify({ key: 'a', arm: 'text3' });
  assert.deepEqual(parseRows(`${good}\n{"key": "b", "ar`), [{ key: 'a', arm: 'text3' }]);
  assert.deepEqual(parseRows(`${good}\n\n`), [{ key: 'a', arm: 'text3' }]);
  assert.throws(() => parseRows(`{broken}\n${good}\n`), SyntaxError, 'a bad line in the middle is not forgiven');
});
