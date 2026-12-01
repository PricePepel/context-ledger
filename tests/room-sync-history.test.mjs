// Card R3 (ADR-24): what the review rounds found about histories that change: restores,
// replays, gaps, replaced histories and batch limits. Synthetic data only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { schemaVersion } from '../src/migrate.mjs';
import { buildParcel, parseParcel, serializeParcel } from '../src/parcel.mjs';
import { createRelay } from '../src/relay.mjs';
import { eventHash } from '../src/reviews.mjs';
import { checkRoomUpdate, maxChoicesPerUpdate, maxReviewsPerUpdate, parseRoomUpdate } from '../src/room-sync.mjs';
import { roomSyncArgs } from '../src/cli/commands/room.mjs';
import { genesis, linksOf } from '../src/room-update.mjs';
import { InputError, openStore } from '../src/store.mjs';
import {
  uuid, claude, fakeToken, ledger, send, viaFile, relink, pair, state, sync, run, count, secondRoom, restore,
} from './room-sync-helpers.mjs';

test('R3 review: a peer restored from a backup is refused until the person replaces what it sent', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'confirm' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  assert.equal(state(b.store, roomId, p1).state, 'agreed');
  // A goes back to a backup taken before its two choices, then Ana rejects p1 (seq 1 again).
  a.store.close();
  const raw = new DatabaseSync(a.path);
  raw.exec("DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log; DELETE FROM room_choices; DELETE FROM sqlite_sequence WHERE name = 'room_choice_log';");
  raw.close();
  const restored = openStore(a.path);
  try {
    restored.decide(roomId, { proposalId: p1, party: 'ana', choice: 'reject' });
    // B acknowledges 2, above A's top of 1, so A starts over; B sees seq 1 with other content.
    restored.receiveRoomUpdate(viaFile(b.store.buildRoomUpdate(roomId).update));
    const next = restored.buildRoomUpdate(roomId).update;
    assert.deepEqual(next.since, { choices: 0, reviews: 0 }, 'an acknowledgement above what this ledger holds starts over');
    const before = b.dump();
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(next)), /went back to a backup[^]*--replace/u);
    assert.equal(b.dump(), before);
    assert.equal(state(b.store, roomId, p1).state, 'agreed', 'unchanged until the person decides');
    // The person trusts it: a full update replaces everything A said about this room.
    const incremental = { ...next, since: { choices: 0, reviews: 1 }, upTo: { ...next.upTo, reviews: Math.max(1, next.upTo.reviews) } };
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(incremental), { replace: true }), /Only a full update/u);
    b.store.receiveRoomUpdate(viaFile(restored.buildRoomUpdate(roomId, { full: true }).update), { replace: true });
    assert.equal(state(b.store, roomId, p1).state, 'rejected');
    assert.deepEqual(state(b.store, roomId, p1).syncedChoices, { ana: 'reject' });
    assert.equal(state(b.store, roomId, p2).choices.ana, null, 'what the restored ledger no longer says is gone');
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

test('R3 Codex round 2: a sender that went back is refused, and an old file cannot undo a replace', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'reject' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const old = a.store.buildRoomUpdate(roomId).update;
  b.store.receiveRoomUpdate(viaFile(old));
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  assert.equal(state(b.store, roomId, p1).state, 'agreed');
  // A goes back to a backup holding only its first choice, and makes no new one.
  a.store.close();
  const raw = new DatabaseSync(a.path);
  raw.exec('DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log WHERE seq > 1;');
  raw.exec(`DELETE FROM room_choices WHERE proposal_id = '${p1}';`);
  raw.close();
  const restored = openStore(a.path);
  try {
    const truncated = restored.buildRoomUpdate(roomId, { full: true }).update;
    assert.equal(truncated.upTo.choices, 1);
    const before = b.dump();
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(truncated)), /went back to a backup/u);
    assert.equal(b.dump(), before);
    b.store.receiveRoomUpdate(viaFile(truncated), { replace: true });
    assert.equal(state(b.store, roomId, p1).state, 'proposed', 'the discarded confirm is gone');
    // The file from before the restore is refused now, so the discarded confirm cannot come back.
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(old)), /repeats part of a history you replaced/u);
    assert.equal(state(b.store, roomId, p1).state, 'proposed');
    // Normal sync goes on once B has told A what it holds.
    restored.receiveRoomUpdate(viaFile(b.store.buildRoomUpdate(roomId).update));
    restored.decide(roomId, { proposalId: p1, party: 'ana', choice: 'reject' });
    b.store.receiveRoomUpdate(viaFile(restored.buildRoomUpdate(roomId).update));
    assert.equal(state(b.store, roomId, p1).state, 'rejected');
  } finally {
    restored.close();
  }
});

test('R3 Codex round 2: pulled review events belong to one room, so replacing one room leaves another', t => {
  const { a, b, ga, gb, roomId } = pair(t);
  // A second graph of Ana's from the same session, in a second room with Ben's graph.
  const ga2 = a.store.publishGraph({ ...a.store.getGraph(ga.id).packet, nodes: [...a.store.getGraph(ga.id).packet.nodes,
    { id: 'demo', kind: 'decision', label: 'Demo on Friday', evidence: [{ message: `u:${uuid(2, 'a')}` }] }] });
  send(a, b, ga2.id);
  const other = a.store.openRoom({ graphIds: [ga2.id, gb.id] }).id;
  b.store.openRoom({ graphIds: [ga2.id, gb.id] });
  const hash = ga.nodeHashes.find(entry => entry.id === 'port').sha256;
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'approve', reviewer: 'Ana Ito' });
  sync(a, b, roomId);
  sync(a, b, other);
  assert.equal(count(b, 'SELECT count(*) AS n FROM synced_review_events WHERE room_id = ?', other), 1);
  // A full update for the first room that leaves the event out, pulled with --replace.
  const full = a.store.buildRoomUpdate(roomId, { full: true }).update;
  // The event's content left out and only its hash kept: the same chain, nothing to show.
  b.store.receiveRoomUpdate(viaFile({ ...full, reviews: [], withheld: full.reviews.map(event => ({ seq: event.seq, hash: event.hash })) }), { replace: true });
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
  assert.throws(() => a.store.buildRoomUpdate(local), /one graph made here and one received/u);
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

test('R3 Codex round 3: an old incremental file cannot undo a replace', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'reject' });
  sync(a, b, roomId);
  sync(b, a, roomId);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const incremental = a.store.buildRoomUpdate(roomId).update;
  assert.deepEqual([incremental.since.choices, incremental.upTo.choices], [1, 2]);
  b.store.receiveRoomUpdate(viaFile(incremental));
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  const restored = restore(a, `DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log WHERE proposal_id = '${p1}';
    DELETE FROM room_choices WHERE proposal_id = '${p1}';`);
  try {
    b.store.receiveRoomUpdate(viaFile(restored.buildRoomUpdate(roomId, { full: true }).update), { replace: true });
    assert.equal(state(b.store, roomId, p1).state, 'proposed');
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(incremental)), /repeats part of a history you replaced/u);
    assert.equal(state(b.store, roomId, p1).state, 'proposed', 'the discarded confirm stays gone');
  } finally {
    restored.close();
  }
});

test('R3 Codex round 3: writes in another room cannot hide a sender that went back', t => {
  const { a, b, ga, gb, roomId, p1, p2 } = pair(t);
  const other = secondRoom(a, b, ga, gb);
  assert.equal(a.store.getRoom(other).proposals.length, 0, 'a room without proposals still logs nothing');
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'reject' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  // A goes back to before its confirm, and the ledger-wide log moves on through another write.
  const restored = restore(a, `DROP TRIGGER room_choice_log_keep_rows; DELETE FROM room_choice_log WHERE proposal_id = '${p1}';
    DELETE FROM room_choices WHERE proposal_id = '${p1}';
    INSERT INTO room_choice_log (room_id, proposal_id, party, choice) VALUES ('${other}', '${'f'.repeat(64)}', 'ana', 'confirm');`);
  try {
    const full = restored.buildRoomUpdate(roomId, { full: true }).update;
    assert.equal(full.upTo.choices, 1, 'positions count this room only');
    assert.throws(() => b.store.receiveRoomUpdate(viaFile(full)), /went back to a backup/u);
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

test('R3 Codex round 4: a replace in parts counts only once its last part is in, and pull keeps the per-update limits', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const full = a.store.buildRoomUpdate(roomId, { full: true }).update;
  assert.equal(full.complete, true);
  b.store.receiveRoomUpdate(viaFile({ ...full, complete: false }), { replace: true });
  assert.equal(state(b.store, roomId, p1).choices.ana, null, 'not counted while the replace waits for its last part');
  const last = relink({ ...full, complete: true, since: full.upTo, choices: [], reviews: [], withheld: [] },
    { choices: full.heads.choices.upTo, reviews: full.heads.reviews.upTo });
  b.store.receiveRoomUpdate(viaFile(last));
  assert.equal(state(b.store, roomId, p1).choices.ana, 'confirm');
  const many = Array.from({ length: maxChoicesPerUpdate + 1 }, (_, index) => ({ seq: index + 1, proposalId: p1, party: 'ana', choice: 'confirm' }));
  assert.throws(() => checkRoomUpdate({ ...full, upTo: { ...full.upTo, choices: many.length }, choices: many }), /not a version 1/u);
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
    assert.equal(state(b.store, roomId, p1).choices.ana, 'confirm', 'unchanged until the person replaces');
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
