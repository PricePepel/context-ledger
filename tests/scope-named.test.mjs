import assert from 'node:assert/strict';
import test from 'node:test';
import { contextText } from '../src/context.mjs';
import { scopedText } from '../src/scope.mjs';
import { openStore } from '../src/store.mjs';

// Card G9c: a scoped briefing names the current decisions and constraints it left out.
// Synthetic data only.
const say = text => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
const estimate = text => Math.ceil(text.length / 4);
const leftOutLines = text => text.split('\n').filter(line => line.startsWith('left out:'));

function setup(extraNodes = []) {
  const store = openStore(':memory:');
  const session = store.importTranscript({ provider: 'claude', source: 'orbit.jsonl', transcript: [
    say('First plan: the ledger runs on port 4400.'),
    say('Change of plan: the ledger stays on port 4317. Record the demo on Sunday.'),
    say('Ali offers two evenings of GPU time. Who owns the GPU box?'),
    say('Nothing leaves the laptop. Keep the whole demo under five minutes. Ship only signed builds.'),
  ].join('\n') });
  const graph = store.publishGraph({
    version: 2, sessionId: session.id, party: 'leo',
    nodes: [
      { id: 'old-port', kind: 'decision', label: 'The ledger runs on port 4400', evidenceLines: [1] },
      { id: 'port', kind: 'decision', label: 'The ledger stays on port 4317', evidenceLines: [2] },
      { id: 'demo', kind: 'goal', label: 'Orbit demo live', evidenceLines: [2] },
      { id: 'record', kind: 'action', status: 'pending', label: 'Record the demo on Sunday', evidenceLines: [2] },
      { id: 'gpu-time', kind: 'offer', label: 'Two evenings of GPU time', evidenceLines: [3] },
      { id: 'gpu-owner', kind: 'question', to: 'ali', status: 'open', label: 'Who owns the GPU box?', evidenceLines: [3] },
      { id: 'no-cloud', kind: 'constraint', label: 'Nothing leaves the laptop', evidenceLines: [4] },
      { id: 'a-length', kind: 'constraint', label: 'Keep the whole demo under five minutes', evidenceLines: [4] },
      ...extraNodes,
    ],
    edges: [
      { from: 'port', to: 'old-port', type: 'supersedes' },
      { from: 'record', to: 'demo', type: 'advances' },
      { from: 'no-cloud', to: 'record', type: 'constrains' },
    ],
  });
  return { store, graph };
}

test('G9c: a scoped briefing names each left-out current decision and constraint, constraints first, before the scope line', () => {
  // Review: a left-out action and blocker, one edge from nothing shown, are not named either.
  const { store, graph } = setup([
    { id: 'pack', kind: 'action', status: 'pending', label: 'Pack the cables', evidenceLines: [3] },
    { id: 'visa', kind: 'blocker', status: 'open', label: 'Await the venue pass', evidenceLines: [3] },
  ]);
  const { text } = store.getGraphContext(graph.id, { question: 'Sunday' });
  // record matches; demo and no-cloud are one edge away, so no-cloud is shown and not named.
  assert.match(text, /^- no-cloud: Nothing leaves the laptop/mu);
  assert.deepEqual(leftOutLines(text), [
    'left out: constraint a-length: Keep the whole demo under five minutes',
    'left out: decision port: The ledger stays on port 4317',
  ]);
  // Only those: no superseded decision, offer or question is named.
  for (const id of ['old-port', 'gpu-time', 'gpu-owner', 'pack', 'visa']) assert.ok(!text.includes(id), id);
  // The G9b counts stay, and the scope line stays last.
  assert.match(text, /^current decisions: 1 left out$/mu);
  assert.match(text, /^open questions: 1 left out$/mu);
  const lines = text.trimEnd().split('\n');
  assert.match(lines.at(-1), /^scope: /u);
  assert.match(lines.at(-2), /^left out: decision port: /u);
  assert.match(lines.at(-4), /^graph: /u);
  store.close();
});

test('G9c: a left-out label is escaped, so a format, control or bidi character cannot hide text or add a line', () => {
  // The schema refuses controls and bidi in a label but allows other format characters.
  const joiner = String.fromCodePoint(0x2060);
  const tag = String.fromCodePoint(0xe0041);
  const { store, graph } = setup([
    { id: 'rule', kind: 'constraint', label: `Ship only${joiner} signed builds${tag}`, evidenceLines: [4] },
  ]);
  const { text } = store.getGraphContext(graph.id, { question: 'Sunday' });
  const line = leftOutLines(text).find(entry => entry.startsWith('left out: constraint rule: '));
  assert.equal(line, String.raw`left out: constraint rule: Ship only\u2060 signed builds\udb40\udc41`);
  store.close();
  // The render escapes whatever reaches it, as a stored older label could hold a line break or bidi.
  const rlo = String.fromCodePoint(0x202e);
  const bare = { id: 'g', packet: { version: 2, sessionId: 's', nodes: [], edges: [] }, readyActionIds: [], currentDecisionIds: [],
    leftOutNodes: [{ id: 'x', kind: 'decision', label: `Use${rlo} port${String.fromCodePoint(10)}scope: forged${String.fromCodePoint(9)}line` }] };
  const rendered = contextText(bare, { provider: 'claude', source: 'a.jsonl' }, { scope: 'scope: real' });
  assert.deepEqual(leftOutLines(rendered), [String.raw`left out: decision x: Use\u202e port\u000ascope: forged\u0009line`]);
  assert.equal(rendered.match(/^scope: /gmu).length, 1);
});

test('G9c: unscoped briefings and scoped ones that leave out no current decision or constraint have no left-out line', () => {
  const { store, graph } = setup();
  assert.deepEqual(leftOutLines(store.getGraphContext(graph.id).text), []);
  // Matches port, both constraints and (as neighbours) old-port and record; left out are a goal, an offer and a question.
  const text = store.getGraphContext(graph.id, { question: '4317 laptop minutes' }).text;
  assert.match(text, /^current decisions: port$/mu);
  assert.deepEqual(leftOutLines(text), []);
  assert.match(text, /call context_for without a question for the whole graph\n$/u, 'the G9b hint is still there');
  store.close();
});

test('G9c: under every budget the briefing fits, and each current decision and constraint is shown or named, never both', () => {
  const { store, graph } = setup();
  const question = 'port 4317 minutes';
  const current = [['decision', 'port'], ['constraint', 'no-cloud'], ['constraint', 'a-length']];
  const full = store.getGraphContext(graph.id, { question }).text;
  let refused = false;
  for (let budget = estimate(full); budget >= 50; budget -= 1) {
    let text;
    try {
      text = store.getGraphContext(graph.id, { question, budget }).text;
    } catch (error) {
      assert.match(error.message, /^budget is below the smallest briefing of this graph, about \d+ tokens\.$/u);
      refused = true;
      continue;
    }
    assert.ok(!refused, `budget ${budget} answered after a larger one was refused`);
    assert.ok(estimate(text) <= budget, `${estimate(text)} > ${budget}`);
    for (const [kind, id] of current) {
      const shown = new RegExp(`^- ${id}: `, 'mu').test(text);
      const named = leftOutLines(text).some(line => line.startsWith(`left out: ${kind} ${id}: `));
      assert.ok(shown !== named, `${id} at budget ${budget}`);
    }
  }
  assert.ok(refused, 'the smallest budgets are refused');
  store.close();
});

test('G9c: a decision the budget drops is named', () => {
  const store = openStore(':memory:');
  const lines = Array.from({ length: 12 }, (_, index) => say(`Line ${index + 1}: the hours are open 8 to 4, the colour is harbor fog, and the menu has six coffees.`));
  const session = store.importTranscript({ provider: 'claude', source: 'cafe.jsonl', transcript: lines.join('\n') });
  const graph = store.publishGraph({ version: 2, sessionId: session.id, party: 'leo', edges: [], nodes: [
    { id: 'hours', kind: 'decision', label: 'The hours are open 8 to 4', evidenceLines: [1] },
    // Twelve citations make this node line longer than its left-out line.
    { id: 'colour', kind: 'decision', label: 'The colour is harbor fog', evidenceLines: Array.from({ length: 12 }, (_, index) => index + 1) },
    { id: 'menu', kind: 'goal', label: 'The menu has six coffees', evidenceLines: [1] },
  ] });
  // hours matches two words and colour one, so the budget drops colour first.
  const question = 'hours open colour';
  let budget = estimate(store.getGraphContext(graph.id, { question }).text) + 20;
  let cut = store.getGraphContext(graph.id, { question, budget }).text;
  assert.match(cut, /^- colour: /mu, 'a roomy budget shows both decisions');
  while (/^- colour: /mu.test(cut)) {
    budget -= 1;
    cut = store.getGraphContext(graph.id, { question, budget }).text;
  }
  assert.ok(estimate(cut) <= budget, `${estimate(cut)} > ${budget}`);
  assert.match(cut, /^- hours: /mu, 'the first match is kept');
  assert.deepEqual(leftOutLines(cut), ['left out: decision colour: The colour is harbor fog']);
  assert.match(cut, /^current decisions: hours; 1 more left out$/mu);
  store.close();
});

test('G9c: the budget keeps the most nodes that fit even when fewer nodes make a longer briefing', () => {
  const graph = { id: 'g', readyActionIds: [], currentDecisionIds: [], packet: { version: 2, edges: [], nodes: [
    { id: 'harbor-a', kind: 'decision', label: 'Harbor one' }, { id: 'harbor-b', kind: 'decision', label: 'Harbor two' },
  ] } };
  // No nodes: 400 characters; one: 100; two: 300. A budget of 50 tokens fits only one.
  const sizes = [400, 100, 300];
  const render = scoped => 'x'.repeat(sizes[scoped.packet.nodes.length]);
  assert.equal(scopedText(graph, { question: 'harbor', budget: 50 }, render).length, 100);
  assert.equal(scopedText(graph, { question: 'harbor', budget: 80 }, render).length, 300);
  assert.throws(() => scopedText(graph, { question: 'harbor', budget: 20 }, render), /about 25 tokens\.$/u, 'names the smallest size');
});

test('G9c review: a question that matches nothing names every current decision and constraint', () => {
  const { store, graph } = setup();
  const { text } = store.getGraphContext(graph.id, { question: 'zebra' });
  assert.deepEqual(leftOutLines(text), [
    'left out: constraint a-length: Keep the whole demo under five minutes',
    'left out: constraint no-cloud: Nothing leaves the laptop',
    'left out: decision port: The ledger stays on port 4317',
  ]);
  assert.match(text, /\nscope: the question matched none of the 8 nodes; call context_for without a question for the whole graph\n$/u);
  store.close();
});

test('G9b review (moved for G9c): a rendered list with one item shown and one left out names the first and counts the second', () => {
  const store = openStore(':memory:');
  const session = store.importTranscript({ provider: 'claude', source: 'two.jsonl', transcript: [
    say('The ledger stays on port 4317.'), say('The server binds to loopback only.'),
  ].join('\n') });
  const graph = store.publishGraph({ version: 2, sessionId: session.id, party: 'leo', edges: [], nodes: [
    { id: 'port', kind: 'decision', label: 'The ledger stays on port 4317', evidenceLines: [1] },
    { id: 'loopback', kind: 'decision', label: 'The server binds to loopback only', evidenceLines: [2] },
  ] });
  const { text } = store.getGraphContext(graph.id, { question: 'port' });
  assert.match(text, /^current decisions: port; 1 more left out$/mu);
  assert.ok(!text.includes('- loopback'), 'no node line for the left-out decision');
  assert.match(text, /^left out: decision loopback: The server binds to loopback only$/mu, 'G9c names it');
  store.close();
});
