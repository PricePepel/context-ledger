// Card CR1, eval 3: the synthetic fixture and the Codex event summary, without calling Codex.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { parseRounds } from '../../evals/review-memory/backfill.mjs';
import { ledgerOverrides, summarize } from '../../evals/review-memory/codex-run.mjs';
import { defectOf, defects, files } from '../../evals/review-memory/fixture.mjs';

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
  ];
  for (const [finding, expected] of cases) assert.equal(defectOf(finding), expected, finding.title);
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
