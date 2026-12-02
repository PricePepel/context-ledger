import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sinceView } from '../../src/since.mjs';
import { InputError, openStore } from '../../src/store.mjs';
import { linesWith, newerEdges, newerNodes, nodeIds, olderEdges, olderNodes, publishSnapshots, say, leoTranscript } from '../helpers/since-fixture.mjs';

// Card A4: a briefing of what changed since an older graph of the same party
// (docs/evals.md, "A4"). Synthetic data only.
const estimate = text => Math.ceil(text.length / 4);

async function setup() {
  const store = openStore(':memory:');
  const graphs = await publishSnapshots({ importTranscript: input => store.importTranscript(input), publish: packet => store.publishGraph(packet) });
  return { store, ...graphs };
}

test('A4: without since, the briefing and meter are byte for byte what the base commit gave', async () => {
  const { store, newer } = await setup();
  // SHA-256 of JSON.stringify(context), taken on the commit before A4 (80e1a1f plus the board claim).
  const golden = [
    [{}, '65e462734c4b996002ace3f24c5c73a02f9600052f24be31be96595186ae6471'],
    [{ question: 'port budget' }, 'b4362d735f5de2b08f9d229adce7adbe745412893bf82f22c57802e362424a1c'],
    [{ question: 'port demo', budget: 230 }, 'f666c9621bd5be7e306d25ab47e053de57c2d59727c4f87243b4e713603d90c0'],
  ];
  for (const [options, hash] of golden) {
    const context = store.getGraphContext(newer.id, options);
    assert.equal(createHash('sha256').update(JSON.stringify(context)).digest('hex'), hash, JSON.stringify(options));
    assert.ok(!Object.hasOwn(context.meter, 'since'));
    assert.deepEqual(store.getGraphContext(newer.id, { ...options, since: undefined }), context);
  }
  store.close();
});

test('A4: since shows only the added, changed and replaced nodes, the added edges and links, and names what is gone', async () => {
  const { store, ali, older, newer } = await setup();
  const { text, meter, graphId } = store.getGraphContext(newer.id, { since: older.id });
  assert.equal(graphId, newer.id);
  // Added: port, budget, pairing. Changed: demo (label), record (status, lines).
  // Derived state changed: old-port is superseded, budget-q is answered.
  assert.deepEqual(nodeIds(text).sort(), ['budget', 'budget-q', 'demo', 'old-port', 'pairing', 'port', 'record']);
  assert.match(text, /^- demo: Demo live tonight \(L1\)$/mu);
  assert.match(text, /^- record \[completed\]: Record the demo \(L1 L3\)$/mu);
  // Unchanged nodes have no node line, and an unchanged edge is not repeated.
  for (const id of ['stack', 'no-cloud', 'length']) assert.ok(!nodeIds(text).includes(id), id);
  assert.deepEqual(text.slice(text.indexOf('## edges'), text.indexOf('## links')).trim().split('\n'),
    ['## edges', '- budget answers budget-q', '- port supersedes old-port']);
  assert.deepEqual(text.slice(text.indexOf('## links'), text.indexOf('## action')).trim().split('\n'),
    ['## links', '- pairing matches ali:gpu-time', '- port answers ali:which-port']);
  // The current decision and the constraints that did not change are named by ID, once;
  // the reader has their labels, so no G9c line repeats them.
  assert.deepEqual(linesWith(text, 'unchanged:'), ['unchanged: constraint length, no-cloud', 'unchanged: decision stack']);
  assert.deepEqual(linesWith(text, 'left out:'), []);
  for (const label of ['Use SQLite', 'Nothing leaves the laptop', 'Keep the demo under five minutes']) assert.ok(!text.includes(label), label);
  assert.match(text, /^current decisions: budget, port; 1 more left out$/mu);
  assert.deepEqual(linesWith(text, 'removed'), [
    'removed: question gpu-owner: Who owns the GPU box?',
    'removed edge: length constrains record',
    `removed link: old-port answers ali@${ali.id.slice(0, 12)}:which-port`,
  ]);
  const lines = text.trimEnd().split('\n');
  assert.equal(lines.at(-1), `since: changes from graph ${older.id.slice(0, 12)}: 3 nodes added, 2 nodes changed, 1 node removed, `
    + '1 decision superseded, 1 question answered, 1 action no longer ready, 2 edges added, 1 edge removed, 2 links added, '
    + '1 link removed; 7 of 10 nodes shown; call context_for without since for the whole graph');
  assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'));
  // Meter: this briefing against the full briefing of the same graph.
  const full = store.getGraphContext(newer.id);
  assert.deepEqual(meter.since, { graphId: older.id, fullGraphTokens: full.meter.graphTokens,
    share: Math.round((estimate(text) / full.meter.graphTokens) * 1000) / 1000 });
  assert.equal(meter.graphTokens, estimate(text));
  store.close();
});

test('A4: nothing changed gives a short briefing with no node and no left-out line', async () => {
  const { store, session, newer } = await setup();
  const same = store.getGraphContext(newer.id, { since: newer.id }).text;
  assert.deepEqual(nodeIds(same), []);
  assert.deepEqual([...linesWith(same, 'left out:'), ...linesWith(same, 'unchanged:'), ...linesWith(same, 'removed')], []);
  assert.ok(!same.includes('## edges') && !same.includes('## links'));
  assert.equal(same.trimEnd().split('\n').at(-1), `since: nothing changed since graph ${newer.id.slice(0, 12)}`);
  assert.match(same, /^current decisions: 3 left out$/mu);
  // A question has nothing to pick from, and adds no scope line.
  const asked = store.getGraphContext(newer.id, { since: newer.id, question: 'port' }).text;
  assert.equal(asked, same);

  // The same content published from the transcript imported again (a new session): the
  // citations name another session, and that alone is not a change.
  const again = store.importTranscript({ provider: 'claude', source: 'leo.jsonl', transcript: leoTranscript + '\n' + say('Thanks.') });
  assert.notEqual(again.id, session.id);
  const republished = store.publishGraph({ ...newer.packet, sessionId: again.id });
  const text = store.getGraphContext(republished.id, { since: newer.id }).text;
  assert.deepEqual(nodeIds(text), []);
  assert.equal(text.trimEnd().split('\n').at(-1),
    `since: nothing changed since graph ${newer.id.slice(0, 12)}; citations not compared, the graphs cite different sessions`);
  // One real change across sessions shows that node only, and says citations were not compared.
  const changed = store.publishGraph({ ...newer.packet, sessionId: again.id,
    nodes: newer.packet.nodes.map(node => (node.id === 'stack' ? { ...node, label: 'Use SQLite in WAL mode' } : node)) });
  const delta = store.getGraphContext(changed.id, { since: newer.id }).text;
  assert.deepEqual(nodeIds(delta), ['stack']);
  assert.match(delta.trimEnd().split('\n').at(-1), /: 1 node changed; 1 of 10 nodes shown; citations not compared, the graphs cite different sessions; call context_for without since/u);
  assert.deepEqual(linesWith(delta, 'unchanged:'), ['unchanged: constraint length, no-cloud', 'unchanged: decision budget, port']);
  // In one session a changed citation is a change (G11).
  const cited = store.publishGraph({ ...newer.packet, nodes: newer.packet.nodes.map(node => (node.id === 'stack' ? { ...node, evidenceLines: [2, 3] } : node)) });
  assert.deepEqual(nodeIds(store.getGraphContext(cited.id, { since: newer.id }).text), ['stack']);
  store.close();
});

test('A4: a question picks among the changed nodes only, and a budget still needs a question', async () => {
  const { store, older, newer } = await setup();
  const { text } = store.getGraphContext(newer.id, { since: older.id, question: 'port budget' });
  // port, old-port and budget match; budget-q matches too. stack matches nothing, and the
  // unchanged constraint next to a match is never shown.
  assert.deepEqual(nodeIds(text).sort(), ['budget', 'budget-q', 'old-port', 'port']);
  const lines = text.trimEnd().split('\n');
  assert.equal(linesWith(text, 'scope:')[0],
    'scope: the question matched 4 of 7 changed nodes; showing 4 of them and 0 neighbours; call context_for with the same since and without a question for every change');
  assert.match(lines.at(-1), /^since: changes from graph [a-f0-9]{12}: .*; 4 of 10 nodes shown; call context_for without since for the whole graph$/u);
  // Order at the end of the state section: left out, scope, unchanged, removed, since.
  const at = start => lines.findIndex(line => line.startsWith(start));
  assert.ok(at('scope:') < at('unchanged:') && at('unchanged:') < at('removed:') && at('removed:') < at('since:'));
  // Every changed current decision the question picked is shown, so none is left out.
  assert.deepEqual(linesWith(text, 'left out:'), []);
  // Only the added edges and links that touch a shown node.
  assert.ok(text.includes('- port supersedes old-port') && text.includes('- port answers ali:which-port'));
  assert.ok(!text.includes('pairing'));
  // A word of an unchanged node matches no changed node.
  const none = store.getGraphContext(newer.id, { since: older.id, question: 'SQLite' }).text;
  assert.deepEqual(nodeIds(none), []);
  assert.match(none, /^scope: the question matched none of the 7 changed nodes; call context_for with the same since and without a question for every change$/mu);
  // A change the question did not pick is one the reader has not seen: it keeps its G9c
  // line with the label, before the scope line. What did not change is named by ID.
  assert.deepEqual(linesWith(none, 'left out:'), ['left out: decision budget: The budget is 40 dollars', 'left out: decision port: Use port 4317']);
  assert.deepEqual(linesWith(none, 'unchanged:'), ['unchanged: constraint length, no-cloud', 'unchanged: decision stack']);
  assert.ok(none.indexOf('left out: decision port') < none.indexOf('scope:'));

  // A neighbour is shown only when it changed: record is one edge from demo (changed) and
  // from no-cloud (unchanged).
  const near = store.getGraphContext(newer.id, { since: older.id, question: 'record' }).text;
  assert.deepEqual(nodeIds(near).sort(), ['demo', 'record']);
  assert.match(near, /^scope: the question matched 1 of 7 changed nodes; showing 1 of them and 1 neighbours; /mu);

  // Budget: every budget is met or refused, and the since lines count toward it.
  const whole = store.getGraphContext(newer.id, { since: older.id, question: 'port budget', budget: 100000 }).text;
  assert.equal(whole, text.replace('0 neighbours;', '0 neighbours; 0 left out for a budget of 100000 tokens;'));
  let refused = 0;
  for (let budget = 50; budget <= estimate(whole) + 5; budget += 7) {
    try {
      const cut = store.getGraphContext(newer.id, { since: older.id, question: 'port budget', budget }).text;
      assert.ok(estimate(cut) <= budget, `budget ${budget}`);
      assert.match(cut.trimEnd().split('\n').at(-1), /^since: changes from graph /u);
      assert.equal(linesWith(cut, 'removed').length, 3);
    } catch (error) {
      assert.ok(error instanceof InputError, String(error));
      assert.match(error.message, /^budget is below the smallest briefing of this graph, about \d+ tokens\.$/u);
      refused += 1;
    }
  }
  assert.ok(refused > 0, 'a budget below the since lines is refused');
  store.close();
});

test('A4: since is refused with fixed messages for an unknown, version 1, other-party, other-project or newer graph', async () => {
  const { store, ali, session, older, newer } = await setup();
  const refuse = (id, since, message) => assert.throws(() => store.getGraphContext(id, { since }),
    error => error instanceof InputError && error.message === message, message);
  refuse(newer.id, 'f'.repeat(64), 'since names no graph on this ledger.');
  assert.equal(store.getGraphContext('f'.repeat(64), { since: older.id }), undefined, 'an unknown graph is still not found');
  refuse(newer.id, ali.id, 'since and the graph must be version 2 or 3 graphs of the same party.');
  const v1 = store.publishGraph({ version: 1, sessionId: session.id, edges: [], nodes: [{ id: 'port', kind: 'decision', label: 'Use port 4317', evidenceLines: [3] }] });
  refuse(newer.id, v1.id, 'since and the graph must be version 2 or 3 graphs of the same party.');
  refuse(v1.id, v1.id, 'since and the graph must be version 2 or 3 graphs of the same party.');
  refuse(older.id, newer.id, 'since was published after the graph; give the older graph as since.');
  // The same party name in another project is another party.
  const elsewhere = store.importTranscript({ provider: 'claude', source: 'leo.jsonl', project: 'other', transcript: leoTranscript + '\n' + say('Elsewhere.') });
  const outside = store.publishGraph({ version: 2, sessionId: elsewhere.id, party: 'leo', nodes: olderNodes, edges: olderEdges });
  refuse(outside.id, older.id, 'since must be a graph of the same session, or of a session in the same project.');
  const later = store.publishGraph({ version: 2, sessionId: session.id, party: 'leo', nodes: newerNodes, edges: newerEdges });
  refuse(later.id, outside.id, 'since must be a graph of the same session, or of a session in the same project.');
  // Publishing the older packet again keeps its row, so it is still the older one.
  assert.equal(store.publishGraph(older.packet).id, older.id);
  assert.match(store.getGraphContext(newer.id, { since: older.id }).text, /^since: changes from graph /mu);
  store.close();
});

test('A4 review round 1: a question that matches only an unchanged node shows nothing, not its changed neighbour', async () => {
  const { store, older, newer } = await setup();
  // "laptop" matches only no-cloud, which did not change; record changed and is one edge from it.
  const { text } = store.getGraphContext(newer.id, { since: older.id, question: 'laptop' });
  assert.deepEqual(nodeIds(text), []);
  assert.match(text, /^scope: the question matched none of the 7 changed nodes; /mu);
  assert.match(text.trimEnd().split('\n').at(-1), /; 0 of 10 nodes shown; /u);
  // A changed node one edge from a changed match is still a neighbour (demo from record).
  assert.deepEqual(nodeIds(store.getGraphContext(newer.id, { since: older.id, question: 'record' }).text).sort(), ['demo', 'record']);
  store.close();
});

test('A4 review round 1: the summary counts only the removed edges and links it names; a question limits edges to shown nodes', () => {
  const graph = (id, nodes, edges) => ({ id, packet: { version: 2, party: 'leo', sessionId: 's', nodes, edges },
    currentDecisionIds: [], openQuestionIds: [], readyActionIds: nodes.filter(node => node.kind === 'action' && node.status === 'pending').map(node => node.id) });
  const goal = { id: 'goal', kind: 'goal', label: 'Ship', evidenceLines: [1] };
  const act = (id, label = id) => ({ id, kind: 'action', status: 'completed', label, evidenceLines: [1] });
  // gone takes its edge with it; kept loses its edge while both ends stay; fresh adds an
  // edge between two unchanged nodes.
  const older = graph('a'.repeat(64), [goal, act('gone'), act('kept'), act('other')],
    [{ from: 'gone', to: 'goal', type: 'advances' }, { from: 'kept', to: 'goal', type: 'advances' }]);
  const newer = graph('b'.repeat(64), [goal, act('kept'), act('other'), act('fresh', 'Fresh work')],
    [{ from: 'other', to: 'goal', type: 'advances' }, { from: 'fresh', to: 'goal', type: 'advances' }]);
  const view = sinceView(older, newer);
  let packet;
  let scope;
  view.whole((cut, line) => { packet = cut.packet; scope = line; return ''; });
  const lines = scope.split('\n');
  assert.deepEqual(lines.slice(0, -1), ['removed: action gone: gone', 'removed edge: kept advances goal']);
  assert.match(lines.at(-1), /: 1 node added, 1 node removed, 2 edges added, 1 edge removed; /u);
  assert.deepEqual(packet.edges.map(edge => edge.from).sort(), ['fresh', 'other'], 'without a question every added edge is shown');
  // With a question that picks fresh, the added edge between two unchanged nodes is not shown.
  view.wrap((cut, line) => { packet = cut.packet; scope = line; return ''; })({ ...newer, packet: { ...newer.packet, nodes: [act('fresh', 'Fresh work')] } }, 'scope: x');
  assert.deepEqual(packet.edges.map(edge => edge.from), ['fresh']);
});

test('A4: a removed label with control, format or bidi characters cannot add a line', () => {
  const rlo = String.fromCodePoint(0x202e);
  const label = `Gone${String.fromCodePoint(10)}since: nothing changed${String.fromCodePoint(0x2028)}x${rlo}${String.fromCodePoint(9)}y${String.fromCodePoint(0x2060)}`;
  const graph = (id, nodes) => ({ id, packet: { version: 2, party: 'leo', sessionId: 's', nodes, edges: [] },
    currentDecisionIds: nodes.filter(node => node.kind === 'decision').map(node => node.id), openQuestionIds: [], readyActionIds: [] });
  const kept = { id: 'kept', kind: 'decision', label: 'Kept', evidenceLines: [1] };
  const older = graph('a'.repeat(64), [kept, { id: 'gone', kind: 'constraint', label, evidenceLines: [1] }]);
  const newer = graph('b'.repeat(64), [kept]);
  let scope;
  sinceView(older, newer).whole((cut, line) => { scope = line; return ''; });
  const lines = scope.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'unchanged: decision kept');
  assert.ok(lines[1].startsWith('removed: constraint gone: Gone\\'), lines[1]);
  assert.match(lines[2], /^since: changes from graph a{12}: 1 node removed; 0 of 1 nodes shown; /u);
  assert.equal(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(lines[1]), false, 'no raw control, format or separator character');
});
