// Card U14: the swarm's combined answer says which agents made it differ from the truth.
// Synthetic incident reports from the fixed seed only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createSwarm } from '../../src/swarm.mjs';
import { combine, incidents } from '../../src/swarm-task.mjs';

async function finished(swarm, id, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const run = swarm.snapshot(id);
    if (run.state === 'done') return run;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('timed out');
}

test('U14: the combined answer names each agent that made it differ, and the minutes add up', () => {
  const reports = incidents(60, 7);
  const right = () => reports.map(report => ({ verified: true, answer: { ...report.truth, quote: '' } }));
  assert.deepEqual(combine(right(), reports).differences, []);
  const ids = cause => reports.filter(report => (report.truth.cause === 'configuration change') === cause).map(report => report.id);
  const [leftOut, silent, wrongCause, wrongMinutes, wrongService] = ids(true);
  const [added, harmless, harmlessLeftOut] = ids(false);
  const minutes = id => reports[id - 1].truth.downtimeMinutes;
  const agents = right();
  const change = (id, answer) => Object.assign(agents[id - 1].answer, answer);
  agents[leftOut - 1].verified = false;
  agents[silent - 1] = { verified: false, answer: null };
  change(wrongCause, { cause: 'bad deploy' });
  change(wrongMinutes, { downtimeMinutes: minutes(wrongMinutes) + 7 });
  change(wrongService, { service: 'nowhere' });
  change(added, { cause: 'configuration change' });
  // Wrong, but about another cause, so neither changes this question's answer.
  change(harmless, { downtimeMinutes: minutes(harmless) + 9 });
  agents[harmlessLeftOut - 1].verified = false;
  const answer = combine(agents, reports);
  const expected = [
    { agent: leftOut, reason: 'left out', minutes: -minutes(leftOut) },
    { agent: silent, reason: 'no answer', minutes: -minutes(silent) },
    { agent: wrongCause, reason: 'wrong cause', minutes: -minutes(wrongCause) },
    { agent: wrongMinutes, reason: 'wrong minutes', minutes: 7 },
    { agent: wrongService, reason: 'wrong service', minutes: 0 },
    { agent: added, reason: 'wrong cause', minutes: minutes(added) },
  ].sort((a, b) => a.agent - b.agent);
  assert.deepEqual(answer.differences, expected);
  assert.equal(answer.differences.reduce((sum, entry) => sum + entry.minutes, 0),
    answer.fromAgents.totalDowntimeMinutes - answer.truth.totalDowntimeMinutes);
});

test('U14: for every run size the page offers, the simulation says which agents made the difference', async () => {
  const page = await readFile(new URL('../../public/swarm/index.html', import.meta.url), 'utf8');
  const sizes = [...page.matchAll(/<option value="(\d+)"/gu)].map(match => Number(match[1]));
  assert.deepEqual(sizes, [10, 25, 50, 100, 200]);
  const runs = await Promise.all(sizes.map(async agents => {
    const swarm = createSwarm({ env: { SWARM_URLS: 'off', SWARM_CONCURRENCY: '16' }, simScale: 0.002 });
    const { id } = swarm.start({ agents, mode: 'simulated' });
    return finished(swarm, id);
  }));
  for (const { answer, counts } of runs) {
    const gap = answer.fromAgents.totalDowntimeMinutes - answer.truth.totalDowntimeMinutes;
    assert.equal(answer.differences.reduce((sum, entry) => sum + entry.minutes, 0), gap, `${counts.total} agents`);
    assert.equal(answer.differences.length === 0, gap === 0, `${counts.total} agents`);
  }
  // The seeds, the planted errors and the default stay as they were: 100 agents still differ.
  assert.deepEqual(runs[3].answer.differences, [
    { agent: 66, reason: 'wrong cause', minutes: -134 }, { agent: 86, reason: 'wrong cause', minutes: -164 }]);
  assert.match(page, /<option value="100" selected>/u);
});
