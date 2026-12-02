// Card A6: a room for newer snapshots takes over the choices people made in an earlier room
// of the same two sessions and parties, on links whose end nodes kept their hash. Synthetic
// transcripts and parties only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { schemaVersion } from '../../src/migrate.mjs';
import { maxEarlierRooms } from '../../src/room-carry.mjs';
import { InputError, openStore } from '../../src/store.mjs';
import { claude, count, ledger, pair, relink, restore, send, state, sync, uuid, viaFile } from '../helpers/room-sync.mjs';

const cite = (line, s) => [{ message: `u:${uuid(line, s)}` }];
const anaNodes = [
  { id: 'port', kind: 'decision', label: 'Port 4317', evidence: cite(1, 'a') },
  { id: 'ship', kind: 'action', status: 'pending', label: 'Ship Friday', evidence: cite(2, 'a') },
];
const benNodes = [
  { id: 'client', kind: 'action', status: 'pending', label: 'Client calls 4317', evidence: cite(1, 'b') },
  { id: 'uses', kind: 'decision', label: 'Client uses 4317', evidence: cite(2, 'b') },
];
const benLinks = graphId => [{ from: 'client', graph: graphId, to: 'ship', type: 'matches' }, { from: 'uses', graph: graphId, to: 'port', type: 'conflicts' }];
const relabel = (nodes, id, label) => nodes.map(node => (node.id === id ? { ...node, label } : node));
const extra = n => ({ id: `note-${n}`, kind: 'decision', label: `Note ${n}`, evidence: cite(2, 'a') });
const of = (room, type) => room.proposals.find(proposal => proposal.type === type);

/** One ledger that made both graphs (as before R1): a room with a match and a conflict. */
function solo(t, version = 3) {
  const one = ledger(t, 'solo');
  const { store } = one;
  const sa = store.importTranscript({ provider: 'claude', source: 'ana.jsonl', transcript: claude([['user', 'Ana: port 4317.'], ['assistant', 'Ship Friday.']], 'a') });
  const sb = store.importTranscript({ provider: 'claude', source: 'ben.jsonl', transcript: claude([['user', 'Ben: client calls 4317.'], ['assistant', 'Uses 4317.']], 'b') });
  const lines = nodes => (version === 3 ? nodes : nodes.map(({ evidence, ...node }, index) => ({ ...node, evidenceLines: [Math.min(index + 1, 2)] })));
  const ana = nodes => store.publishGraph({ version, sessionId: sa.id, party: 'ana', edges: [], nodes: lines(nodes) });
  const ben = (nodes, graphId) => store.publishGraph({ version, sessionId: sb.id, party: 'ben', edges: [], nodes: lines(nodes), links: benLinks(graphId) });
  const ga = ana(anaNodes);
  const gb = ben(benNodes, ga.id);
  const room = store.openRoom({ graphIds: [ga.id, gb.id] });
  const decide = (roomId, type, party, choice) => store.decide(roomId, { proposalId: of(store.getRoom(roomId), type).id, party, choice });
  return { ...one, ana, ben, ga, gb, room, decide };
}

/** Both parties choose on both proposals: the match is agreed, the conflict rejected. */
function chooseAll({ decide, room }) {
  decide(room.id, 'matches', 'ana', 'confirm');
  decide(room.id, 'matches', 'ben', 'confirm');
  decide(room.id, 'conflicts', 'ana', 'confirm');
  decide(room.id, 'conflicts', 'ben', 'reject');
}

test('A6: after a republish with one changed node, unchanged proposals keep both choices and the changed one starts again', t => {
  const fixture = solo(t);
  const { store, ana, ben, room, path } = fixture;
  chooseAll(fixture);
  const before = store.getRoom(room.id);
  const ga2 = ana(relabel(anaNodes, 'port', 'Port 4318'));
  const gb2 = ben(benNodes, ga2.id);
  const next = store.openRoom({ graphIds: [ga2.id, gb2.id] });
  assert.notEqual(next.id, room.id);

  const match = of(next, 'matches');
  assert.deepEqual(match.choices, { ana: 'confirm', ben: 'confirm' });
  assert.equal(match.state, 'agreed');
  assert.deepEqual(match.carry, {
    ana: { outcome: 'carried', choice: 'confirm', fromRoomId: room.id },
    ben: { outcome: 'carried', choice: 'confirm', fromRoomId: room.id },
  });
  const conflict = of(next, 'conflicts');
  assert.deepEqual(conflict.choices, { ana: null, ben: null });
  assert.equal(conflict.state, 'proposed');
  assert.deepEqual(conflict.carry, {
    ana: { outcome: 'reset', choice: 'confirm', fromRoomId: room.id, reason: 'to' },
    ben: { outcome: 'reset', choice: 'reject', fromRoomId: room.id, reason: 'to' },
  });
  assert.deepEqual(next.carry, { carried: 2, reset: 2 });
  assert.deepEqual(next.agreedProposalIds, [match.id]);
  assert.deepEqual(store.getRoom(room.id).proposals, before.proposals, 'the old room keeps its choices');

  // Opening it again or reading it carries nothing again.
  const rows = () => [count({ path }, 'SELECT count(*) AS n FROM room_choice_log'), count({ path }, 'SELECT count(*) AS n FROM room_carries')];
  const settled = rows();
  assert.deepEqual(settled, [6, 4]);
  assert.deepEqual(store.openRoom({ graphIds: [gb2.id, ga2.id] }), next);
  assert.deepEqual(store.getRoom(next.id), next);
  assert.deepEqual(rows(), settled);

  // A choice made in the new room is the person's own again: its mark goes.
  const made = store.decide(next.id, { proposalId: conflict.id, party: 'ana', choice: 'reject' });
  assert.deepEqual(of(made, 'conflicts').carry, { ben: { outcome: 'reset', choice: 'reject', fromRoomId: room.id, reason: 'to' } });
  assert.deepEqual(made.carry, { carried: 2, reset: 1 });
  const again = store.decide(next.id, { proposalId: match.id, party: 'ben', choice: 'confirm' });
  assert.deepEqual(Object.keys(of(again, 'matches').carry), ['ana']);
});

test('A6: the mark names the end that changed, and a new link carries nothing', t => {
  const fixture = solo(t);
  const { store, ben, ga, room } = fixture;
  chooseAll(fixture);
  // Ben changes the node his conflict starts from, and adds nothing else; Ana's graph stays.
  const gb2 = ben(relabel(benNodes, 'uses', 'Client uses 4318'), ga.id);
  const next = store.openRoom({ graphIds: [ga.id, gb2.id] });
  assert.equal(of(next, 'conflicts').carry.ana.reason, 'from');
  assert.equal(of(next, 'conflicts').state, 'proposed');
  assert.equal(of(next, 'matches').state, 'agreed');
  // The same nodes under another link type are another proposal: nothing is carried to it.
  const gb3 = store.publishGraph({ ...store.getGraph(gb2.id).packet, links: [{ from: 'client', graph: ga.id, to: 'ship', type: 'conflicts' }] });
  const other = store.openRoom({ graphIds: [ga.id, gb3.id] });
  assert.equal(other.proposals.length, 1);
  assert.deepEqual(other.proposals[0].choices, { ana: null, ben: null });
  assert.equal(other.carry, undefined);
  assert.equal(other.proposals[0].carry, undefined);
  assert.notEqual(other.id, room.id);
});

test('A6: a room opened in between, with no links yet, does not break the chain', t => {
  const fixture = solo(t);
  const { store, ana, ben, gb, room } = fixture;
  chooseAll(fixture);
  const ga2 = ana([...anaNodes, extra(1)]);
  const between = store.openRoom({ graphIds: [ga2.id, gb.id] });
  assert.deepEqual(between.proposals, [], 'Ben\'s links still name the older snapshot');
  assert.equal(between.carry, undefined);
  const gb2 = ben(benNodes, ga2.id);
  const next = store.openRoom({ graphIds: [ga2.id, gb2.id] });
  assert.equal(of(next, 'matches').state, 'agreed');
  assert.equal(of(next, 'conflicts').state, 'rejected');
  assert.equal(of(next, 'matches').carry.ana.fromRoomId, room.id);
  assert.deepEqual(next.carry, { carried: 4, reset: 0 });
});

test('A6: the latest room a person chose in decides, even when an older one has the same content', t => {
  const fixture = solo(t);
  const { store, ana, ben, decide, room } = fixture;
  decide(room.id, 'conflicts', 'ana', 'confirm');
  const ga2 = ana(relabel(anaNodes, 'port', 'Port 4318'));
  const second = store.openRoom({ graphIds: [ga2.id, ben(benNodes, ga2.id).id] });
  assert.equal(of(second, 'conflicts').choices.ana, null);
  decide(second.id, 'conflicts', 'ana', 'reject');
  // Back to the first label: a new snapshot (one more node) with the first room's content.
  const ga3 = ana([...anaNodes, extra(2)]);
  const third = store.openRoom({ graphIds: [ga3.id, ben(benNodes, ga3.id).id] });
  assert.equal(of(third, 'conflicts').choices.ana, null, 'her last word was on other content');
  assert.deepEqual(of(third, 'conflicts').carry.ana, { outcome: 'reset', choice: 'reject', fromRoomId: second.id, reason: 'to' });
});

test('A6: a later reject in an older room wins over an earlier confirm carried into a newer room', t => {
  // Review round 2: the choice made last decides, not the room opened last.
  const fixture = solo(t);
  const { store, ana, ben, decide, room } = fixture;
  decide(room.id, 'matches', 'ana', 'confirm');
  decide(room.id, 'matches', 'ben', 'confirm');
  const ga2 = ana([...anaNodes, extra(1)]);
  const second = store.openRoom({ graphIds: [ga2.id, ben(benNodes, ga2.id).id] });
  assert.equal(of(second, 'matches').state, 'agreed');
  // Ana goes back to the first room and rejects the same content: her last word.
  decide(room.id, 'matches', 'ana', 'reject');
  const ga3 = ana([...anaNodes, extra(2)]);
  const third = store.openRoom({ graphIds: [ga3.id, ben(benNodes, ga3.id).id] });
  assert.deepEqual(of(third, 'matches').choices, { ana: 'reject', ben: 'confirm' });
  assert.equal(of(third, 'matches').state, 'rejected');
  assert.equal(of(third, 'matches').carry.ana.fromRoomId, room.id);
  assert.deepEqual(third.agreedProposalIds, []);
});

test('A6: an older pair opened late takes the choices made last, whatever room they are in', t => {
  const fixture = solo(t);
  const { store, ana, ben, decide, room, ga, gb } = fixture;
  decide(room.id, 'matches', 'ana', 'confirm');
  const ga2 = ana([...anaNodes, extra(1)]);
  const gb2 = ben(benNodes, ga2.id);
  const second = store.openRoom({ graphIds: [ga2.id, gb2.id] });
  decide(second.id, 'matches', 'ana', 'reject');
  // A third pair of snapshots of the same sessions, opened after both: the reject is the last word.
  const ga3 = ana([...anaNodes, extra(2)]);
  const third = store.openRoom({ graphIds: [ga3.id, ben(benNodes, ga3.id).id] });
  assert.equal(of(third, 'matches').choices.ana, 'reject');
  void ga; void gb;
});

test('A6: an earlier room of the same parties in another session, or a renamed node, carries nothing', t => {
  // Review round 2: the session guard and the node IDs are what make a link the same.
  const fixture = solo(t);
  const { store, ana, decide, room, ga } = fixture;
  decide(room.id, 'matches', 'ana', 'confirm');
  decide(room.id, 'matches', 'ben', 'confirm');
  // Ben's party name in another transcript, with the same nodes and link content.
  const other = store.importTranscript({ provider: 'claude', source: 'ben-2.jsonl', transcript: claude([['user', 'Ben: client calls 4317.'], ['assistant', 'Uses 4317.']], 'c') });
  const elsewhere = store.publishGraph({ version: 3, sessionId: other.id, party: 'ben', edges: [],
    nodes: benNodes.map((node, index) => ({ ...node, evidence: cite(index + 1, 'c') })), links: benLinks(ga.id) });
  const foreign = store.openRoom({ graphIds: [ga.id, elsewhere.id] });
  assert.deepEqual(of(foreign, 'matches').choices, { ana: null, ben: null });
  assert.equal(foreign.carry, undefined);
  // Ana renames the node the match points at, with the same content.
  const ga2 = ana(anaNodes.map(node => (node.id === 'ship' ? { ...node, id: 'ship-friday' } : node)));
  const gb2 = store.publishGraph({ ...store.getGraph(fixture.gb.id).packet, links: [{ from: 'client', graph: ga2.id, to: 'ship-friday', type: 'matches' }] });
  const renamed = store.openRoom({ graphIds: [ga2.id, gb2.id] });
  assert.deepEqual(of(renamed, 'matches').choices, { ana: null, ben: null });
  assert.equal(renamed.carry, undefined);
});

test('A6: a failure while carrying leaves no room, and a failed decision leaves its mark and choice as they were', t => {
  // Review round 2: the room insert and the carry, and a choice and its mark, are one write.
  const fixture = solo(t);
  const { ana, ben, decide, room } = fixture;
  chooseAll(fixture);
  const ga2 = ana(relabel(anaNodes, 'port', 'Port 4318'));
  const gb2 = ben(benNodes, ga2.id);
  let store = restore(fixture, `CREATE TRIGGER fail_carry BEFORE INSERT ON room_carries BEGIN SELECT RAISE(ABORT, 'test failure'); END;`);
  try {
    assert.throws(() => store.openRoom({ graphIds: [ga2.id, gb2.id] }), /test failure/u);
    assert.equal(store.listRooms({ limit: 10 }).rooms.length, 1, 'only the first room exists');
  } finally {
    store.close();
  }
  store = restore({ path: fixture.path, store: { close() {} } }, 'DROP TRIGGER fail_carry;');
  try {
    const next = store.openRoom({ graphIds: [ga2.id, gb2.id] });
    assert.deepEqual(next.carry, { carried: 2, reset: 2 }, 'the room is made and filled once the failure is gone');
    const conflict = of(next, 'conflicts').id;
    store.close();
    store = restore({ path: fixture.path, store: { close() {} } }, `CREATE TRIGGER fail_clear BEFORE DELETE ON room_carries BEGIN SELECT RAISE(ABORT, 'test failure'); END;`);
    assert.throws(() => store.decide(next.id, { proposalId: conflict, party: 'ana', choice: 'reject' }), /test failure/u);
    const after = of(store.getRoom(next.id), 'conflicts');
    assert.equal(after.choices.ana, null, 'the choice was not stored without its mark going');
    assert.equal(after.carry.ana.outcome, 'reset');
  } finally {
    store.close();
  }
  void decide; void room;
});

test('A6: version 2 graphs have no node hashes, so a new room starts empty as before', t => {
  const fixture = solo(t, 2);
  const { store, ana, ben, path } = fixture;
  chooseAll(fixture);
  const ga2 = ana([...anaNodes, extra(1)]);
  const next = store.openRoom({ graphIds: [ga2.id, ben(benNodes, ga2.id).id] });
  assert.equal(next.proposals.length, 2);
  for (const proposal of next.proposals) {
    assert.deepEqual(proposal.choices, { ana: null, ben: null });
    assert.equal(proposal.state, 'proposed');
    assert.equal(proposal.carry, undefined);
  }
  assert.equal(next.carry, undefined);
  assert.equal(count({ path }, 'SELECT count(*) AS n FROM room_carries'), 0);
  assert.equal(count({ path }, 'SELECT count(*) AS n FROM room_choice_log'), 4);
});

test('A6: a version 3 room after a version 2 room carries nothing and marks nothing: the earlier content cannot be compared', t => {
  const fixture = solo(t, 2);
  const { store, ga, gb } = fixture;
  chooseAll(fixture);
  const three = packet => ({ ...packet, version: 3, nodes: packet.nodes.map(({ evidenceLines, ...node }) => ({ ...node, evidence: [{ message: `u:${uuid(evidenceLines[0], packet.party === 'ana' ? 'a' : 'b')}` }] })) });
  const ga3 = store.publishGraph(three(store.getGraph(ga.id).packet));
  const gb3 = store.publishGraph({ ...three(store.getGraph(gb.id).packet), links: benLinks(ga3.id) });
  const next = store.openRoom({ graphIds: [ga3.id, gb3.id] });
  assert.deepEqual(next.agreedProposalIds, []);
  assert.deepEqual(of(next, 'matches').choices, { ana: null, ben: null });
  // Codex round 1: no hashes on the earlier room means no mark either, not a reset.
  assert.equal(of(next, 'matches').carry, undefined);
  assert.equal(next.carry, undefined);
  assert.equal(count(fixture, 'SELECT count(*) AS n FROM room_carries'), 0);
});

test('A6: a choice in a room without hashes is the last word of that party, so an older hashed room is not used', t => {
  const fixture = solo(t);
  const { store, ga, gb, decide, room, path } = fixture;
  decide(room.id, 'matches', 'ana', 'confirm');
  const packet = store.getGraph(ga.id).packet;
  const ga2 = store.publishGraph({ ...packet, nodes: [...packet.nodes, extra(1)] });
  const gb2 = store.publishGraph({ ...store.getGraph(gb.id).packet, links: benLinks(ga2.id) });
  const middle = store.openRoom({ graphIds: [ga2.id, gb2.id] });
  assert.equal(of(middle, 'matches').choices.ana, 'confirm');
  decide(middle.id, 'matches', 'ana', 'reject');
  const ga3 = store.publishGraph({ ...packet, nodes: [...packet.nodes, extra(2)] });
  const gb3 = store.publishGraph({ ...store.getGraph(gb.id).packet, links: benLinks(ga3.id) });
  store.close();
  // The middle snapshots as a version 3 graph stored before P2c holds them: no node hashes.
  const raw = new DatabaseSync(path);
  for (const id of [ga2.id, gb2.id]) {
    const payload = JSON.parse(raw.prepare('SELECT payload FROM graphs WHERE id = ?').get(id).payload);
    assert.ok(Array.isArray(payload.nodeHashes));
    delete payload.nodeHashes;
    raw.prepare('UPDATE graphs SET payload = ? WHERE id = ?').run(JSON.stringify(payload), id);
  }
  raw.close();
  const reopened = openStore(path);
  try {
    const next = reopened.openRoom({ graphIds: [ga3.id, gb3.id] });
    assert.equal(of(next, 'matches').choices.ana, null, 'her reject there is not replaced by the older confirm');
    assert.equal(next.carry, undefined);
  } finally {
    reopened.close();
  }
});

/** Both machines republish (Ana's port label changes when `label` is given), exchange parcels and open the new room. */
function republish({ a, b, ga, gb }, label) {
  const packet = a.store.getGraph(ga.id).packet;
  const ga2 = a.store.publishGraph({ ...packet, nodes: label ? relabel(packet.nodes, 'port', label) : [...packet.nodes, extra(1)] });
  send(a, b, ga2.id);
  const gb2 = b.store.publishGraph({ ...b.store.getGraph(gb.id).packet, links: benLinks(ga2.id) });
  send(b, a, gb2.id);
  const onA = a.store.openRoom({ graphIds: [ga2.id, gb2.id] });
  const onB = b.store.openRoom({ graphIds: [ga2.id, gb2.id] });
  assert.equal(onA.id, onB.id);
  return { ga2, gb2, onA, onB, nextId: onA.id };
}

test('A6: carried choices travel with room push and room pull like made ones', t => {
  const fixture = pair(t);
  const { a, b, roomId } = fixture;
  const match = of(a.store.getRoom(roomId), 'matches').id;
  a.store.decide(roomId, { proposalId: match, party: 'ana', choice: 'confirm' });
  b.store.decide(roomId, { proposalId: match, party: 'ben', choice: 'confirm' });
  sync(a, b, roomId);
  sync(b, a, roomId);
  assert.equal(state(a.store, roomId, match).state, 'agreed');
  const head = a.store.verifyReviews();

  const { onA, onB, nextId } = republish(fixture);
  // Before any sync each machine holds only its own party's carried choice.
  assert.deepEqual(of(onA, 'matches').choices, { ana: 'confirm', ben: null });
  assert.deepEqual(of(onA, 'matches').carry, { ana: { outcome: 'carried', choice: 'confirm', fromRoomId: roomId } });
  assert.equal(of(onA, 'matches').state, 'proposed');
  assert.equal(of(onA, 'matches').syncedChoices, undefined, 'a pulled choice is not copied');
  assert.deepEqual(of(onB, 'matches').choices, { ana: null, ben: 'confirm' });
  assert.equal(of(onB, 'matches').state, 'proposed');

  const update = a.store.buildRoomUpdate(nextId).update;
  assert.equal(update.version, 1);
  assert.deepEqual(update.choices, [{ seq: 1, proposalId: of(onA, 'matches').id, party: 'ana', choice: 'confirm' }]);
  assert.deepEqual(Object.keys(update.choices[0]), ['seq', 'proposalId', 'party', 'choice'], 'no carried mark in the update');
  assert.equal(b.store.receiveRoomUpdate(viaFile(update)).choices, 1);
  sync(b, a, nextId);
  for (const machine of [a, b]) {
    const proposal = of(machine.store.getRoom(nextId), 'matches');
    assert.equal(proposal.state, 'agreed');
    assert.deepEqual(proposal.choices, { ana: 'confirm', ben: 'confirm' });
  }
  assert.deepEqual(of(a.store.getRoom(nextId), 'matches').syncedChoices, { ben: 'confirm' });
  assert.deepEqual(of(b.store.getRoom(nextId), 'matches').syncedChoices, { ana: 'confirm' });
  assert.deepEqual(a.store.verifyReviews(), head);
});

test('A6: a pulled choice is never carried, and nothing carried or pulled agrees a proposal on its own', t => {
  const fixture = pair(t);
  const { a, b, roomId } = fixture;
  const before = a.store.getRoom(roomId);
  // Only Ben chose, on his machine; A holds his confirms as pulled data and no local choice.
  for (const proposal of before.proposals) b.store.decide(roomId, { proposalId: proposal.id, party: 'ben', choice: 'confirm' });
  sync(b, a, roomId);
  assert.deepEqual(of(a.store.getRoom(roomId), 'matches').choices, { ana: null, ben: 'confirm' });

  const { onA, nextId } = republish(fixture);
  for (const proposal of onA.proposals) {
    assert.deepEqual(proposal.choices, { ana: null, ben: null }, 'pulled data stays in the room it was pulled for');
    assert.equal(proposal.carry, undefined);
  }
  assert.equal(count(a, 'SELECT count(*) AS n FROM room_choices WHERE room_id = ?', nextId), 0);
  assert.equal(count(a, 'SELECT count(*) AS n FROM synced_room_choices WHERE room_id = ?', nextId), 0);

  // Ben's machine carried his own choices and pushes them: they count for Ben only.
  sync(b, a, nextId);
  const pulled = a.store.getRoom(nextId);
  assert.deepEqual(of(pulled, 'matches').choices, { ana: null, ben: 'confirm' });
  assert.deepEqual(pulled.agreedProposalIds, [], 'Ana has not confirmed in this browser');

  // A crafted update for the new room still cannot speak for this machine's own party (R3).
  const real = b.store.buildRoomUpdate(nextId, { full: true }).update;
  const forged = relink({ ...real, party: 'ana', choices: real.choices.map(entry => ({ ...entry, party: 'ana' })) });
  assert.throws(() => a.store.receiveRoomUpdate(viaFile(forged)), InputError);
  assert.deepEqual(a.store.getRoom(nextId).agreedProposalIds, []);

  // Only Ana's own confirm in this machine's browser route agrees it.
  a.store.decide(nextId, { proposalId: of(pulled, 'matches').id, party: 'ana', choice: 'confirm' });
  assert.deepEqual(a.store.getRoom(nextId).agreedProposalIds, [of(pulled, 'matches').id]);
});

test('A6: a proposal on a changed node is not agreed by what was carried or pulled before', t => {
  const fixture = pair(t);
  const { a, b, roomId } = fixture;
  const conflict = of(a.store.getRoom(roomId), 'conflicts').id;
  a.store.decide(roomId, { proposalId: conflict, party: 'ana', choice: 'confirm' });
  a.store.decide(roomId, { proposalId: conflict, party: 'ben', choice: 'confirm' });
  b.store.decide(roomId, { proposalId: conflict, party: 'ben', choice: 'confirm' });
  sync(a, b, roomId);
  sync(b, a, roomId);
  assert.equal(state(a.store, roomId, conflict).state, 'agreed');

  const { nextId } = republish(fixture, 'Port 4318');
  sync(a, b, nextId);
  sync(b, a, nextId);
  for (const machine of [a, b]) {
    const proposal = of(machine.store.getRoom(nextId), 'conflicts');
    assert.deepEqual(proposal.choices, { ana: null, ben: null });
    assert.equal(proposal.state, 'proposed');
    assert.deepEqual(machine.store.getRoom(nextId).agreedProposalIds, []);
  }
  assert.equal(of(a.store.getRoom(nextId), 'conflicts').carry.ana.reason, 'to');
  assert.equal(of(b.store.getRoom(nextId), 'conflicts').carry.ben.reason, 'to');

  // Codex round 1: on A someone had also recorded Ben's confirm in the old room, so A marks
  // Ben as undecided again. Ben decides on the changed node on his machine and pushes; on A
  // his choice now shows, so the mark is no longer true and is left out.
  assert.equal(of(a.store.getRoom(nextId), 'conflicts').carry.ben.reason, 'to');
  const proposalId = of(b.store.getRoom(nextId), 'conflicts').id;
  b.store.decide(nextId, { proposalId, party: 'ben', choice: 'confirm' });
  sync(b, a, nextId);
  const onA = a.store.getRoom(nextId);
  assert.deepEqual(of(onA, 'conflicts').choices, { ana: null, ben: 'confirm' });
  assert.deepEqual(Object.keys(of(onA, 'conflicts').carry), ['ana']);
  assert.deepEqual(onA.carry, { carried: 0, reset: 1 });
  assert.deepEqual(onA.agreedProposalIds, [], 'Ana still has to confirm the changed content herself');
});

test('A6: a dispute in the earlier room is not carried away', t => {
  const fixture = pair(t);
  const { a, b, roomId } = fixture;
  const match = of(a.store.getRoom(roomId), 'matches').id;
  // On A someone recorded a confirm for Ben; Ben's own machine says reject.
  a.store.decide(roomId, { proposalId: match, party: 'ana', choice: 'confirm' });
  a.store.decide(roomId, { proposalId: match, party: 'ben', choice: 'confirm' });
  b.store.decide(roomId, { proposalId: match, party: 'ben', choice: 'reject' });
  sync(b, a, roomId);
  assert.equal(state(a.store, roomId, match).state, 'disputed');

  const { onA } = republish(fixture);
  const proposal = of(onA, 'matches');
  assert.deepEqual(proposal.choices, { ana: 'confirm', ben: null });
  assert.equal(proposal.state, 'proposed', 'not agreed from the local confirm the other machine contradicted');
  assert.deepEqual(proposal.carry.ben, { outcome: 'reset', choice: 'confirm', fromRoomId: roomId, reason: 'disputed' });
  assert.equal(proposal.carry.ana.outcome, 'carried');
});

test('A6: a dispute is named even when the node also changed', t => {
  const fixture = pair(t);
  const { a, b, roomId } = fixture;
  const conflict = of(a.store.getRoom(roomId), 'conflicts').id;
  a.store.decide(roomId, { proposalId: conflict, party: 'ben', choice: 'confirm' });
  b.store.decide(roomId, { proposalId: conflict, party: 'ben', choice: 'reject' });
  sync(b, a, roomId);
  const { onA } = republish(fixture, 'Port 4318');
  assert.deepEqual(of(onA, 'conflicts').carry.ben, { outcome: 'reset', choice: 'confirm', fromRoomId: roomId, reason: 'disputed' });
});

const pulledRow = (roomId, proposalId, party) => `INSERT INTO synced_room_choices (origin, room_id, seq, proposal_id, party, choice)
  VALUES ('ffffffffffffffffffffffffffffffff', '${roomId}', 1, '${proposalId}', '${party}', 'reject')`;

test('A6: a pulled row for the own party of this machine is no dispute, as in the room view', t => {
  // Codex round 1. The view ignores such a row (R3), so the carry does too.
  const fixture = pair(t);
  const { a, roomId } = fixture;
  const match = of(a.store.getRoom(roomId), 'matches').id;
  a.store.decide(roomId, { proposalId: match, party: 'ana', choice: 'confirm' });
  a.store = restore(a, pulledRow(roomId, match, 'ana'));
  try {
    assert.equal(state(a.store, roomId, match).state, 'proposed', 'not disputed');
    const { onA } = republish(fixture);
    assert.deepEqual(of(onA, 'matches').carry, { ana: { outcome: 'carried', choice: 'confirm', fromRoomId: roomId } });
    assert.equal(of(onA, 'matches').choices.ana, 'confirm');
  } finally {
    a.store.close();
  }
});

test('A6: with the own party of this machine unknown, pulled rows are not counted, as in the room view', t => {
  const fixture = solo(t);
  const { decide, room, ga, gb } = fixture;
  decide(room.id, 'matches', 'ben', 'confirm');
  const match = of(fixture.store.getRoom(room.id), 'matches').id;
  // Both graphs were made here, so the ledger cannot tell which party is its own.
  const store = restore(fixture, pulledRow(room.id, match, 'ben'));
  try {
    assert.equal(of(store.getRoom(room.id), 'matches').state, 'proposed', 'the view does not call it disputed');
    const packet = store.getGraph(ga.id).packet;
    const ga2 = store.publishGraph({ ...packet, nodes: [...packet.nodes, extra(1)] });
    const gb2 = store.publishGraph({ ...store.getGraph(gb.id).packet, links: benLinks(ga2.id) });
    const next = store.openRoom({ graphIds: [ga2.id, gb2.id] });
    assert.deepEqual(of(next, 'matches').carry, { ben: { outcome: 'carried', choice: 'confirm', fromRoomId: room.id } });
  } finally {
    store.close();
  }
});

test('A6: the 32 most recently opened earlier rooms are read, and no more', t => {
  assert.equal(maxEarlierRooms, 32);
  const fixture = solo(t);
  const { store, ana, ben, decide, room } = fixture;
  decide(room.id, 'matches', 'ana', 'confirm');
  // Rooms with no choice between the first room and the next: 31 of them leave the first
  // room as the 32nd earlier one, which is still read (Codex round 1: both sides of the bound).
  let ga;
  for (let n = 1; n <= 31; n += 1) {
    ga = ana([...anaNodes, extra(n)]);
    store.openRoom({ graphIds: [ga.id, fixture.gb.id] });
  }
  const near = store.openRoom({ graphIds: [ga.id, ben(benNodes, ga.id).id] });
  assert.equal(of(near, 'matches').choices.ana, 'confirm', 'the 32nd earlier room is read');
  assert.equal(of(near, 'matches').carry.ana.fromRoomId, room.id);
  // That room now holds the choice. Thirty-two empty rooms after it put it out of reach.
  for (let n = 32; n <= 63; n += 1) {
    ga = ana([...anaNodes, extra(n)]);
    store.openRoom({ graphIds: [ga.id, fixture.gb.id] });
  }
  const far = store.openRoom({ graphIds: [ga.id, ben(benNodes, ga.id).id] });
  assert.equal(of(far, 'matches').choices.ana, null, 'the 33rd earlier room is beyond the bound');
  assert.equal(far.carry, undefined);
});

test('A6: schema version 10 adds the marks table to a version 9 file and keeps its choices', t => {
  assert.ok(schemaVersion >= 10, 'the carry step is version 10');
  const fixture = solo(t);
  chooseAll(fixture);
  const { path, room } = fixture;
  fixture.store.close();
  const raw = new DatabaseSync(path);
  raw.exec('DROP TABLE room_carries; PRAGMA user_version = 9;');
  raw.close();
  const store = openStore(path);
  try {
    assert.equal(of(store.getRoom(room.id), 'matches').state, 'agreed');
    assert.equal(store.getRoom(room.id).carry, undefined);
  } finally {
    store.close();
  }
  const check = new DatabaseSync(path, { readOnly: true });
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, schemaVersion);
  assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'room_carries'").get().n, 1);
  check.close();
});
