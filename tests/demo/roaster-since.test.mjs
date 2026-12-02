import assert from 'node:assert/strict';
import test from 'node:test';
import { roasterTranscript } from '../../demo/roaster.mjs';
import { openStore } from '../../src/store.mjs';
import { linesWith, nodeIds } from '../helpers/since-fixture.mjs';

// Card A4, the measured row (docs/evals.md, "A4"): the D4 roaster chat at three points,
// and the briefing of what changed between them. Synthetic data only.
const chat = roasterTranscript(0).split('\n');
/** The chat up to and including the reply to the user turn that holds the words. */
const upTo = words => chat.slice(0, chat.findIndex(line => line.includes('"role":"user"') && line.includes(words)) + 2);
// Three points in the chat: the client's first word, a later word, and the final word.
const stages = [upTo('ordering online'), upTo('Bean Club'), chat];
/** The lines of the user turn that holds the words, and of the reply after it. */
const cite = (lines, words) => {
  const index = lines.findIndex(line => line.includes('"role":"user"') && line.includes(words));
  assert.ok(index >= 0, words);
  return [index + 1, index + 2];
};

/** The graph an agent would publish at a stage (1, 2 or 3) of the chat. */
function packet(stage, sessionId) {
  const lines = stages[stage - 1];
  const node = (from, to, id, kind, label, words, more = {}) => (stage >= from && stage <= to
    ? [{ id, kind, label, evidenceLines: [words].flat().flatMap(word => cite(lines, word)), ...more }] : []);
  const oat = stage === 3 ? '$5.25' : '$5.00';
  return { version: 2, sessionId, party: 'roaster',
    nodes: [
      ...node(1, 3, 'site', 'goal', 'A one-page website for Tidewater Roast Co.', 'one-page website'),
      ...node(1, 3, 'tagline', 'decision', 'The tagline is "Roasted slow, poured fresh." exactly as written', 'Our tagline'),
      ...node(1, 3, 'address', 'decision', 'The address is 41 Harbor Lane, Portland, Maine', '41 Harbor Lane'),
      ...node(1, 3, 'font', 'decision', 'Headings use the font Fraunces', 'Fraunces'),
      ...node(1, 3, 'blend', 'decision', 'Feature the Harbor Fog blend', 'Harbor Fog'),
      ...node(1, 3, 'colour-green', 'decision', 'The brand colour is forest green, #2F5D50', 'forest green'),
      ...node(1, 3, 'hours-daily', 'decision', 'Open every day from 7:00 to 17:00', 'open every day'),
      ...node(1, 3, 'menu', 'decision', `The menu lists Espresso $3.25, Cortado $4.00, Oat latte ${oat} and Cold brew $4.75`,
        stage === 3 ? ['four drinks', 'Oat milk went up'] : 'four drinks'),
      ...node(1, 3, 'build', 'action', 'Build the one-page site', 'one-page website', { status: 'pending' }),
      ...node(1, 1, 'wholesale', 'decision', 'Add a wholesale page with a contact form', 'wholesale page'),
      ...node(1, 2, 'order-button', 'decision', 'Add an "Order online" button', 'ordering online'),
      ...node(2, 3, 'colour', 'decision', 'The brand colour is terracotta, #C65D3B', 'terracotta'),
      ...node(2, 3, 'contact', 'decision', 'Phone (207) 555-0143, email hello@tidewater.example', '555-0143'),
      ...node(2, 3, 'bean-club', 'offer', 'The Bean Club: $18 a month, a bag of fresh beans every month', 'Bean Club'),
      ...node(2, 3, 'no-wholesale', 'constraint', 'No wholesale section or form on the site', 'drop it'),
      ...node(3, 3, 'hours', 'decision', 'Open 7:00 to 15:00, closed on Tuesdays', 'closed on Tuesdays'),
      ...node(3, 3, 'no-gluten-free', 'constraint', 'Never say gluten-free anywhere on the site', 'gluten-free'),
      ...node(3, 3, 'no-ordering', 'constraint', 'No online ordering and no order button for now', 'hold off on online ordering'),
      ...node(3, 3, 'tone', 'goal', 'Warm and welcoming, like walking into the shop', 'warm and welcoming'),
    ],
    edges: [
      { from: 'build', to: 'site', type: 'advances' },
      ...(stage >= 2 ? [{ from: 'colour', to: 'colour-green', type: 'supersedes' }, { from: 'no-wholesale', to: 'build', type: 'constrains' }] : []),
      ...(stage === 3 ? [{ from: 'hours', to: 'hours-daily', type: 'supersedes' }, { from: 'no-gluten-free', to: 'build', type: 'constrains' },
        { from: 'no-ordering', to: 'build', type: 'constrains' }] : []),
    ] };
}

test('A4 measured: the roaster chat, the briefing of what changed against the full briefing', () => {
  const store = openStore(':memory:');
  // The usual flow: the chat is imported and a graph published; the chat grows, it is
  // imported again (a new session in the same project) and a new graph is published.
  const sessions = stages.map(lines => store.importTranscript({ provider: 'claude', source: 'roaster-chat.jsonl', transcript: lines.join('\n') }));
  assert.equal(new Set(sessions.map(session => session.id)).size, 3);
  const [first, later, final] = sessions.map((session, index) => store.publishGraph(packet(index + 1, session.id)));
  const full = store.getGraphContext(final.id);
  const measure = context => ({ tokens: context.meter.graphTokens, share: context.meter.since.share, shown: nodeIds(context.text).length });
  const lineOf = (context, id) => context.text.split('\n').find(line => line.startsWith(`- ${id}`)) ?? '';

  // A: a reader that has the first word reads the final word. 11 of 17 nodes are shown.
  const since = store.getGraphContext(final.id, { since: first.id });
  // Every changed fact has its node line.
  const changed = [
    ['colour', /terracotta, #C65D3B/u], ['hours', /7:00 to 15:00, closed on Tuesdays/u], ['menu', /Oat latte \$5\.25/u],
    ['no-wholesale', /No wholesale section or form/u], ['no-ordering', /No online ordering and no order button/u],
    ['no-gluten-free', /Never say gluten-free/u], ['bean-club', /Bean Club: \$18 a month/u],
    ['contact', /\(207\) 555-0143, email hello@tidewater\.example/u], ['tone', /Warm and welcoming/u],
  ];
  for (const [id, fact] of changed) assert.match(lineOf(since, id), fact, id);
  // Each replaced decision is shown as superseded or named as removed; the oat latte is relabelled.
  assert.match(lineOf(since, 'colour-green'), /forest green, #2F5D50/u);
  assert.match(lineOf(since, 'hours-daily'), /every day from 7:00 to 17:00/u);
  assert.ok(since.text.includes('- colour supersedes colour-green') && since.text.includes('- hours supersedes hours-daily'));
  assert.deepEqual(linesWith(since.text, 'removed:'), [
    'removed: decision order-button: Add an "Order online" button',
    'removed: decision wholesale: Add a wholesale page with a contact form',
  ]);
  assert.ok(!since.text.includes('$5.00'), 'the old oat latte price is gone');
  // The new constraints act on a node that did not change: their edges are shown anyway.
  for (const id of ['no-wholesale', 'no-gluten-free', 'no-ordering']) assert.ok(since.text.includes(`- ${id} constrains build`), id);
  // Nothing unchanged has a node line, and each unchanged current decision is named once, by ID.
  assert.deepEqual(nodeIds(since.text).sort(), [...changed.map(([id]) => id), 'colour-green', 'hours-daily'].sort());
  assert.deepEqual(linesWith(since.text, 'unchanged:'), ['unchanged: decision address, blend, font, tagline']);
  assert.deepEqual(linesWith(since.text, 'left out:'), []);
  assert.match(since.text, /; citations not compared, the graphs cite different sessions; /u);

  // B: a reader that has the later word reads the final word. 6 of 17 nodes are shown.
  const recent = store.getGraphContext(final.id, { since: later.id });
  const late = [['hours', /closed on Tuesdays/u], ['hours-daily', /17:00/u], ['menu', /Oat latte \$5\.25/u],
    ['no-gluten-free', /gluten-free/u], ['no-ordering', /No online ordering/u], ['tone', /Warm/u]];
  for (const [id, fact] of late) assert.match(lineOf(recent, id), fact, id);
  assert.deepEqual(nodeIds(recent.text).sort(), late.map(([id]) => id).sort());
  assert.deepEqual(linesWith(recent.text, 'removed:'), ['removed: decision order-button: Add an "Order online" button']);
  assert.deepEqual(linesWith(recent.text, 'unchanged:'),
    ['unchanged: constraint no-wholesale', 'unchanged: decision address, blend, colour, contact, font, tagline']);
  // In both, every node of the full briefing has a node line or is named as unchanged,
  // except the unchanged nodes of a kind G9c does not name: a goal, an action, an offer,
  // and a decision that was already superseded in the graph the reader has.
  const unnamed = new Map([[since, ['site', 'build']], [recent, ['site', 'build', 'bean-club', 'colour-green']]]);
  for (const context of [since, recent]) {
    const named = linesWith(context.text, 'unchanged:').flatMap(line => line.split(' ').slice(2).map(id => id.replace(',', '')));
    const missing = nodeIds(full.text).filter(id => !nodeIds(context.text).includes(id) && !named.includes(id));
    assert.deepEqual(missing.sort(), unnamed.get(context).sort());
  }

  // The recorded measurement (estimated tokens, ceil(characters / 4)).
  // When most of the graph changed (A) the briefing of what changed is no smaller than
  // the whole graph, and its meter says so.
  assert.equal(full.meter.graphTokens, 458);
  assert.deepEqual(measure(since), { tokens: 469, share: 1.024, shown: 11 });
  assert.deepEqual(measure(recent), { tokens: 352, share: 0.769, shown: 6 });
  store.close();
});
