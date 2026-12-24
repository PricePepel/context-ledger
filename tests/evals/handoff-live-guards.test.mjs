// Card G10b: what makes a live Claude run of the handoff benchmark fair and bounded. Every
// run here uses the stand-in CLI: no model and no cost.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { claudeArgs, limitNotice, winQuote } from '../../evals/handoff/agents.mjs';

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

test('G10b.3: a limit notice stops the run, and its pair is not logged or graded', async t => {
  const spend = await log(t);
  const { stdout } = await bench([...fake, '--runs', '3', '--spend-log', spend.path], { FAKE_HANDOFF_MODE: 'limit' });
  assert.match(stdout, /Stopped after 0 run\(s\) per arm: the claude subscription limit is reached/u);
  assert.deepEqual(await spend.rows(), []);
  assert.ok(limitNotice.test(`You${String.fromCodePoint(0x2019)}ve hit your 5-hour limit`));
  assert.ok(!limitNotice.test('{"note":"the rate limit is 5"}'));
});
