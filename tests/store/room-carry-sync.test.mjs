// Card A6: carried choices between two machines (card R3). A pulled choice is never carried,
// and nothing carried or pulled agrees a proposal on its own. Synthetic data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InputError } from '../../src/store.mjs';
import { count, pair, relink, restore, state, sync, viaFile } from '../helpers/room-sync.mjs';
import { of, republish, pulledRow } from '../helpers/room-carry.mjs';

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

test('A6: a dispute that reaches the room a carried choice came from is not carried away again', t => {
  // Codex round 6 (medium): the next carry took the copy in the second room and looked for a
  // dispute only there, so a contradiction pulled into the first room after the first carry
  // was skipped and the proposal agreed again.
  const fixture = pair(t);
  const { a, b, roomId } = fixture;
  const match = of(a.store.getRoom(roomId), 'matches').id;
  a.store.decide(roomId, { proposalId: match, party: 'ana', choice: 'confirm' });
  a.store.decide(roomId, { proposalId: match, party: 'ben', choice: 'confirm' });
  const first = republish(fixture);
  assert.equal(of(first.onA, 'matches').state, 'agreed');
  // Only now does Ben's own machine answer in the first room.
  b.store.decide(roomId, { proposalId: match, party: 'ben', choice: 'reject' });
  sync(b, a, roomId);
  assert.equal(state(a.store, roomId, match).state, 'disputed');

  const { onA } = republish({ a, b, ga: first.ga2, gb: first.gb2 }, 'Port 4319');
  const proposal = of(onA, 'matches');
  assert.equal(proposal.state, 'proposed', 'not agreed from a confirm the other machine contradicted where it was made');
  assert.deepEqual(proposal.choices, { ana: 'confirm', ben: null });
  assert.deepEqual(proposal.carry.ben, { outcome: 'reset', choice: 'confirm', fromRoomId: first.nextId, reason: 'disputed' });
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
