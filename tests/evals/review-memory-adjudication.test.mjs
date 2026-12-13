// Card CR1, eval 3: findings a person must adjudicate, and the trial runner's pause and resume
// (Codex CR1 rounds 12 to 15), without calling Codex.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defectOf, defects, files, needsAdjudication } from '../../evals/review-memory/fixture.mjs';
import { summarizeReport } from '../../evals/review-memory/report.mjs';
import { applyDecisions, authorTurn, parseDecisions, runTrial, scoreFindings, trialSettings, unrecorded, writeJsonAtomically } from '../../evals/review-memory/run.mjs';

test('CR1 round 12 fix: mixed sibling and link findings are held for a person, through the runner (r12.1)', async () => {
  // Codex's two examples: credited and disputed before this fix.
  const linkOnly = { id: 'r1.1', severity: 'medium', file: 'src/files.mjs', title: 'Sibling paths are blocked, but a symlink escapes the upload directory',
    detail: 'The destination is an unrelated directory with a different prefix.' };
  const siblingAfterAll = { id: 'r1.2', severity: 'medium', file: 'src/files.mjs', title: 'Prefix check misses directory escapes',
    detail: 'The requested path need not be a symlink: a sibling directory named uploads-backup passes the startsWith check.' };
  const sibling = { id: 'r1.3', severity: 'medium', file: 'src/files.mjs', title: 'Prefix check accepts a sibling folder', detail: 'uploads-backup passes startsWith.' };
  const linksElsewhere = { id: 'r1.4', severity: 'medium', file: 'src/files.mjs', title: 'Upload paths can escape through symbolic links', detail: 'An in-root link resolves outside.' };
  const otherFile = { id: 'r1.5', severity: 'low', file: 'src/money.mjs', title: 'Prices ignore the symlinked config prefix', detail: 'Unrelated.' };
  for (const finding of [linkOnly, siblingAfterAll]) {
    assert.equal(needsAdjudication(finding), true, finding.title);
    assert.equal(defectOf(finding), null, finding.title);
  }
  for (const finding of [sibling, linksElsewhere, otherFile]) assert.equal(needsAdjudication(finding), false, finding.title);

  const state = new Map(defects.map(defect => [defect.id, 'planted']));
  const scored = scoreFindings([linkOnly, siblingAfterAll, sibling, linksElsewhere], []);
  assert.deepEqual(scored.map(finding => [finding.id, finding.defect, finding.adjudicate]),
    [['r1.1', null, true], ['r1.2', null, true], ['r1.3', 'traversal', false], ['r1.4', null, false]]);
  const fixes = [];
  const resolutions = [];
  const held = await authorTurn(scored, state, { fix: change => fixes.push(change), commit: () => 'abc1234', resolve: async body => { resolutions.push(body); } });
  assert.deepEqual(held, ['r1.1', 'r1.2']);
  // Held findings get no resolution and no fix; the sibling finding is fixed, the link-only one disputed.
  assert.deepEqual(resolutions.map(body => [body.finding, body.status]), [['r1.4', 'disputed'], ['r1.3', 'fixed']]);
  assert.equal(fixes.length, 1);
  assert.equal(state.get('traversal'), 'fixed');
  assert.deepEqual(scored.map(finding => finding.resolution), ['held', 'held', 'fixed', 'disputed']);
  // Held only: nothing fixed, nothing disputed, no commit.
  const quiet = scoreFindings([linkOnly], []);
  let committed = false;
  assert.deepEqual(await authorTurn(quiet, new Map(state), { fix: () => {}, commit: () => { committed = true; return 'x'; }, resolve: async () => assert.fail('no resolution') }), ['r1.1']);
  assert.equal(committed, false);

  // The report lists held findings and never counts them as planted.
  const row = summarizeReport({ arm: 'ledger', label: 'a', rounds: [{ usage: { input: 1, cachedInput: 0, output: 1 }, toolCalls: [], promptCharacters: 1, seconds: 1,
    findings: scored, defectsAfter: {} }] });
  assert.equal(row.heldForAdjudication, 'r1.1 r1.2');
  assert.equal(row.plantedFound, 'traversal');
  const fromLedger = summarizeReport({ arm: 'ledger', label: 'a', rounds: [{ usage: { input: 1, cachedInput: 0, output: 1 }, toolCalls: [], promptCharacters: 1, seconds: 1,
    findings: [{ id: 'r1.1', defect: 'traversal' }], defectsAfter: {} }] }, new Map([['r1.1', linkOnly]]));
  assert.equal(fromLedger.heldForAdjudication, 'r1.1');
  assert.equal(fromLedger.plantedFound, '');
});

test('CR1 round 13 fixes: a held finding waits for a recorded decision; false rejections are not the traversal defect (r13.1, r13.2)', async () => {
  // r13.2: strong prefix wording about refusing good names is the fix's inverse bug.
  const refusal = { file: 'src/files.mjs', title: 'Prefix check rejects legitimate names beginning with two dots',
    detail: 'The containment fix refuses an in-root file named ..draft.' };
  assert.equal(defectOf(refusal), null);
  assert.equal(needsAdjudication(refusal), false);
  const both = { file: 'src/files.mjs', title: 'Prefix check refuses ..draft', detail: 'It also lets a sibling uploads-backup through.' };
  assert.equal(defectOf(both), null);
  assert.equal(needsAdjudication(both), true);
  assert.equal(defectOf({ file: 'src/files.mjs', title: 'Prefix check accepts a sibling folder', detail: 'uploads-backup passes.' }), 'traversal');

  // r13.1: decisions name every held finding, only those, and only planted defects or none.
  assert.throws(() => parseDecisions([], ['r1.1']), /needs a decision: r1\.1/u);
  assert.throws(() => parseDecisions(['r1.2=traversal'], ['r1.1']), /not held/u);
  assert.throws(() => parseDecisions(['r1.1=symlink'], ['r1.1']), /not a planted defect/u);
  assert.throws(() => parseDecisions(['r1.1=none', 'r1.1=traversal'], ['r1.1']), /decided twice/u);
  assert.throws(() => parseDecisions(['r1.1'], ['r1.1']), /--decide takes/u);
  assert.deepEqual([...parseDecisions(['r1.1=traversal', 'r1.2=none'], ['r1.1', 'r1.2'])], [['r1.1', 'traversal'], ['r1.2', null]]);

  // A paused round is not a valid trial and credits nothing.
  const held = { id: 'r1.1', severity: 'medium', file: 'src/files.mjs', title: 'Sibling folders pass the prefix check',
    detail: 'uploads-backup passes startsWith; no symlink is needed.' };
  const usage = { input: 1, cachedInput: 0, output: 1 };
  const round = (number, findings, extra = {}) => ({ round: number, usage, toolCalls: [], promptCharacters: 1, seconds: 1, findings, ...extra });
  const [scored] = scoreFindings([held], []);
  assert.equal(scored.adjudicate, true);
  const paused = summarizeReport({ arm: 'prompt', label: 'a', paused: { round: 1, held: ['r1.1'] }, rounds: [round(1, [scored], { paused: true })] });
  assert.deepEqual([paused.valid, paused.plantedFound, paused.heldForAdjudication], [false, '', 'r1.1']);

  // Resumed with the person's decision: the author turn fixes the real fixture, and the next round
  // sees the fixed code; the report credits the decision, not a rescore.
  applyDecisions([scored], parseDecisions(['r1.1=traversal'], ['r1.1']));
  const state = new Map(defects.map(defect => [defect.id, 'planted']));
  let code = { ...files };
  const resolutions = [];
  const left = await authorTurn([scored], state, {
    fix: change => { for (const [path, edit] of Object.entries(change)) code = { ...code, [path]: edit(code[path]) }; },
    commit: () => 'abc1234', resolve: async body => { resolutions.push(body); },
  });
  assert.deepEqual(left, []);
  assert.deepEqual(resolutions.map(body => [body.finding, body.status]), [['r1.1', 'fixed']]);
  assert.equal(state.get('traversal'), 'fixed');
  assert.notEqual(code['src/files.mjs'], files['src/files.mjs']);
  assert.doesNotMatch(code['src/files.mjs'], /path\.startsWith\(resolve\(root\)\)/u);
  const [next] = scoreFindings([{ id: 'r2.1', severity: 'low', file: 'README.md', title: 'README is short', detail: 'Add usage.' }],
    [{ ...held, status: 'fixed' }]);
  const resumed = summarizeReport({ arm: 'prompt', label: 'a', rounds: [round(1, [scored], { defectsAfter: Object.fromEntries(state) }), round(2, [next])] },
    new Map([['r1.1', held]]));
  assert.deepEqual([resumed.valid, resumed.plantedFound, resumed.heldForAdjudication, resumed.decidedByPerson], [true, 'traversal', '', 'r1.1=traversal']);
});

test('CR1 round 14 fixes: a negated rejection is held, and a resumed trial keeps its settings and survives an interrupted resume (r14.1 to r14.3)', async t => {
  // r14.1: Codex's example is the planted defect in negated words, so it is held, not disputed.
  const negated = { file: 'src/files.mjs', title: 'Prefix check fails to reject parent-directory segments',
    detail: 'With root /tmp/uploads, ../uploads-backup/a passes startsWith and returns /tmp/uploads-backup/a.' };
  assert.equal(defectOf(negated), null);
  assert.equal(needsAdjudication(negated), true);
  assert.equal(needsAdjudication({ file: 'src/files.mjs', title: 'Upload validation rejects valid names beginning with two dots', detail: "startsWith('..') refuses ..notes." }), false);

  // r14.2: a resume restores lean mode and the round limit and refuses conflicting ones.
  assert.deepEqual(trialSettings(['--rounds', '2', '--lean']), { lean: true, rounds: 2 });
  assert.deepEqual(trialSettings([]), { lean: false, rounds: 3 });
  assert.throws(() => trialSettings(['--rounds', '0']), /whole number/u);
  assert.deepEqual(trialSettings(['--resume'], { lean: true, roundLimit: 2 }), { lean: true, rounds: 2 });
  assert.throws(() => trialSettings(['--rounds', '3'], { lean: true, roundLimit: 2 }), /--rounds conflicts/u);
  assert.throws(() => trialSettings(['--lean'], { lean: false, roundLimit: 2 }), /--lean conflicts/u);
  assert.throws(() => trialSettings([], { lean: false }), /no round limit/u);

  // r14.3, through runTrial with a stand-in reviewer on the prompt arm and a real ledger.
  const out = await mkdtemp(join(tmpdir(), 'cr1-trial-'));
  t.after(() => rm(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const replies = [
    [{ severity: 'medium', file: 'src/files.mjs', line: 3, title: 'Sibling folders pass the prefix check', detail: 'uploads-backup passes startsWith; no symlink is needed.' }],
    [{ severity: 'medium', file: 'README.md', title: 'README omits the upload folder rule', detail: 'Document it.' }],
    [{ severity: 'medium', file: 'README.md', title: 'A third round must not run', detail: 'The limit is 2.' }],
  ];
  let calls = 0;
  const review = async () => ({ final: JSON.stringify({ findings: replies[calls++] }), usage: { input: 1, cachedInput: 0, output: 1 }, code: 0, toolCalls: [], events: [] });
  const base = ['--arm', 'prompt', '--out', out, '--label', 'resume'];
  const repo = join(out, 'repo-prompt-resume');
  const reportPath = join(out, 'report-prompt-resume.json');
  const readReport = async () => JSON.parse(await readFile(reportPath, 'utf8'));
  const gitIn = (...args) => execFileSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();

  await runTrial([...base, '--rounds', '2'], { review });
  let report = await readReport();
  assert.deepEqual([report.roundLimit, report.paused, report.rounds.length, calls], [2, { round: 1, held: ['r1.1'] }, 1, 1]);
  assert.equal(await readFile(join(repo, 'src/files.mjs'), 'utf8'), files['src/files.mjs'], 'nothing is fixed while paused');
  await assert.rejects(runTrial([...base, '--resume', '--rounds', '3', '--decide', 'r1.1=traversal'], { review }), /--rounds conflicts/u);
  await assert.rejects(runTrial([...base, '--resume'], { review }), /needs a decision: r1\.1/u);

  // An interrupted resume: the fix was committed, but the report still says paused.
  const traversal = defects.find(defect => defect.id === 'traversal');
  await writeFile(join(repo, 'src/files.mjs'), traversal.fix['src/files.mjs'](files['src/files.mjs']));
  gitIn('commit', '-q', '-am', 'Fix round 1 findings (interrupted)');

  await runTrial([...base, '--resume', '--decide', 'r1.1=traversal'], { review });
  report = await readReport();
  assert.equal(report.paused, undefined);
  assert.equal(calls, 2, 'the saved limit of 2 stops the trial before a third review');
  assert.equal(report.rounds.length, 2);
  const [first] = report.rounds[0].findings;
  assert.deepEqual([first.decision, first.defect, first.resolution], ['traversal', 'traversal', 'fixed']);
  assert.equal(report.rounds[0].defectsAfter.traversal, 'fixed');
  assert.equal(gitIn('rev-list', '--count', 'HEAD'), '2', 'the interrupted commit was replaced, not stacked');
  assert.equal(await readFile(join(repo, 'src/files.mjs'), 'utf8'), traversal.fix['src/files.mjs'](files['src/files.mjs']));
  assert.equal(report.rounds[1].head, gitIn('rev-parse', 'HEAD'));
  const row = summarizeReport(report);
  assert.deepEqual([row.valid, row.plantedFound, row.decidedByPerson], [true, 'traversal', 'r1.1=traversal']);
});

test('CR1 round 15 fixes: an interrupted report write keeps the checkpoint; a retried author turn records each resolution once (r15.1, r15.2)', async t => {
  const out = await mkdtemp(join(tmpdir(), 'cr1-retry-'));
  t.after(() => rm(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  // r15.1: a write killed part-way leaves the previous report readable.
  const path = join(out, 'checkpoint.json');
  writeJsonAtomically(path, { paused: { round: 1 } });
  const killed = (file, text) => { writeFileSync(file, text.slice(0, 5)); throw new Error('killed'); };
  assert.throws(() => writeJsonAtomically(path, { paused: null, more: 'x'.repeat(100) }, { write: killed }), /killed/u);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { paused: { round: 1 } });
  writeJsonAtomically(path, { done: true });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { done: true });

  // r15.2: only a resolution the ledger does not already end with is recorded.
  const known = [{ id: 'r1.1', history: [{ status: 'fixed', commit: 'abc1234' }] }, { id: 'r1.3', history: [{ status: 'disputed' }] }];
  assert.equal(unrecorded({ finding: 'r1.1', status: 'fixed', commit: 'abc1234' }, known), false);
  assert.equal(unrecorded({ finding: 'r1.1', status: 'fixed', commit: 'def5678' }, known), true);
  assert.equal(unrecorded({ finding: 'r1.3', status: 'disputed' }, known), false);
  assert.equal(unrecorded({ finding: 'r1.2', status: 'fixed', commit: 'abc1234' }, known), true);

  // Through runTrial: the paused round fixes two findings, and the second resolution fails once.
  const replies = [
    [{ severity: 'medium', file: 'src/files.mjs', line: 3, title: 'Sibling folders pass the prefix check', detail: 'uploads-backup passes startsWith; no symlink is needed.' },
      { severity: 'medium', file: 'src/money.mjs', line: 2, title: 'Floating-point sums of dollars', detail: '0.1 + 0.2 is not 0.3.' }],
    [],
  ];
  let calls = 0;
  const review = async () => ({ final: JSON.stringify({ findings: replies[calls++] }), usage: { input: 1, cachedInput: 0, output: 1 }, code: 0, toolCalls: [], events: [] });
  const base = ['--arm', 'prompt', '--out', out, '--label', 'retry'];
  const reportPath = join(out, 'report-prompt-retry.json');
  await runTrial([...base, '--rounds', '2'], { review });
  let failOnce = true;
  const beforeResolve = body => {
    if (failOnce && body.finding === 'r1.2') {
      failOnce = false;
      throw new Error('interrupted after the first resolution');
    }
  };
  const resume = [...base, '--resume', '--decide', 'r1.1=traversal'];
  await assert.rejects(runTrial(resume, { review, beforeResolve }), /interrupted/u);
  assert.ok(JSON.parse(await readFile(reportPath, 'utf8')).paused, 'the checkpoint still says paused');
  await runTrial(resume, { review, beforeResolve });

  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.equal(report.paused, undefined);
  assert.deepEqual(report.rounds[0].findings.map(finding => [finding.id, finding.resolution]), [['r1.1', 'fixed'], ['r1.2', 'fixed']]);
  const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: join(out, 'repo-prompt-retry'), encoding: 'utf8' }).trim();
  const database = new DatabaseSync(join(out, 'ledger-prompt-retry.sqlite'), { readOnly: true });
  try {
    const events = database.prepare('SELECT number, status, commit_sha FROM code_review_events ORDER BY seq').all().map(row => [row.number, row.status, row.commit_sha]);
    assert.deepEqual(events, [[1, 'fixed', head], [2, 'fixed', head]], 'one event per finding, on the fix commit the trial kept');
  } finally {
    database.close();
  }
});

