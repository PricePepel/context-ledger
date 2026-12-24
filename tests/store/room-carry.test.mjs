// Card A6: a room for newer snapshots takes over the choices people made in an earlier room
// of the same two sessions and parties, on links whose end nodes kept their hash. One ledger;
// the two-machine cases are in room-carry-sync.test.mjs. Synthetic transcripts and parties only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { schemaVersion } from '../../src/migrate.mjs';
import { openStore } from '../../src/store.mjs';
import { claude, count, restore, uuid } from '../helpers/room-sync.mjs';
import { cite, anaNodes, benNodes, benLinks, relabel, extra, of, solo, chooseAll, pulledRow } from '../helpers/room-carry.mjs';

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

test('A6: choosing the same again in an older room is the later word too', t => {
  // Review round 4 (medium): room_choice_log records changes only, so a repeated reject in
  // the older room was not seen and a newer confirm was carried and agreed.
  const fixture = solo(t);
  const { store, ana, ben, decide, room } = fixture;
  decide(room.id, 'matches', 'ana', 'reject');
  decide(room.id, 'matches', 'ben', 'confirm');
  const ga2 = ana([...anaNodes, extra(1)]);
  const second = store.openRoom({ graphIds: [ga2.id, ben(benNodes, ga2.id).id] });
  decide(second.id, 'matches', 'ana', 'confirm');
  decide(room.id, 'matches', 'ana', 'reject');
  const ga3 = ana([...anaNodes, extra(2)]);
  const third = store.openRoom({ graphIds: [ga3.id, ben(benNodes, ga3.id).id] });
  assert.deepEqual(of(third, 'matches').choices, { ana: 'reject', ben: 'confirm' });
  assert.equal(of(third, 'matches').carry.ana.fromRoomId, room.id);
  assert.deepEqual(third.agreedProposalIds, []);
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

test('A6: a later word survives any number of rooms opened in between', t => {
  // Review round 3 (high): with a window of 32 recent rooms, rooms with no links pushed the
  // room that holds the later reject out of reach, and a stale carried confirm agreed it.
  const fixture = solo(t);
  const { store, ana, ben, decide, room, gb } = fixture;
  decide(room.id, 'matches', 'ana', 'confirm');
  decide(room.id, 'matches', 'ben', 'confirm');
  const ga2 = ana([...anaNodes, extra(1)]);
  const second = store.openRoom({ graphIds: [ga2.id, ben(benNodes, ga2.id).id] });
  assert.equal(of(second, 'matches').state, 'agreed');
  decide(room.id, 'matches', 'ana', 'reject');
  // Forty rooms with no links (Ben's graph still names Ana's first snapshot), as G11's
  // newer-graph button or an agent's room_open makes them.
  let ga = ga2;
  for (let n = 2; n <= 41; n += 1) {
    ga = ana([...anaNodes, extra(n)]);
    assert.deepEqual(store.openRoom({ graphIds: [ga.id, gb.id] }).proposals, []);
  }
  const next = store.openRoom({ graphIds: [ga.id, ben(benNodes, ga.id).id] });
  assert.deepEqual(of(next, 'matches').choices, { ana: 'reject', ben: 'confirm' });
  assert.equal(of(next, 'matches').carry.ana.fromRoomId, room.id);
  assert.deepEqual(next.agreedProposalIds, []);
});
test('A6: schema version 11 upgrades a version 10 file: its rooms get link keys and their choices carry', t => {
  assert.ok(schemaVersion >= 11, 'the carry step is version 11');
  const fixture = solo(t);
  chooseAll(fixture);
  const { path, room, ga, gb } = fixture;
  fixture.store.close();
  const raw = new DatabaseSync(path);
  // Back to version 10: every version 11 object gone (review round 3: the index too).
  raw.exec(`DROP TABLE room_carries; DROP TABLE room_links; DROP TRIGGER room_choices_made_insert; DROP TRIGGER room_choices_made_update;
    DROP TABLE room_choice_made; PRAGMA user_version = 10;`);
  raw.close();
  const store = openStore(path);
  try {
    assert.equal(of(store.getRoom(room.id), 'matches').state, 'agreed');
    assert.equal(store.getRoom(room.id).carry, undefined);
    // The room made before the upgrade is found by its link keys.
    const packet = store.getGraph(ga.id).packet;
    const ga2 = store.publishGraph({ ...packet, nodes: [...packet.nodes, extra(1)] });
    const gb2 = store.publishGraph({ ...store.getGraph(gb.id).packet, links: benLinks(ga2.id) });
    const next = store.openRoom({ graphIds: [ga2.id, gb2.id] });
    assert.deepEqual(next.carry, { carried: 4, reset: 0 });
    assert.equal(of(next, 'conflicts').state, 'rejected');
  } finally {
    store.close();
  }
  const check = new DatabaseSync(path, { readOnly: true });
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, schemaVersion);
  const objects = check.prepare("SELECT type, name FROM sqlite_schema WHERE name IN ('room_carries', 'room_links', 'room_links_key', 'room_choice_made', 'room_choices_made_insert', 'room_choices_made_update') ORDER BY name").all()
    .map(row => `${row.type} ${row.name}`);
  assert.deepEqual(objects.sort(), ['index room_links_key', 'table room_carries', 'table room_choice_made', 'table room_links',
    'trigger room_choices_made_insert', 'trigger room_choices_made_update']);
  check.close();
});

test('A6: schema step 11 skips a room whose graph is not valid JSON, and the ledger still opens', t => {
  // Review round 4 (low): an unguarded JSON.parse made the upgrade throw.
  const fixture = solo(t);
  const { path, ga } = fixture;
  fixture.store.close();
  const raw = new DatabaseSync(path);
  raw.exec(`DROP TABLE room_carries; DROP TABLE room_links; DROP TRIGGER room_choices_made_insert; DROP TRIGGER room_choices_made_update;
    DROP TABLE room_choice_made; PRAGMA user_version = 10;`);
  raw.prepare("UPDATE graphs SET payload = 'not json' WHERE id = ?").run(ga.id);
  raw.close();
  openStore(path).close();
  const check = new DatabaseSync(path, { readOnly: true });
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, schemaVersion);
  assert.equal(check.prepare('SELECT count(*) AS n FROM room_links').get().n, 0);
  check.close();
});