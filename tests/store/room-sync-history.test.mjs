// Card R3 (ADR-24): what the review rounds found about histories that change: restores,
// replays, gaps, forgotten origins and batch limits. Synthetic data only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { schemaVersion } from '../../src/migrate.mjs';
import { buildParcel, parseParcel, serializeParcel } from '../../src/parcel.mjs';
import { createRelay } from '../../src/relay.mjs';
import { eventHash } from '../../src/reviews.mjs';
import { checkRoomUpdate, maxChoicesPerUpdate, maxOriginsPerRoom, maxReviewsPerUpdate, parseRoomUpdate } from '../../src/room-sync.mjs';
import { roomSyncArgs } from '../../src/cli/commands/room.mjs';
import { genesis, linksOf } from '../../src/room-update.mjs';
import { InputError, openStore } from '../../src/store.mjs';
import {
  uuid, claude, fakeToken, ledger, send, viaFile, relink, pair, state, sync, run, count, secondRoom, restore,
} from '../helpers/room-sync.mjs';

test('R3 review: a peer restored from a backup is refused; it renews its origin and the other machine forgets the old one', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'confirm' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const first = a.store.buildRoomUpdate(roomId).update;
  b.store.receiveRoomUpdate(viaFile(first));
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  assert.equal(state(b.store, roomId, p1).state, 'agreed');
  // A goes back to a backup taken before its two choices, then Ana rejects p1 (position 1 again).
  const restored = restore(a, "DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log; DELETE FROM room_choices;");
  try {
    restored.decide(roomId, { proposalId: p1, party: 'ana', choice: 'reject' });
    // B acknowledges 2, above A's top of 1, so A starts over; B sees position 1 with another link.
    restored.receiveRoomUpdate(viaFile(b.store.buildRoomUpdate(roomId).update));
    const next = restored.buildRoomUpdate(roomId).update;
    assert.deepEqual(next.since, { choices: 0, reviews: 0 }, 'an acknowledgement above what this ledger holds starts over');
    const before = b.dump();
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(next)), /history changed[^]*renew-origin[^]*forget/u);
    assert.equal(b.dump(), before);
    assert.equal(state(b.store, roomId, p1).state, 'agreed', 'unchanged until the people act');
    // The way out: A takes a new origin, and B forgets the old one.
    const renewed = restored.renewOrigin();
    assert.match(renewed, /^[a-f0-9]{32}$/u);
    assert.notEqual(renewed, first.origin);
    b.store.forgetRoomOrigin(roomId, first.origin);
    assert.equal(state(b.store, roomId, p1).choices.ana, null, 'what the old origin said is gone');
    // A plain push: what B acknowledged was for the old origin, so it starts from the beginning (review round 6).
    const renewedUpdate = restored.buildRoomUpdate(roomId).update;
    assert.deepEqual(renewedUpdate.since, { choices: 0, reviews: 0 });
    b.store.receiveRoomUpdate(viaFile(renewedUpdate));
    assert.equal(state(b.store, roomId, p1).state, 'rejected');
    assert.deepEqual(state(b.store, roomId, p1).syncedChoices, { ana: 'reject' });
    assert.equal(state(b.store, roomId, p2).choices.ana, null);
    // Every file from the old origin is refused from now on, full or not.
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(first)), /forgot that machine's history/u);
    assert.deepEqual(b.store.roomSyncStatus(roomId).forgotten, [first.origin]);
  } finally {
    restored.close();
  }
});

test('R3 review: the latest acknowledgement counts, even a lower one', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  const fromB = b.store.buildRoomUpdate(roomId).update;
  const own = a.store.buildRoomUpdate(roomId).update.origin;
  a.store.receiveRoomUpdate(viaFile(fromB));
  assert.equal(a.store.buildRoomUpdate(roomId).update.choices.length, 0, 'acknowledged');
  // B lost what it had: its next update acknowledges nothing, so A sends everything again.
  a.store.receiveRoomUpdate(viaFile({ ...fromB, acks: [{ origin: own, choices: 0, reviews: 0 }] }));
  assert.equal(a.store.buildRoomUpdate(roomId).update.choices.length, 1);
});

test('R3 review: the view never counts a pulled choice for the party whose graph was made here', t => {
  const { a, roomId, p1 } = pair(t);
  a.store.close();
  const raw = new DatabaseSync(a.path);
  raw.prepare("INSERT INTO synced_room_choices (origin, room_id, proposal_id, party, choice, seq) VALUES (?, ?, ?, 'ana', 'confirm', 1)").run('c'.repeat(32), roomId, p1);
  raw.prepare("INSERT INTO synced_room_choices (origin, room_id, proposal_id, party, choice, seq) VALUES (?, ?, ?, 'ben', 'confirm', 2)").run('c'.repeat(32), roomId, p1);
  raw.close();
  const store = openStore(a.path);
  try {
    const proposal = state(store, roomId, p1);
    assert.deepEqual(proposal.choices, { ana: null, ben: 'confirm' });
    assert.deepEqual(proposal.syncedChoices, { ben: 'confirm' });
    assert.equal(proposal.state, 'proposed');
  } finally {
    store.close();
  }
});

test('R3 Codex round 2: a receiver restored to before its first pull gets everything again', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  sync(b, a, roomId);
  assert.equal(a.store.buildRoomUpdate(roomId).update.choices.length, 0, 'acknowledged');
  // B goes back to before it pulled from A: no peer row, so its update acknowledges nothing from A.
  b.store.close();
  const raw = new DatabaseSync(b.path);
  raw.exec('DELETE FROM room_sync_peers; DELETE FROM synced_room_choices; DELETE FROM synced_review_events; DELETE FROM synced_links;');
  raw.close();
  const restored = openStore(b.path);
  try {
    const fromB = restored.buildRoomUpdate(roomId).update;
    assert.deepEqual(fromB.acks, []);
    a.store.receiveRoomUpdate(viaFile(fromB));
    const again = a.store.buildRoomUpdate(roomId).update;
    assert.equal(again.choices.length, 1, 'no acknowledgement means nothing is held');
    restored.receiveRoomUpdate(viaFile(again));
    assert.equal(state(restored, roomId, p1).choices.ana, 'confirm');
  } finally {
    restored.close();
  }
});

test('R3 Codex round 5: a sender that went back and says nothing new adds nothing; renewing its origin is the way out', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'reject' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const old = a.store.buildRoomUpdate(roomId).update;
  b.store.receiveRoomUpdate(viaFile(old));
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  const restored = restore(a, `DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log WHERE proposal_id = '${p1}';
    DELETE FROM room_choices WHERE proposal_id = '${p1}';`);
  try {
    const truncated = restored.buildRoomUpdate(roomId, { full: true }).update;
    assert.equal(truncated.upTo.choices, 1);
    // It continues the history B holds and ends before it: an older update, which changes nothing.
    // A restore that says nothing new cannot be told from an old file (ADR-24), so the people renew.
    const before = b.dump();
    b.store.receiveRoomUpdate(viaFile(truncated));
    assert.equal(b.dump(), before);
    restored.renewOrigin();
    b.store.forgetRoomOrigin(roomId, old.origin);
    b.store.receiveRoomUpdate(viaFile(restored.buildRoomUpdate(roomId, { full: true }).update));
    assert.equal(state(b.store, roomId, p1).state, 'proposed', 'the discarded confirm is gone');
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(old)), /forgot that machine's history/u);
  } finally {
    restored.close();
  }
});

test('R3 Codex round 2: pulled review events belong to one room, so forgetting an origin in one room leaves another', t => {
  const { a, b, ga, gb, roomId } = pair(t);
  const other = secondRoom(a, b, ga, gb);
  const hash = ga.nodeHashes.find(entry => entry.id === 'port').sha256;
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'approve', reviewer: 'Ana Ito' });
  sync(a, b, roomId);
  sync(a, b, other);
  assert.equal(count(b, 'SELECT count(*) AS n FROM synced_review_events WHERE room_id = ?', other), 1);
  b.store.forgetRoomOrigin(roomId, a.store.ledgerOrigin());
  assert.equal(count(b, 'SELECT count(*) AS n FROM synced_review_events WHERE room_id = ?', roomId), 0);
  assert.equal(count(b, 'SELECT count(*) AS n FROM synced_review_events WHERE room_id = ?', other), 1, 'the other room keeps it');
  assert.equal(b.store.getRoom(other).parties.find(party => party.party === 'ana').syncedReviews.length, 1);
});

test('R3 Codex round 2: one review event has one place: the same hash at two sequence numbers is refused', t => {
  const { a, b, ga, roomId } = pair(t);
  const hash = ga.nodeHashes.find(entry => entry.id === 'port').sha256;
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'approve', reviewer: 'Ana Ito' });
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'reject', reviewer: 'Ana Ito' });
  const good = a.store.buildRoomUpdate(roomId).update;
  const [approve, reject] = good.reviews;
  // The approval sent again at a later number, so that it would win over the rejection.
  const moved = { ...approve, seq: reject.seq + 1 };
  const upTo = { ...good.upTo, reviews: moved.seq };
  assert.throws(() => viaFile({ ...good, upTo, reviews: [approve, reject, moved] }), /not a version 1/u);
  b.store.receiveRoomUpdate(viaFile(good));
  const before = b.dump();
  assert.throws(() => b.store.receiveRoomUpdate(viaFile(relink({ ...good, since: { ...good.since, reviews: reject.seq }, upTo, reviews: [moved] }, { reviews: good.heads.reviews.upTo }))),
    /history changed/u);
  assert.equal(b.dump(), before);
  assert.equal(b.store.getRoom(roomId).parties.find(party => party.party === 'ana').syncedReviews[0].decision, 'reject');
});

test('R3 Codex round 2: what round 1 left untested', async t => {
  const { a, b, ga, gb, roomId, p1 } = pair(t);
  // A room where neither graph was received: both made on A.
  const s2 = a.store.importTranscript({ provider: 'claude', source: 'cy.jsonl', transcript: claude([['user', 'Cy: the client calls port 4317.']], 'c') });
  const gc = a.store.publishGraph({ version: 3, sessionId: s2.id, party: 'cy', edges: [], nodes: [
    { id: 'client', kind: 'action', status: 'pending', label: 'Cy calls 4317', evidence: [{ message: `u:${uuid(1, 'c')}` }] },
  ], links: [{ from: 'client', graph: ga.id, to: 'ship', type: 'matches' }] });
  const local = a.store.openRoom({ graphIds: [ga.id, gc.id] }).id;
  assert.throws(() => a.store.buildRoomUpdate(local), /cannot tell which party[^]*--as/u);
  // A reviewer name that looks like a credential stays home too.
  const hash = ga.nodeHashes.find(entry => entry.id === 'port').sha256;
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'approve', reviewer: fakeToken });
  assert.equal(a.store.buildRoomUpdate(roomId).withheld, 1);
  // A fresh choice stored before a later conflict in the same update is rolled back with it.
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const good = a.store.buildRoomUpdate(roomId).update;
  b.store.receiveRoomUpdate(viaFile(good));
  const before = b.dump();
  const fresh = { seq: good.upTo.choices + 1, proposalId: p1, party: 'ana', choice: 'reject' };
  const clash = { ...good.choices[0], choice: 'reject' };
  const mixed = relink({ ...good, upTo: { ...good.upTo, choices: fresh.seq }, choices: [clash, fresh] });
  assert.throws(() => b.store.receiveRoomUpdate(viaFile(mixed)), /history changed/u);
  assert.equal(b.dump(), before, 'nothing of it stored');
  // A real parcel file is not a room update.
  a.store.close();
  b.store.close();
  const parcelFile = join(a.folder, 'real.parcel.json');
  const reader = openStore(b.path);
  try {
    writeFileSync(parcelFile, buildParcel(reader.getGraph(gb.id), reader.get(reader.getGraph(gb.id).packet.sessionId)).text);
  } finally {
    reader.close();
  }
  assert.match((await run(['room', 'pull', parcelFile], a.env)).stderr, /not a version 1 Context Ledger room update/u);
});

test('R3 Codex round 3: positions count this room only, so writes elsewhere do not move them', t => {
  const { a, b, ga, gb, roomId, p1, p2 } = pair(t);
  const other = secondRoom(a, b, ga, gb);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'reject' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  const restored = restore(a, `DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log WHERE proposal_id = '${p1}';
    DELETE FROM room_choices WHERE proposal_id = '${p1}';
    INSERT INTO room_choice_log (room_id, proposal_id, party, choice) VALUES ('${other}', '${'f'.repeat(64)}', 'ana', 'confirm');`);
  try {
    const full = restored.buildRoomUpdate(roomId, { full: true }).update;
    assert.equal(full.upTo.choices, 1, 'the write in the other room is not a position here');
    const before = b.dump();
    b.store.receiveRoomUpdate(viaFile(full));
    assert.equal(b.dump(), before, 'an older update adds nothing');
  } finally {
    restored.close();
  }
});

test('R3 Codex round 3: an old acknowledgement pulled again leads to a refusal, not a silent gap', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  const acknowledging = b.store.buildRoomUpdate(roomId).update;
  a.store.receiveRoomUpdate(viaFile(acknowledging));
  // B loses what it pulled; its next update acknowledges nothing, and A starts over.
  const restored = restore(b, 'DELETE FROM room_sync_peers; DELETE FROM synced_room_choices; DELETE FROM synced_links;');
  try {
    a.store.receiveRoomUpdate(viaFile(restored.buildRoomUpdate(roomId).update));
    assert.equal(a.store.buildRoomUpdate(roomId).update.since.choices, 0);
    // The old acknowledging file again: A skips the choice, and B says so instead of missing it silently.
    a.store.receiveRoomUpdate(viaFile(acknowledging));
    const skipped = a.store.buildRoomUpdate(roomId).update;
    assert.throws(() => restored.receiveRoomUpdate(viaFile(skipped)), /starts after what this ledger holds[^]*--full/u);
    restored.receiveRoomUpdate(viaFile(a.store.buildRoomUpdate(roomId, { full: true }).update));
    assert.equal(state(restored, roomId, p1).choices.ana, 'confirm');
  } finally {
    restored.close();
  }
});

test('R3 Codex round 3: a push follows the peer heard from last, so a stale origin cannot stall it', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const fromB = b.store.buildRoomUpdate(roomId).update;
  // An origin that once sent something and acknowledged nothing.
  a.store.receiveRoomUpdate(viaFile({ ...fromB, origin: 'c'.repeat(32) }));
  sync(a, b, roomId);
  sync(b, a, roomId);
  assert.equal(a.store.buildRoomUpdate(roomId).update.choices.length, 0, 'the real peer\'s acknowledgement counts');
});

test('R3 Codex round 5: pull keeps the per-update limits and a bounded number of origins per room', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const full = a.store.buildRoomUpdate(roomId, { full: true }).update;
  const many = Array.from({ length: maxChoicesPerUpdate + 1 }, (_, index) => ({ seq: index + 1, proposalId: p1, party: 'ana', choice: 'confirm' }));
  assert.throws(() => checkRoomUpdate(relink({ ...full, upTo: { ...full.upTo, choices: many.length }, choices: many })), /not a version 1/u);
  // Events and withheld hashes together stay within one limit.
  const stubs = Array.from({ length: maxReviewsPerUpdate + 1 }, (_, index) => ({ seq: index + 1, hash: index.toString(16).padStart(64, '0') }));
  assert.throws(() => checkRoomUpdate(relink({ ...full, upTo: { ...full.upTo, reviews: stubs.length }, reviews: [], withheld: stubs })), /not a version 1/u);
  // At most maxOriginsPerRoom other machines per room.
  for (let index = 1; index <= maxOriginsPerRoom; index += 1) {
    b.store.receiveRoomUpdate(viaFile({ ...full, origin: index.toString(16).repeat(32) }));
  }
  assert.throws(() => b.store.receiveRoomUpdate(viaFile(full)), /several other machines[^]*forget/u);
  b.store.forgetRoomOrigin(roomId, '1'.repeat(32));
  b.store.receiveRoomUpdate(viaFile(full));
});

test('R3 Codex round 5: this machine keeps its own party after the full transcript arrives', t => {
  const { a, b, gb, roomId, p1 } = pair(t);
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  sync(b, a, roomId);
  // The full transcript of Ben's session replaces the received excerpts on A.
  a.store.close();
  const raw = new DatabaseSync(a.path);
  raw.prepare('DELETE FROM session_excerpts WHERE session_id = ?').run(gb.packet.sessionId);
  raw.close();
  const reopened = openStore(a.path);
  try {
    assert.deepEqual(state(reopened, roomId, p1).syncedChoices, { ben: 'confirm' }, 'the pulled choice still counts');
    assert.equal(reopened.buildRoomUpdate(roomId).update.party, 'ana');
    assert.throws(() => reopened.buildRoomUpdate(roomId, { as: 'ben' }), /already speaks for the other party/u);
  } finally {
    reopened.close();
  }
});

test('R3 Codex round 3: a fresh choice before a later conflict in the review events is rolled back', t => {
  const { a, b, ga, roomId, p1, p2 } = pair(t);
  const hash = ga.nodeHashes.find(entry => entry.id === 'port').sha256;
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'approve', reviewer: 'Ana Ito' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const good = a.store.buildRoomUpdate(roomId).update;
  b.store.receiveRoomUpdate(viaFile(good));
  const before = b.dump();
  const rewritten = { ...good.reviews[0], decision: 'reject' };
  const mixed = relink({ ...good, since: { ...good.since, choices: good.upTo.choices }, upTo: { ...good.upTo, choices: good.upTo.choices + 1 },
    choices: [{ seq: good.upTo.choices + 1, proposalId: p2, party: 'ana', choice: 'confirm' }], reviews: [{ ...rewritten, hash: eventHash(rewritten) }] },
    { choices: good.heads.choices.upTo });
  assert.throws(() => b.store.receiveRoomUpdate(viaFile(mixed)), /history changed/u);
  assert.equal(b.dump(), before, 'the fresh choice and the cursors are rolled back');
});

test('R3 Codex round 4: a history rewritten behind an acknowledgement is refused', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  const acknowledging = b.store.buildRoomUpdate(roomId).update;
  // A goes back, rejects instead at the same position, and then hears B's acknowledgement again.
  const restored = restore(a, `DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log; DELETE FROM room_choices;`);
  try {
    restored.decide(roomId, { proposalId: p1, party: 'ana', choice: 'reject' });
    restored.receiveRoomUpdate(viaFile(acknowledging));
    const next = restored.buildRoomUpdate(roomId).update;
    assert.deepEqual(next.choices, [], 'A believes B holds it all');
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(next)), /history changed/u);
    assert.equal(state(b.store, roomId, p1).choices.ana, 'confirm', 'unchanged until the people act');
  } finally {
    restored.close();
  }
});

test('R3 Codex round 4: a push exports only events on the nodes of the room\'s graphs', t => {
  const { a, ga, roomId } = pair(t);
  // A later graph of Ana's from the same session, never shared, with a node of its own.
  const packet = a.store.getGraph(ga.id).packet;
  const later = a.store.publishGraph({ ...packet, nodes: [...packet.nodes,
    { id: 'private', kind: 'decision', label: 'Private plan', evidence: [{ message: `u:${uuid(2, 'a')}` }] }] });
  const privateHash = later.nodeHashes.find(entry => entry.id === 'private').sha256;
  a.store.reviewNode(later.id, { nodeId: 'private', nodeSha256: privateHash, decision: 'edit', label: 'Private plan, revised', reviewer: 'Ana Ito' });
  const update = a.store.buildRoomUpdate(roomId).update;
  assert.equal(update.reviews.length, 0);
  assert.equal(update.withheld.length, 0);
  assert.ok(!JSON.stringify(update).includes('Private plan'));
});

test('R3 Codex round 4: a push cuts its update by size, so it always fits what a pull takes', t => {
  const { a, b, ga, roomId } = pair(t);
  const hash = ga.nodeHashes.find(entry => entry.id === 'ship').sha256;
  // One visible character and 499 tag characters: each is written as two \u escapes.
  const label = 'S' + String.fromCodePoint(...Array.from({ length: 499 }, (_, index) => 0xE0041 + (index % 26)));
  for (let index = 0; index < 1_100; index += 1) {
    a.store.reviewNode(ga.id, { nodeId: 'ship', nodeSha256: hash, decision: 'edit', label, reviewer: 'Ana Ito' });
  }
  const first = a.store.buildRoomUpdate(roomId);
  assert.equal(first.more, true);
  assert.ok(Buffer.byteLength(serializeParcel(first.update)) <= 8 * 1024 * 1024);
  b.store.receiveRoomUpdate(viaFile(first.update));
  sync(b, a, roomId);
  const rest = a.store.buildRoomUpdate(roomId);
  assert.equal(rest.more, false);
  b.store.receiveRoomUpdate(viaFile(rest.update));
  assert.equal(count(b, 'SELECT count(*) AS n FROM synced_review_events'), 1_100);
});

test('R3 review round 6: after renew-origin a plain push starts from the beginning', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const first = a.store.buildRoomUpdate(roomId).update;
  b.store.receiveRoomUpdate(viaFile(first));
  sync(b, a, roomId);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'confirm' });
  a.store.renewOrigin();
  b.store.forgetRoomOrigin(roomId, first.origin);
  const next = a.store.buildRoomUpdate(roomId).update;
  assert.deepEqual(next.since, { choices: 0, reviews: 0 }, 'B acknowledged the old origin, not the new one');
  b.store.receiveRoomUpdate(viaFile(next));
  assert.deepEqual([state(b.store, roomId, p1).choices.ana, state(b.store, roomId, p2).choices.ana], ['confirm', 'confirm']);
});
