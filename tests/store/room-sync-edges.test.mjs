// Card R3 (ADR-24): what Codex review round 7 found: crossed updates, a transcript imported
// before the first pull, and the index behind the room view. Synthetic data only.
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

test('R3 Codex round 7: an update ahead on one chain and behind on the other still moves the first', t => {
  const { a, b, ga, roomId, p1, p2 } = pair(t);
  const hash = ga.nodeHashes.find(entry => entry.id === 'port').sha256;
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'approve', reviewer: 'Ana Ito' });
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  sync(a, b, roomId);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'confirm' });
  // A full update whose batch carries both choices but stops before the event B already holds.
  const full = a.store.buildRoomUpdate(roomId, { full: true }).update;
  const crossed = relink({ ...full, complete: false, upTo: { ...full.upTo, reviews: 0 }, reviews: [], withheld: [] });
  b.store.receiveRoomUpdate(viaFile(crossed));
  assert.equal(state(b.store, roomId, p2).choices.ana, 'confirm');
  assert.deepEqual(b.store.roomSyncStatus(roomId).peers.map(peer => [peer.choices, peer.reviews]), [[2, 1]], 'each chain keeps what it holds');
});

test('R3 Codex round 7: a transcript imported before the first pull does not hide which graph was received', t => {
  const { a, b, gb, roomId, p1 } = pair(t);
  // On A, Ben's full transcript replaces the excerpts before any pull.
  a.store.close();
  const raw = new DatabaseSync(a.path);
  raw.prepare('DELETE FROM session_excerpts WHERE session_id = ?').run(gb.packet.sessionId);
  raw.close();
  const reopened = openStore(a.path);
  try {
    assert.throws(() => reopened.buildRoomUpdate(roomId, { as: 'ben' }), /already speaks for the other party/u);
    b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
    const fromB = b.store.buildRoomUpdate(roomId).update;
    // A forged update speaking for Ana is still refused.
    const forged = relink({ ...fromB, party: 'ana', choices: fromB.choices.map(entry => ({ ...entry, party: 'ana' })) });
    assert.throws(() => reopened.receiveRoomUpdate(viaFile(forged), { as: 'ben' }), /already speaks for the other party/u);
    assert.throws(() => reopened.receiveRoomUpdate(viaFile(forged)), /speaks for this machine's own party/u);
    reopened.receiveRoomUpdate(viaFile(fromB));
    assert.equal(state(reopened, roomId, p1).state, 'proposed', 'Ana still has to confirm in her browser');
  } finally {
    reopened.close();
  }
});

test('R3 Codex round 7: the latest pulled choice is found through an index', t => {
  const { a } = pair(t);
  const raw = new DatabaseSync(a.path, { readOnly: true });
  try {
    const plan = raw.prepare(`EXPLAIN QUERY PLAN SELECT max(t.seq) FROM synced_room_choices t
      WHERE t.origin = ? AND t.room_id = ? AND t.proposal_id = ? AND t.party = ?`).all('a', 'b', 'c', 'd').map(row => row.detail).join(' ');
    assert.match(plan, /synced_room_choices_latest/u);
  } finally {
    raw.close();
  }
});
