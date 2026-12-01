// X1: the Fable to Astra mediator pilot harness (evals/bridge). Synthetic data and the fake
// CLI only; no test calls a model.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { claudeArgs, codexArgs, parseClaude, parseCodex } from '../../evals/bridge/cli.mjs';
import { ESCALATE, gradeAnswer, gradeReply, parseReply } from '../../evals/bridge/grade.mjs';
import { makeContext, plan, renderAs, renderLog } from '../../evals/bridge/items.mjs';
import { calibrate, message, pilot, report } from '../../evals/bridge/run.mjs';
import { select } from '../../evals/bridge/select.mjs';
import { gates, modelledCost, pairedInterval, verdict } from '../../evals/bridge/stats.mjs';

const fake = fileURLToPath(new URL('../../evals/bridge/fake-cli.mjs', import.meta.url));
const fakeCli = { fable: { command: process.execPath, prefix: [fake, 'claude'], shell: false },
  astra: { command: process.execPath, prefix: [fake, 'codex'], shell: false } };

test('X1 contexts are deterministic, near their size, and hold every answer', () => {
  const a = makeContext(7100, 12000);
  const b = makeContext(7100, 12000);
  assert.deepEqual(a, b);
  assert.notDeepEqual(makeContext(7101, 12000).lines, a.lines);
  const chars = renderLog(a).length;
  assert.ok(chars > 12000 * 4 * 0.95 && chars < 12000 * 4 * 1.35, `size ${chars}`);
  assert.equal(a.questions.length, 10);
  const kinds = a.questions.map(q => q.kind).join(',');
  assert.equal(kinds, 'corrected,corrected,corrected,identifier,identifier,constraint,constraint,two-hop,two-hop,unanswerable');
  const log = renderLog(a);
  for (const q of a.questions.filter(q => q.kind !== 'unanswerable')) assert.ok(log.includes(q.answer), q.question);
  // A corrected fact: the old value comes first, the correction later.
  for (const q of a.questions.filter(q => q.kind === 'corrected')) {
    const oldAt = a.lines.findIndex(l => l.text.includes(`to ${q.old}`) && q.question.includes(l.text.split(' ')[2]));
    const newAt = a.lines.findIndex(l => l.text.startsWith('correction:') && l.text.includes(`now ${q.answer}`));
    assert.ok(oldAt >= 0 && newAt > oldAt, q.question);
  }
  // The unanswerable question really has no answer in the log.
  const missing = a.questions.find(q => q.kind === 'unanswerable').question.match(/the (\w+) cache size/)[1];
  assert.ok(!a.lines.some(l => l.text.includes(`${missing} cache size`)));
});

test('X1 plan: 15 contexts per size per receiver, different seeds per receiver', () => {
  const items = plan();
  assert.equal(items.length, 60);
  const seeds = new Set(items.map(i => i.seed));
  assert.equal(seeds.size, 60);
});

test('X1 selection keeps order, stays inside the budget, and finds most answers when it knows the questions', () => {
  const context = makeContext(7105, 12000);
  const total = context.lines.reduce((s, l) => s + l.text.length, 0);
  const keep = select(context.lines, context.questions.map(q => q.question), 0.10);
  const used = [...keep].reduce((s, i) => s + context.lines[i].text.length, 0);
  assert.ok(used <= total * 0.10);
  const kept = renderLog(context, keep);
  const found = context.questions.filter(q => q.kind !== 'unanswerable' && kept.includes(q.answer)).length;
  assert.ok(found >= 7, `found ${found} of 9`);
  const numbers = kept.split('\n').map(l => Number(l.match(/^L(\d+)/)[1]));
  assert.deepEqual(numbers, [...numbers].sort((x, y) => x - y));
});

test('X1 formats render the same lines four ways', () => {
  const context = makeContext(7106, 2000);
  for (const format of ['log', 'markdown', 'jsonl', 'kv']) {
    const text = renderAs(context, format);
    assert.equal(text.split('\n').length, context.lines.length, format);
  }
  assert.throws(() => renderAs(context, 'xml'));
});

test('X1 grading: corrected values, numbers as whole numbers, unknown, escalation, unparseable replies', () => {
  const corrected = { kind: 'corrected', answer: '5293', old: '4817' };
  assert.equal(gradeAnswer(corrected, 'It is 5293.'), 1);
  assert.equal(gradeAnswer(corrected, '5293 (was 4817)'), 0);
  assert.equal(gradeAnswer(corrected, '15293'), 0);
  assert.equal(gradeAnswer({ kind: 'identifier', answer: 'KQX-48213' }, 'kqx 48213'), 1);
  assert.equal(gradeAnswer({ kind: 'unanswerable', answer: 'unknown' }, 'Unknown.'), 1);
  assert.equal(gradeAnswer({ kind: 'unanswerable', answer: 'unknown' }, '512 MB'), 0);
  assert.deepEqual(parseReply('Here: {"q1": "a"} done'), { q1: 'a' });
  assert.equal(parseReply('no json'), null);
  const context = makeContext(7107, 2000);
  const all = Object.fromEntries(context.questions.map(q => [q.id, q.answer]));
  const right = gradeReply(context, JSON.stringify(all));
  assert.equal(right.accuracy, 1);
  assert.equal(right.abstained, 1);
  assert.equal(right.criticalAccuracy, 1);
  const escalate = gradeReply(context, JSON.stringify({ ...all, q1: ESCALATE }));
  assert.deepEqual(escalate.escalated, ['q1']);
  assert.ok(escalate.accuracy < 1);
  const broken = gradeReply(context, 'sorry');
  assert.equal(broken.parsed, false);
  assert.equal(broken.accuracy, 0);
});

test('X1 statistics: paired t interval, verdict words and gates', () => {
  const same = pairedInterval([0.1, 0.1, 0.1]);
  assert.ok(Math.abs(same.low - 0.1) < 1e-12 && Math.abs(same.high - 0.1) < 1e-12);
  const p = pairedInterval([0, 0.2]);
  assert.ok(Math.abs(p.mean - 0.1) < 1e-12 && p.low < 0 && p.high > 0.2);
  assert.equal(modelledCost('astra', { netInput: 1e6, output: 0 }), 8);
  const rows = [];
  for (let k = 0; k < 12; k += 1) {
    rows.push({ context: `c${k}`, arm: 'full', accuracy: 1, criticalAccuracy: 1, cost: 0.4, ms: 9000 });
    rows.push({ context: `c${k}`, arm: 'goal', accuracy: k % 6 ? 1 : 0.9, criticalAccuracy: 1, cost: 0.05, ms: 5000 });
    rows.push({ context: `c${k}`, arm: 'oracle', accuracy: 0.5, criticalAccuracy: 0.5, cost: 0.05, ms: 5000 });
  }
  assert.equal(verdict(rows, 'goal').word, 'wins');
  assert.equal(verdict(rows, 'oracle').word, 'loses');
  assert.equal(verdict(rows.slice(0, 3), 'goal').word, 'no verdict');
  const g = gates([...rows, { context: 'c0', arm: 'none', accuracy: 0.2 }], []);
  assert.equal(g.pass, false);
  assert.equal(gates(rows, []).pass, true);
  // One infrastructure failure in 13 goal calls is 7.7%, over the 5% gate.
  assert.equal(gates(rows, [{ arm: 'goal' }]).pass, false);
  // A model failure (a row scored zero) counts against the gate too.
  assert.equal(gates(rows.map((r, i) => (i === 1 ? { ...r, failed: true } : r)), []).pass, false);
});

test('X1 CLI calls are stripped of every source of extra context', () => {
  // An unstripped Fable call loaded 662k tokens of tools and cost $10.59 at list price.
  const claude = claudeArgs({ system: 's', maxUsd: 1, mcpConfig: 'empty.json' });
  for (const flag of ['--tools', '--strict-mcp-config', '--mcp-config', '--setting-sources', '--disable-slash-commands',
    '--no-chrome', '--no-session-persistence', '--max-budget-usd', '--system-prompt']) assert.ok(claude.includes(flag), flag);
  assert.equal(claude[claude.indexOf('--tools') + 1], '');
  assert.equal(claude[claude.indexOf('--setting-sources') + 1], '');
  assert.equal(claude[claude.indexOf('--model') + 1], 'claude-fable-5-2');
  const codex = codexArgs({ cwd: 'x' });
  for (const flag of ['--ignore-user-config', '--ignore-rules', '--ephemeral', '--json']) assert.ok(codex.includes(flag), flag);
  assert.equal(codex[codex.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(codex.at(-1), '-');
  const c = parseClaude(JSON.stringify({ result: '{}', is_error: false, total_cost_usd: 0.01, usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 5, output_tokens: 7 } }));
  assert.deepEqual([c.ok, c.input, c.cached, c.output, c.cliCostUsd], [true, 107, 5, 7, 0.01]);
  assert.equal(parseClaude('not json').ok, false);
  const x = parseCodex([JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"q1":"a"}' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 30, cached_input_tokens: 10, output_tokens: 4, reasoning_output_tokens: 6 } })].join('\n'));
  assert.deepEqual([x.ok, x.reply, x.input, x.cached, x.output, x.tools], [true, '{"q1":"a"}', 30, 10, 10, 1]);
  assert.equal(parseCodex('').ok, false);
});

test('X1 messages: excerpts are labelled, the no-context arm has no log, every arm lists the questions', () => {
  const context = makeContext(7108, 2000);
  assert.ok(!message(context, 'full').includes('excerpt'));
  assert.ok(message(context, 'goal').includes('excerpt'));
  assert.ok(!/^L\d+ /m.test(message(context, 'none')));
  for (const arm of ['full', 'goal', 'oracle', 'none']) assert.ok(message(context, arm).includes('q10: '), arm);
  assert.ok(message(context, 'goal').length < message(context, 'full').length * 0.2);
});

test('X1 pilot with the fake CLI: calibrates, writes rows, resumes without repeating calls, honours the spend cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'x1-'));
  try {
    const options = { dir, cli: fakeCli, maxUsd: 75, limit: 1, receivers: ['fable', 'astra'] };
    const base = await calibrate(options);
    assert.ok(base.fable.baseline > 0 && base.astra.baseline > 25000);
    await pilot(options);
    const rows = readFileSync(join(dir, 'bridge-rows.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(rows.length, 2 * 5);  // 4 arms + the no-context floor, per receiver
    for (const row of rows) {
      assert.ok(row.netInput >= 0 && row.netInput < row.input, row.arm);
      assert.ok(typeof row.accuracy === 'number');
    }
    const full = rows.find(r => r.arm === 'full' && r.receiver === 'astra');
    const goal = rows.find(r => r.arm === 'goal' && r.receiver === 'astra');
    assert.ok(goal.netInput < full.netInput * 0.2);
    await pilot(options);
    const again = readFileSync(join(dir, 'bridge-rows.jsonl'), 'utf8').trim().split('\n');
    assert.equal(again.length, rows.length, 'a resumed run repeats no call');
    const out = report(dir);
    assert.equal(out.rows, 10);
    assert.ok('goal' in out.pooled && 'fable' in out.byReceiver);
    await assert.rejects(pilot({ ...options, limit: 2, maxUsd: 0 }), /Spend cap/);
    // A usage-limit failure is not done: a resumed run tries the call again, and the
    // report counts the success once.
    const path = join(dir, 'bridge-rows.jsonl');
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    const failed = { ...JSON.parse(lines[0]), infra: 'infra: You have hit your usage limit.' };
    for (const key of ['accuracy', 'cost', 'netInput']) delete failed[key];
    writeFileSync(path, [JSON.stringify(failed), ...lines.slice(1)].join('\n') + '\n');
    await pilot(options);
    const after = readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(after.length, rows.length + 1, 'the failed call ran again');
    assert.equal(report(dir).rows, rows.length, 'and counts once');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
