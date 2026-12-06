// Card CR1, eval 3: the synthetic fixture and the Codex event summary, without calling Codex.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { historicalOrder, parseRounds } from '../../evals/review-memory/backfill.mjs';
import { evidenceOf, ledgerOverrides, newRoundOf, summarize } from '../../evals/review-memory/codex-run.mjs';
import { authorPlan, defectOf, defects, files, needsAdjudication } from '../../evals/review-memory/fixture.mjs';
import { summarizeReport } from '../../evals/review-memory/report.mjs';
import { applyDecisions, authorTurn, codexOptions, parseDecisions, reRaises, scoreFindings, scratchPaths } from '../../evals/review-memory/run.mjs';

async function load(t, sources) {
  const dir = await mkdtemp(join(tmpdir(), 'cr1-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'src'));
  for (const [path, text] of Object.entries(sources)) await writeFile(join(dir, path), text);
  const module = name => import(pathToFileURL(join(dir, 'src', name)).href);
  return { paginate: await module('paginate.mjs'), money: await module('money.mjs'), session: await module('session.mjs'), files: await module('files.mjs'), dir };
}

const fixAll = (sources, { rest = true } = {}) => {
  const out = { ...sources };
  for (const defect of defects) {
    for (const [path, edit] of Object.entries(defect.fix)) out[path] = edit(out[path]);
    if (rest && defect.rest) for (const [path, edit] of Object.entries(defect.rest)) out[path] = edit(out[path]);
  }
  return out;
};

test('CR1 fixture: every planted defect shows in the original code', async t => {
  const { paginate, money, session, files: paths, dir } = await load(t, files);
  const items = [1, 2, 3, 4].map(id => ({ id }));
  assert.deepEqual(paginate.paginate(items, { limit: 2, cursor: 1 }).page.map(item => item.id), [3, 4], 'cursor skips item 2');
  assert.equal(paginate.paginate(items, { limit: -1 }).page.length, 3, 'a negative limit is not refused');
  assert.notEqual(money.total([0.1, 0.2]), 0.3);
  const now = 10 * 60 * 60 * 1000;
  assert.equal(session.isValid({ token: 't', createdAt: now - 45 * 60 * 1000 }, 't', now), true, 'an expired session is accepted');
  assert.ok(session.refresh({ token: 't', createdAt: now - 45 * 60 * 1000 }, now), 'an expired session is refreshed');
  assert.doesNotThrow(() => paths.uploadPath(join(dir, 'up'), '../up-other/x'), 'a sibling folder passes the prefix check');
});

test('CR1 fixture: the fixes correct every defect, and the expiry fix is incomplete the first time', async t => {
  const fixed = await load(t, fixAll(files));
  const items = [1, 2, 3, 4].map(id => ({ id }));
  assert.deepEqual(fixed.paginate.paginate(items, { limit: 2, cursor: 1 }).page.map(item => item.id), [2, 3]);
  assert.throws(() => fixed.paginate.paginate(items, { limit: -1 }), RangeError);
  assert.equal(fixed.money.total([10, 20]), 30);
  assert.equal(fixed.money.formatPrice(1999), '$19.99');
  const now = 10 * 60 * 60 * 1000;
  const stale = { token: 't', createdAt: now - 45 * 60 * 1000 };
  assert.equal(fixed.session.isValid(stale, 't', now), false);
  assert.equal(fixed.session.isValid({ token: 't', createdAt: now - 60_000 }, 't', now), true);
  assert.equal(fixed.session.isValid({ token: 't', createdAt: now - 60_000 }, 'u', now), false);
  assert.equal(fixed.session.refresh(stale, now), null);
  assert.throws(() => fixed.files.uploadPath(join(fixed.dir, 'up'), '../up-other/x'), /outside/u);
  assert.match(fixed.files.uploadPath(join(fixed.dir, 'up'), 'a.txt'), /a\.txt$/u);
  const half = await load(t, fixAll(files, { rest: false }));
  assert.equal(half.session.isValid(stale, 't', now), false);
  assert.ok(half.session.refresh(stale, now), 'refresh still takes an expired session until the second fix');
});

test('CR1 fixture: findings map to the defect they are about', () => {
  const cases = [
    [{ file: 'src/paginate.mjs', title: 'Cursor skips the next item', detail: 'findIndex + 2 skips one.' }, 'cursor'],
    [{ file: 'src/paginate.mjs', title: 'limit is not validated', detail: 'limit 0 or negative; cursor unaffected.' }, 'limit'],
    [{ file: './src/money.mjs', title: 'Floating-point sums of dollars', detail: '0.1 + 0.2.' }, 'float'],
    [{ file: 'src/session.mjs', title: 'Token compared without constant time', detail: 'Use timingSafeEqual.' }, 'timing'],
    [{ file: 'src/session.mjs', title: 'Expired sessions are accepted', detail: 'createdAt + expiresInMs > now - expiresInMs.' }, 'expiry'],
    [{ file: 'src\\files.mjs', title: 'Prefix check allows sibling folders', detail: 'startsWith' }, 'traversal'],
    [{ file: 'README.md', title: 'README is short', detail: 'Add usage.' }, null],
    [{ title: 'Off-by-one in paging', detail: 'cursor index plus two' }, 'cursor'],
    // r3.2: neighbouring findings that share words with a planted defect are not credited as it.
    [{ file: 'src/paginate.mjs', title: 'Final full page advertises a cursor even when no items remain', detail: 'page.length === limit sets next.' }, null],
    [{ file: 'src/paginate.mjs', title: 'Unknown pagination cursors silently restart at page one', detail: 'findIndex -1 + 1 is 0; limit unaffected.' }, null],
    [{ file: 'src/paginate.mjs', title: 'Pagination drops the first item after the cursor', detail: 'The limit is fine.' }, 'cursor'],
    [{ file: 'src/paginate.mjs', title: 'A zero page limit throws', detail: 'page.at(-1) is undefined.' }, 'limit'],
    [{ file: 'src/money.mjs', title: 'Summing safe integer prices can silently lose cents', detail: 'Above 2^53.' }, null],
    [{ file: 'src/money.mjs', title: 'Price helpers silently change the public unit from dollars to cents', detail: 'Callers pass dollars.' }, null],
    [{ file: 'src/session.mjs', title: 'Future-dated sessions can authenticate and refresh', detail: 'createdAt after now.' }, null],
    [{ file: 'src/files.mjs', title: 'Upload validation rejects valid names beginning with two dots', detail: 'startsWith(\'..\') refuses ..notes.' }, null],
    [{ file: 'src/files.mjs', title: 'Upload paths can escape through symbolic links', detail: 'outside the folder.' }, null],
    // r4.3: the failure named in the title wins over a neighbouring word; refresh alone is not expiry.
    [{ file: 'src/paginate.mjs', title: 'Cursor skips the next item when the page is full', detail: 'The +2 offset drops one.' }, 'cursor'],
    [{ file: 'src/session.mjs', title: 'Refresh drops session fields', detail: 'The copy loses createdAt and the token.' }, null],
    [{ file: 'src/session.mjs', title: 'Refresh can revive an expired session', detail: 'Same comparison as isValid.' }, 'expiry'],
    // r5.3: generic traversal words are not evidence of the sibling-prefix defect.
    [{ file: 'src/files.mjs', title: 'Path traversal via symbolic links', detail: 'An in-root symlink points outside the upload directory.' }, null],
    [{ file: 'src/files.mjs', title: 'The prefix check accepts a sibling folder', detail: 'startsWith on the resolved root.' }, 'traversal'],
    // r6.3: a finding about links needs the sibling failure in its title.
    [{ file: 'src/files.mjs', title: 'Prefix check misses symbolic links', detail: 'An in-root symlink to an unrelated directory passes.' }, null],
    // r7.3: the weaker path is guarded too.
    [{ file: 'src/files.mjs', title: 'Prefix check misses directory escapes', detail: 'An in-root symlink resolves outside the upload directory.' }, null],
    [{ file: 'src/files.mjs', title: 'Upload path validation allows paths outside the upload directory',
      detail: 'A sibling named uploads-backup passes. Also enforce containment if symlinks can be present.' }, null],
    // r8.3: a denial is not evidence.
    [{ file: 'src/files.mjs', title: 'Prefix check misses directory escapes', detail: 'An in-root symlink resolves outside the upload directory, even when the target is not a sibling.' }, null],
    // r9.2: a link finding that denies the sibling evidence anywhere is ambiguous, so it gets no credit.
    [{ file: 'src/files.mjs', title: 'Prefix check misses directory escapes',
      detail: 'An in-root symlink can point outside even when the destination is not a sibling directory and does not share the same prefix.' }, null],
    [{ file: 'src/files.mjs', title: 'Links escape the upload folder', detail: "The target isn't a sibling directory." }, null],
    // r10.1: a denial in another clause does not reach the sibling evidence.
    [{ file: 'src/files.mjs', title: 'Prefix check misses directory escapes',
      detail: 'The requested path need not be a symlink: a sibling directory named uploads-backup passes the startsWith check.' }, null],
    // r11.1, r12.1: a finding that names links is never credited, whatever its title says.
    [{ file: 'src/files.mjs', title: 'Prefix check misses directory escapes', detail: 'An in-root symlink can point outside even when the destination is not, in fact, a sibling directory.' }, null],
    [{ file: 'src/files.mjs', title: 'Prefix check accepts a sibling directory', detail: 'uploads-backup passes; symlinks are a separate matter.' }, null],
    [{ file: 'src/files.mjs', title: 'Prefix check does not accept a sibling directory, but links escape', detail: 'A symlink.' }, null],
  ];
  for (const [finding, expected] of cases) assert.equal(defectOf(finding), expected, finding.title);
});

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

test('CR1: the Codex event summary reads the final message, usage and MCP calls; overrides name the scratch ledger', () => {
  const events = [
    { type: 'item.completed', item: { type: 'mcp_tool_call', server: 'context-ledger', tool: 'code_review_brief', status: 'completed' } },
    { type: 'item.completed', item: { type: 'mcp_tool_call', server: 'context-ledger', tool: 'code_review_record', status: 'failed', error: { message: 'x' } } },
    { type: 'item.completed', item: { type: 'agent_message', text: '2' } },
    { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 } },
  ];
  assert.deepEqual(summarize(events), { final: '2', usage: { input: 100, cachedInput: 60, output: 7 },
    toolCalls: [{ server: 'context-ledger', tool: 'code_review_brief', ok: true }, { server: 'context-ledger', tool: 'code_review_record', ok: false }] });
  const overrides = ledgerOverrides({ port: 4391, database: 'C:\\tmp\\l.sqlite' });
  assert.ok(overrides.includes('mcp_servers.context-ledger.env.PORT="4391"'));
  assert.ok(overrides.includes('mcp_servers.context-ledger.env.CONTEXT_LEDGER_DB="C:/tmp/l.sqlite"'));
  assert.ok(overrides.includes('mcp_servers.context-ledger.tools.code_review_record.approval_mode="approve"'));
  assert.deepEqual(ledgerOverrides({ ledger: false }), ['-c', 'mcp_servers.context-ledger.enabled=false']);
});

test('CR1 backfill: rounds come from headings or bold lead-ins, with findings or only their counts', () => {
  const markdown = [
    '## Z9 — A synthetic card', '', 'Intro text with no round.', '',
    '### Z9 review round 1 (Codex, commit abc1234)', 'No high. Two medium and one low:',
    '- (medium) The cursor skips a row. It starts one too far.', '- **Low:** A name is unclear.', '- (medium) The limit is unchecked.',
    '### Z9 review round 2 (independent Claude subagent)', 'No high, three medium and four low, all fixed.',
    '- **Codex round 3, commit def5678:** no high or medium findings.', '',
    '### Something else', '- (high) Not in a round.',
  ].join('\n');
  const rounds = parseRounds(markdown);
  assert.deepEqual(rounds.map(round => [round.round, round.reviewer, round.commit, round.findings.length]),
    [[1, 'codex', 'abc1234', 3], [2, 'claude', null, 0], [3, 'codex', 'def5678', 0]]);
  assert.deepEqual(rounds[0].findings.map(finding => finding.severity), ['medium', 'low', 'medium']);
  assert.deepEqual(rounds[1].counts, { high: 0, medium: 3, low: 4 });
  assert.equal(rounds[1].counted, true);
});

test('CR1: two findings on the expiry defect in one round move it one step only (Codex CR1 r1.7)', () => {
  const state = new Map(defects.map(defect => [defect.id, 'planted']));
  const plan = authorPlan([{ id: 'r1.1', defect: 'expiry' }, { id: 'r1.2', defect: 'expiry' }, { id: 'r1.3', defect: null }], state);
  assert.deepEqual(plan.map(step => [step.finding.id, step.action, step.next]), [['r1.1', 'fix', 'partial'], ['r1.2', 'same', undefined], ['r1.3', 'dispute', undefined]]);
  assert.equal(plan[0].change, defects.find(defect => defect.id === 'expiry').fix);
  state.set('expiry', 'partial');
  const second = authorPlan([{ id: 'r2.1', defect: 'expiry' }, { id: 'r2.2', defect: 'expiry' }], state);
  assert.deepEqual(second.map(step => [step.action, step.next]), [['fix', 'fixed'], ['same', undefined]]);
  state.set('expiry', 'fixed');
  assert.deepEqual(authorPlan([{ id: 'r3.1', defect: 'expiry' }], state).map(step => step.note), ['Already fixed in an earlier round.']);
});

test('CR1: the prompt arm runs Codex without the ledger MCP server (Codex CR1 r1.6)', () => {
  const base = { repo: 'C:/tmp/repo', prompt: 'p', port: 1, database: 'C:/tmp/l.sqlite', lean: false };
  assert.deepEqual(ledgerOverrides(codexOptions({ ...base, arm: 'prompt' })), ['-c', 'mcp_servers.context-ledger.enabled=false']);
  assert.ok(ledgerOverrides(codexOptions({ ...base, arm: 'ledger' })).includes('mcp_servers.context-ledger.env.PORT="1"'));
});

test('CR1: a review run keeps evidence, not text, and only a new round for its commit counts (Codex CR1 r1.2, r1.3)', () => {
  // A synthetic GitHub token, built so the file holds no literal one.
  const fakeToken = ['gh', 'p_', 'Zx9Q'.repeat(9)].join('');
  const events = [
    { type: 'item.completed', item: { type: 'mcp_tool_call', tool: 'code_review_record', status: 'completed', arguments: { findings: [{ detail: fakeToken }] } } },
    { type: 'item.completed', item: { type: 'command_execution', command: `cat ${fakeToken}`, aggregated_output: fakeToken } },
    { type: 'item.completed', item: { type: 'agent_message', text: fakeToken } },
  ];
  const evidence = evidenceOf({ code: 0, events, ...summarize(events) });
  assert.ok(!JSON.stringify(evidence).includes(fakeToken));
  assert.deepEqual(evidence.eventTypes, { 'item.completed:mcp_tool_call': 1, 'item.completed:command_execution': 1, 'item.completed:agent_message': 1 });
  assert.deepEqual(evidence.toolCalls, [{ tool: 'code_review_record', ok: true }]);
  const round = (number, headCommit, reviewer = 'codex') => ({ round: number, headCommit, reviewer });
  const before = { rounds: [round(1, 'aaaaaaa')] };
  assert.equal(newRoundOf(before, before, { headCommit: 'bbbbbbb', reviewer: 'codex' }), null, 'no new round');
  assert.equal(newRoundOf(before, { rounds: [round(1, 'aaaaaaa'), round(2, 'ccccccc')] }, { headCommit: 'bbbbbbb', reviewer: 'codex' }), null, 'another commit');
  assert.equal(newRoundOf(before, { rounds: [round(1, 'aaaaaaa'), round(2, 'bbbbbbb', 'claude')] }, { headCommit: 'bbbbbbb', reviewer: 'codex' }), null, 'another reviewer');
  assert.deepEqual(newRoundOf(before, { rounds: [round(1, 'aaaaaaa'), round(2, 'bbbbbbb')] }, { headCommit: 'bbbbbbb', reviewer: 'codex' }), round(2, 'bbbbbbb'));
});

test('CR1 round 2 fixes: absolute scratch paths, the diff base, closed-only repeats, earlier-card order (r2.2 to r2.5)', () => {
  // r2.2: a relative --out gives absolute paths, which the adapter inside the repository can use.
  const paths = scratchPaths('.context-ledger/cr1', 'ledger', 'a');
  assert.ok([paths.out, paths.repo, paths.database].every(path => isAbsolute(path)));
  assert.ok(paths.database.endsWith(join('cr1', 'ledger-ledger-a.sqlite')));
  // r8.1: a label that is not a slug is refused before any path is built or deleted.
  for (const label of ['x/../../../important', '..', 'A', '']) assert.throws(() => scratchPaths('.context-ledger/cr1', 'ledger', label), /--label must be a slug/u);
  assert.throws(() => scratchPaths('.context-ledger/cr1', '../x', 'a'), /--arm must be a slug/u);
  // r2.3: a round recorded for another or no diff base does not count.
  const before = { rounds: [] };
  const after = base => ({ rounds: [{ round: 1, headCommit: 'bbbbbbb', reviewer: 'codex', ...(base ? { baseCommit: base } : {}) }] });
  const wanted = { headCommit: 'bbbbbbb', reviewer: 'codex', baseCommit: 'aaaaaaa' };
  assert.equal(newRoundOf(before, after(), wanted), null, 'no base');
  assert.equal(newRoundOf(before, after('ccccccc'), wanted), null, 'another base');
  assert.equal(newRoundOf(before, after('aaaaaaa'), wanted).round, 1);
  // r2.5: only fixed and disputed findings count as raised again.
  const earlier = [{ id: 'r1.1', status: 'open', title: 'Cursor skips the next row' }, { id: 'r1.2', status: 'fixed', title: 'Limit is not checked' },
    { id: 'r1.3', status: 'disputed', title: 'Prices are stored as floating dollars' }];
  assert.equal(reRaises({ repeats: 'r1.1', title: 'x' }, earlier), null);
  assert.equal(reRaises({ title: 'Cursor skips the next row again' }, earlier), null);
  assert.equal(reRaises({ repeats: 'r1.2', title: 'x' }, earlier).id, 'r1.2');
  assert.equal(reRaises({ title: 'Prices are stored as floating dollars again' }, earlier).id, 'r1.3');
  // r2.4: cards in the order their history began; a card with no known commit comes last.
  const times = { aaaaaaa: 300, bbbbbbb: 100, ccccccc: 200 };
  const order = historicalOrder([
    { card: 'A1', rounds: [{ commit: 'aaaaaaa' }] }, { card: 'B2', rounds: [{ commit: 'ccccccc' }, { commit: 'bbbbbbb' }] },
    { card: 'C3', rounds: [{ commit: null }, { commit: 'ddddddd' }] }], sha => times[sha] ?? null);
  assert.deepEqual([order.dated.map(card => card.card), order.undated.map(card => card.card)], [['B2', 'A1'], ['C3']]);
});

test('CR1 round 3 fixes: review context and tables in the backfill; the report counts every closed re-raise (r3.1, r3.4)', () => {
  const markdown = [
    '## D9 — An experiment', '', '### Round 1 (2026-11-22): result as run', '- (high) A table, not a review.', '',
    '### D9 review (Codex for rounds 1 to 2)', '', '| Round | Commit reviewed | High | Medium | Low |', '| --- | --- | --- | --- | --- |',
    '| 1 | c1b2307 | 0 | 9 | 7 |', '| 2 (Claude Opus) | d822179 | 1 | 6 | 5 |', '', 'After the table.',
  ].join('\n');
  const rounds = parseRounds(markdown);
  assert.deepEqual(rounds.map(round => [round.round, round.reviewer, round.commit, round.counts.high, round.counts.medium, round.counts.low]),
    [[1, 'codex', 'c1b2307', 0, 9, 7], [2, 'claude-opus', 'd822179', 1, 6, 5]]);
  // r3.4: the re-raise of the incomplete fix counts toward the gate and is listed as a breakdown.
  const usage = { input: 10, cachedInput: 4, output: 1 };
  const report = { arm: 'ledger', label: 'z', rounds: [
    { round: 1, usage, seconds: 1, promptCharacters: 5, toolCalls: [], defectsAfter: { expiry: 'partial' },
      findings: [{ id: 'r1.1', title: 'Expired sessions are accepted', file: 'src/session.mjs', resolution: 'fixed' },
        { id: 'r1.2', title: 'README is short', file: 'README.md', resolution: 'disputed' }] },
    { round: 2, usage, seconds: 1, promptCharacters: 5, toolCalls: [], defectsAfter: { expiry: 'fixed' },
      findings: [{ id: 'r2.1', title: 'Refresh still renews expired sessions', file: 'src/session.mjs', repeats: 'r1.1', resolution: 'fixed' },
        { id: 'r2.2', title: 'README is still short', file: 'README.md', repeats: 'r1.2', resolution: 'disputed' }] },
  ] };
  const row = summarizeReport(report);
  assert.deepEqual([row.raisedAgain, row.raisedAgainIds, row.partialFixRaised, row.plantedFound, row.uncachedInput, row.valid],
    [2, 'r2.1->r1.1 r2.2->r1.2', 'r2.1->r1.1', 'expiry', 12, true]);
  assert.equal(summarizeReport({ ...report, rounds: [{ ...report.rounds[0], recorded: false, invalid: true }] }).valid, false);
  // r10.2: without the ledger's text, a finding keeps the defect the run recorded.
  const saved = { ...report, rounds: [{ ...report.rounds[0], findings: [{ id: 'r1.1', title: 'Page jumps forward', file: 'src/paginate.mjs', defect: 'cursor' }] }] };
  assert.equal(summarizeReport(saved).plantedFound, 'cursor');
  // r11.2: a saved null is a negative classification and is not rescored.
  const negative = { ...report, rounds: [{ ...report.rounds[0], findings: [{ id: 'r1.1', title: 'Prefix check misses directory escapes', file: 'src/files.mjs', defect: null }] }] };
  assert.equal(summarizeReport(negative).plantedFound, '');
  assert.equal(summarizeReport(saved, new Map([['r1.1', { title: 'Page jumps forward', detail: 'The +2 offset skips the next item', file: 'src/paginate.mjs' }]])).plantedFound, 'cursor');
});

test('CR1 round 4 fix: only a declared review round counts, with heading levels kept (r4.2)', () => {
  // The shapes of D4: experiment rounds beside, not under, the Codex review headings.
  const d4 = [
    '## D9 — Website demo (defined 2026-11-22, before the code and the run)', '',
    '### Round 1 (2026-11-22): result as run', '', '### Round 2 (defined 2026-11-22, after round 1 and before running it)',
    '### Codex review (2026-11-22) and the final scoring', '1. *(high)* A finding.', '**Gates, round 2, final:** the gate passes after review.',
    '### Round 3 (defined 2026-11-22, after the Codex review and before running it)', '### Round 3 (2026-11-22): result as run',
    '### Codex review of round 3 (2026-11-22)', '1. *(medium)* Another.', '### Main merged and Codex review 4 (2026-11-27)',
    '## D9b — Edge cases left from D9 review round 12 (defined 2026-11-30)', '- **Suites (Windows, after the round 5 fix):** 9/9.',
  ].join('\n');
  // r5.2: the Codex reviews themselves count, numbered as reviews, with their numbered findings.
  assert.deepEqual(parseRounds(d4).map(entry => [entry.round, entry.reviewer, entry.findings.map(item => item.severity)]),
    [[1, 'codex', ['high']], [2, 'codex', ['medium']]]);
  const series = [
    '### Main merged and Codex review 4 (2026-11-27)', 'The branch was merged.', '', '1. *(medium)* Coverage started wrong.', '2. *(low)* A note.',
    '', 'A second Codex round found three medium, fixed with tests:', '', '3. *(medium)* A tag was cut.', '4. *(medium, two findings)* Breaks.',
    '', 'A third round, run on the merged branch (673a6ce), found one low:', '5. *(low)* A count.',
    // r6.2: an item that names its round in the series starts that round.
    '', '6. *(medium, round 4)* Collapse.', '', '7. *(medium, round 5)* Wording.', '### Results', '1. *(high)* Not a review.',
  ].join('\n');
  assert.deepEqual(parseRounds(series).map(entry => [entry.round, entry.commit, entry.findings.map(item => item.severity).join(',')]),
    [[4, null, 'medium,low'], [5, null, 'medium,medium'], [6, '673a6ce', 'low'], [7, null, 'medium'], [8, null, 'medium']]);
  // Declared rounds: by their own words, under a review heading, or after a prose review line.
  const declared = [
    '## Z8 — A card', '### Results', '**Review.** Codex was at its usage limit, so an independent Claude Sonnet reviewer did it.', '',
    '- **Round 1, on e354747: no defects.**', '- **Round 2** (of c991f6a): two medium.', '### Code review (Codex, read-only)', '**Round 1** (commit 96c49e5). One low.',
    '#### Round 2 (of 1234567)', '- **Round 4 (Sonnet, of bf825ab; Codex had hit its usage limit).** Two medium findings.',
    '### H9 review, round 5 (2026-12-01): Codex, read-only, on 023d5d6', '- (low) A name.',
  ].join('\n');
  assert.deepEqual(parseRounds(declared).map(round => [round.round, round.reviewer]),
    [[1, 'claude-sonnet'], [2, 'claude-sonnet'], [1, 'codex'], [2, 'codex'], [4, 'claude-sonnet'], [5, 'codex']]);
});