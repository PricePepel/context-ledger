// Card G10b: what makes a live Claude run of the handoff benchmark fair and bounded. Every
// run here uses the stand-in CLI: no model and no cost.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { claudeArgs, limitNotice, winQuote } from '../../evals/handoff/agents.mjs';
import { completePairs } from '../../evals/handoff/spend.mjs';

const run = promisify(execFile);
const bench = (args, env = {}) => run(process.execPath, ['evals/handoff/run.mjs', '--agent', 'claude', ...args], { env: { ...process.env, ...env } });
const fake = ['--fake-cli', 'evals/handoff/fake-cli.mjs'];

async function log(t) {
  const folder = await mkdtemp(join(tmpdir(), 'ledger-g10b-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'spend.jsonl');
  return { path, rows: async () => (await readFile(path, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}

test('G10b.1: a Claude call loads nothing of the person\'s own and gets only the ledger tools', () => {
  const args = claudeArgs({ model: 'm', config: 'c.json', tools: ['session_read', 'context_for'], maxCallUsd: 0.5 });
  const after = flag => { assert.equal(args.filter(arg => arg === flag).length, 1, flag); return args[args.indexOf(flag) + 1]; };
  assert.equal(after('--setting-sources'), '');
  assert.equal(after('--tools'), '');
  assert.equal(after('--max-budget-usd'), '0.5');
  assert.match(after('--system-prompt'), /^You are a software agent\./u);
  assert.equal(after('--allowedTools'), 'mcp__context-ledger__session_read,mcp__context-ledger__context_for');
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
  // An empty value must survive cmd.exe, or the next flag would become its value.
  assert.equal(winQuote(''), '""');
});

test('G10b.2: the plan shows both caps, and a cap that is not a price is refused', async () => {
  const { stdout } = await bench(['--model', 'm', '--dry-run', '--max-usd', '2']);
  const plan = JSON.parse(stdout);
  assert.deepEqual([plan.maxUsd, plan.maxCallUsd], [2, 0.5]);
  for (const cap of ['0', 'x', '101']) await assert.rejects(bench(['--model', 'm', '--dry-run', '--max-usd', cap]), /--max-usd must be/u);
});

test('G10b.2: a run stops between pairs once the cap is spent, with both arms level', async t => {
  const spend = await log(t);
  // A fake pair costs $0.0534, so the third pair would start over a cap of $0.10.
  const { stdout } = await bench([...fake, '--runs', '5', '--max-usd', '0.1', '--spend-log', spend.path]);
  assert.match(stdout, /Stopped after 2 run\(s\) per arm: \$0\.11 spent, and the cap is \$0\.1\./u);
  assert.deepEqual((await spend.rows()).map(row => row.arm), ['transcript', 'graph', 'graph', 'transcript']);
});

test('G10b.3: a limit notice stops the run; its pair is logged but not counted', async t => {
  const spend = await log(t);
  const { stdout } = await bench([...fake, '--runs', '3', '--spend-log', spend.path], { FAKE_HANDOFF_MODE: 'limit' });
  assert.match(stdout, /Stopped after 0 run\(s\) per arm: the claude subscription limit is reached/u);
  assert.deepEqual((await spend.rows()).map(row => [row.arm, row.limited]), [['transcript', false], ['graph', true]]);
  assert.match(stdout, /No complete pair to summarize\.\nLeft out: 2 call\(s\) of unfinished pairs, \$0\.0534\./u);
  // Review round 3: a later --summary of the same log leaves the pair out too.
  const later = args => run(process.execPath, ['evals/handoff/run.mjs', '--summary', '--spend-log', spend.path, ...args]);
  assert.match((await later([])).stdout, /^No complete pair to summarize\.\nLeft out: 2 call\(s\)/u);
  assert.deepEqual(JSON.parse((await later(['--json'])).stdout), []);
  assert.ok(limitNotice.test(`You${String.fromCodePoint(0x2019)}ve hit your 5-hour limit`));
  assert.ok(limitNotice.test("You've hit your org's monthly spend limit"));
  assert.ok(!limitNotice.test('{"note":"the rate limit is 5"}'));
});

test('G10b review 1: a call that reports no cost counts as its full cap', async t => {
  const spend = await log(t);
  const { stdout } = await bench([...fake, '--runs', '3', '--max-usd', '0.6', '--timeout-s', '1', '--spend-log', spend.path], { FAKE_HANDOFF_MODE: 'hang' });
  assert.match(stdout, /Stopped after 1 run\(s\) per arm: \$1\.00 spent/u);
  assert.equal((await spend.rows()).length, 2);
});

test('G10b review 1: only complete pairs are summarized', () => {
  const row = (index, arm, limited = false) => ({ runId: 'r', index, arm, limited });
  const rows = [row(1, 'transcript'), row(1, 'graph'), row(2, 'graph'), row(3, 'transcript'), row(3, 'graph', true), { ...row(2, 'transcript'), runId: 'other' }];
  assert.deepEqual(completePairs(rows), rows.slice(0, 2));
});

test('G10b review 2: a call is logged as it ends, while the other call of its pair still runs', async t => {
  const spend = await log(t);
  const child = spawn(process.execPath, ['evals/handoff/run.mjs', '--agent', 'claude', ...fake, '--timeout-s', '3', '--spend-log', spend.path],
    { env: { ...process.env, FAKE_HANDOFF_MODE: 'hang-graph' }, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  let during;
  // The transcript call has ended here and the graph call hangs until its timeout.
  for await (const chunk of child.stdout) {
    output += chunk;
    if (during === undefined && /run 1 transcript/u.test(output)) during = { rows: await spend.rows(), graphDone: /run 1 graph/u.test(output) };
  }
  assert.equal(during.graphDone, false);
  assert.deepEqual(during.rows.map(row => [row.arm, row.costUsd]), [['transcript', 0.0421]]);
  assert.equal((await spend.rows()).length, 2);
});

test('G10b review 1: a live Codex run is refused; its plan still prints', async t => {
  const spend = await log(t);
  // An empty PATH, so a broken refusal finds no codex to start. Leaving PATH out is not
  // enough: on Windows a child without one gets its parent's (review round 3).
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH')), PATH: '' };
  const seen = await run(process.execPath, ['-p', 'JSON.stringify(process.env.PATH ?? "")'], { env });
  assert.equal(JSON.parse(seen.stdout), '');
  const codex = args => run(process.execPath, ['evals/handoff/run.mjs', '--agent', 'codex', '--model', 'm', '--spend-log', spend.path, ...args], { env });
  await assert.rejects(codex([]), /Live Codex runs are off/u);
  assert.equal(JSON.parse((await codex(['--dry-run'])).stdout).agent, 'codex');
});

test('G10b: the summary gives the spread beside the means', async t => {
  const spend = await log(t);
  const { stdout } = await bench([...fake, '--spend-log', spend.path]);
  assert.match(stdout, /lowest to highest: score 14 to 14, \d+ to \d+ ms, tokens in 4620 to 4620/u);
});
