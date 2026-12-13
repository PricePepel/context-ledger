// Card R3 (ADR-24): a room's choices and review events move between the two machines whose
// parties made its graphs. Synthetic data only (see room-sync-helpers.mjs).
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
import { checkRoomUpdate, maxChoicesPerUpdate, maxReviewsPerUpdate, parseRoomUpdate } from '../../src/room-sync.mjs';
import { roomSyncArgs } from '../../src/cli/commands/room.mjs';
import { genesis, linksOf } from '../../src/room-update.mjs';
import { InputError, openStore } from '../../src/store.mjs';
import {
  uuid, claude, fakeToken, ledger, send, viaFile, relink, pair, state, sync, run, count, secondRoom, restore,
} from '../helpers/room-sync.mjs';

test('R3: a room agreed on two machines shows both parties\' choices on both', t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  assert.equal(state(a.store, roomId, p1).state, 'proposed');
  assert.equal(state(b.store, roomId, p1).state, 'proposed');

  const added = sync(a, b, roomId);
  assert.equal(added.choices, 1);
  const onB = state(b.store, roomId, p1);
  assert.equal(onB.state, 'agreed');
  assert.deepEqual(onB.choices, { ana: 'confirm', ben: 'confirm' });
  assert.deepEqual(onB.syncedChoices, { ana: 'confirm' });
  assert.equal(state(a.store, roomId, p1).state, 'proposed', 'A has not pulled yet');

  sync(b, a, roomId);
  const onA = state(a.store, roomId, p1);
  assert.equal(onA.state, 'agreed');
  assert.deepEqual(onA.syncedChoices, { ben: 'confirm' });
  assert.deepEqual(a.store.getRoom(roomId).agreedProposalIds, b.store.getRoom(roomId).agreedProposalIds);
});

test('R3: each push starts after what the peer acknowledged; repeats and reordering change nothing', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const first = a.store.buildRoomUpdate(roomId).update;
  assert.deepEqual(first.since, { choices: 0, reviews: 0 }, 'nothing acknowledged yet');
  b.store.receiveRoomUpdate(viaFile(first));
  // A has not heard back, so it sends everything again; B keeps one copy.
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'reject' });
  const second = a.store.buildRoomUpdate(roomId).update;
  assert.equal(second.choices.length, 2);
  b.store.receiveRoomUpdate(viaFile(second));
  const settled = b.dump();
  b.store.receiveRoomUpdate(viaFile(second));
  // Codex round 2: an older update after a newer one is refused, so it cannot roll anything back.
  // An older update after a newer one adds nothing and moves no cursor.
  b.store.receiveRoomUpdate(viaFile(first));
  assert.equal(b.dump(), settled, 'the same update twice, or an older one after it, changes nothing');
  assert.equal(state(b.store, roomId, p1).choices.ana, 'reject', 'the later choice stays');

  // B's own update carries its acknowledgement; A's next push starts after it.
  sync(b, a, roomId);
  const third = a.store.buildRoomUpdate(roomId).update;
  assert.deepEqual(third.choices, []);
  assert.equal(third.since.choices, second.upTo.choices);
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'confirm' });
  assert.deepEqual(a.store.buildRoomUpdate(roomId).update.choices.map(entry => entry.proposalId), [p2]);
  assert.equal(a.store.buildRoomUpdate(roomId, { full: true }).update.choices.length, 3, '--full sends everything');
  // A choice made again with the same value is not logged twice.
  const logged = a.store.buildRoomUpdate(roomId, { full: true }).update.choices.length;
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'confirm' });
  assert.equal(a.store.buildRoomUpdate(roomId, { full: true }).update.choices.length, logged);
});

test('R3: an update that starts after what this ledger holds is refused', t => {
  const { a, b, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  const lost = a.store.buildRoomUpdate(roomId).update;
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'confirm' });
  const later = a.store.buildRoomUpdate(roomId).update;
  // The part after the lost update alone: B holds nothing before it, so nothing is stored.
  const skipping = relink({ ...later, since: { ...later.since, choices: lost.upTo.choices }, choices: later.choices.filter(entry => entry.seq > lost.upTo.choices) },
    { choices: lost.heads.choices.upTo });
  const before = b.dump();
  assert.throws(() => b.store.receiveRoomUpdate(viaFile(skipping)), /starts after what this ledger holds/u);
  assert.equal(b.dump(), before);
  // A hole inside the range an update claims is not an update.
  assert.throws(() => viaFile({ ...later, choices: later.choices.slice(1) }), /not a version 1/u);
});

test('R3: no update can confirm for the party whose graph was made here', t => {
  const { a, b, roomId, p1 } = pair(t);
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  const update = b.store.buildRoomUpdate(roomId).update;
  assert.equal(update.party, 'ben', 'a push sends its own party');
  const before = a.dump();
  // A forged update claiming to be Ana's own choice from elsewhere.
  const forged = relink({ ...update, party: 'ana', choices: update.choices.map(entry => ({ ...entry, party: 'ana' })) });
  assert.throws(() => a.store.receiveRoomUpdate(viaFile(forged)), /speaks for this machine's own party/u);
  // Another party's choice smuggled into Ben's update.
  const smuggled = { ...update, choices: update.choices.map(entry => ({ ...entry, party: 'ana' })) };
  assert.throws(() => viaFile(smuggled), /only its sender's own party/u);
  assert.equal(a.dump(), before, 'nothing stored');
  // Ben's real choice alone never makes the proposal agreed on A: Ana must confirm in A's browser.
  a.store.receiveRoomUpdate(viaFile(update));
  assert.equal(state(a.store, roomId, p1).state, 'proposed');
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  assert.equal(state(a.store, roomId, p1).state, 'agreed');
});

test('R3: a room with both graphs, or neither, received does not sync', t => {
  const { a, b, ga, gb, roomId } = pair(t);
  const c = ledger(t, 'c');
  send(a, c, ga.id);
  send(b, c, gb.id);
  c.store.openRoom({ graphIds: [ga.id, gb.id] });
  assert.throws(() => c.store.buildRoomUpdate(roomId), /cannot tell which party[^]*--as/u);
  assert.throws(() => c.store.receiveRoomUpdate(viaFile(a.store.buildRoomUpdate(roomId).update)), /cannot tell which party[^]*--as/u);
  assert.throws(() => c.store.buildRoomUpdate(roomId, { as: 'cy' }), /--as must name one of the two parties/u);
  // Named, it works, and the first pull records it.
  c.store.receiveRoomUpdate(viaFile(a.store.buildRoomUpdate(roomId).update), { as: 'ben' });
  assert.equal(c.store.buildRoomUpdate(roomId).update.party, 'ben');
  assert.equal(c.store.roomSyncStatus(roomId).self, 'ben');
  // A person who named the wrong party clears it; then it must be named again.
  assert.equal(c.store.forgetRoomSelf(roomId), true);
  assert.throws(() => c.store.buildRoomUpdate(roomId), /cannot tell which party[^]*--as/u);
  assert.equal(c.store.forgetRoomSelf(roomId), false);
  const d = ledger(t, 'd');
  assert.throws(() => d.store.receiveRoomUpdate(viaFile(a.store.buildRoomUpdate(roomId).update)), /Room not found/u);
});

test('R3: pulled review events stay beside the local chain and the graph\'s own reviews', t => {
  const { a, b, ga, roomId } = pair(t);
  const hash = id => ga.nodeHashes.find(entry => entry.id === id).sha256;
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash('port'), decision: 'approve', reviewer: 'Ana Ito' });
  a.store.reviewNode(ga.id, { nodeId: 'ship', nodeSha256: hash('ship'), decision: 'edit', label: 'Ship on Friday', reviewer: 'Ana Ito' });
  const head = b.store.verifyReviews();
  const own = b.store.graphReviews(ga.id);
  const added = sync(a, b, roomId);
  assert.equal(added.reviews, 2);
  assert.deepEqual(b.store.verifyReviews(), head, 'the local chain is unchanged');
  assert.deepEqual(b.store.graphReviews(ga.id), own, 'the graph\'s own reviews are unchanged');
  const party = b.store.getRoom(roomId).parties.find(entry => entry.party === 'ana');
  assert.deepEqual(party.syncedReviews.map(review => [review.nodeId, review.decision, review.label ?? null, review.reviewer]),
    [['port', 'approve', null, 'Ana Ito'], ['ship', 'edit', 'Ship on Friday', 'Ana Ito']]);
  assert.equal(b.store.getRoom(roomId).parties.find(entry => entry.party === 'ben').syncedReviews, undefined);
});

test('R3: two machines that disagree about one party show the proposal as disputed', t => {
  const { a, b, roomId, p1 } = pair(t);
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  sync(b, a, roomId);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  // Someone at A clicks "Reject as ben".
  a.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'reject' });
  assert.equal(state(a.store, roomId, p1).state, 'disputed');
});

test('R3: anything wrong in an update refuses all of it in fixed words', t => {
  const { a, b, ga, roomId, p1 } = pair(t);
  const hash = ga.nodeHashes.find(entry => entry.id === 'port').sha256;
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  a.store.reviewNode(ga.id, { nodeId: 'port', nodeSha256: hash, decision: 'approve', reviewer: 'Ana Ito' });
  const good = a.store.buildRoomUpdate(roomId).update;
  const before = b.dump();
  const refusals = [
    [{ ...good, format: 'context-ledger-parcel' }, /not a version 1 Context Ledger room update/u],
    [{ ...good, extra: 1 }, /not a version 1/u],
    [{ ...good, origin: 'A'.repeat(32) }, /not a version 1/u],
    [{ ...good, graphs: [...good.graphs].reverse() }, /not a version 1/u],
    [{ ...good, choices: [{ ...good.choices[0], choice: 'maybe' }] }, /not a version 1/u],
    [{ ...good, choices: [{ ...good.choices[0], seq: good.upTo.choices + 1 }] }, /not a version 1/u],
    [{ ...good, reviews: [{ ...good.reviews[0], reviewer: 'Someone else' }] }, /review event in this update does not check/u],
    [{ ...good, since: { ...good.since, reviews: good.upTo.reviews + 1 } }, /not a version 1/u],
    // Entries that do not link the heads they name.
    [{ ...good, heads: { ...good.heads, choices: { ...good.heads.choices, upTo: 'a'.repeat(64) } } }, /not a version 1/u],
    [{ ...good, choices: [] }, /not a version 1/u],
  ];
  for (const [update, words] of refusals) {
    assert.throws(() => b.store.receiveRoomUpdate(update), error => error instanceof InputError && words.test(error.message), JSON.stringify(update).slice(0, 80));
  }
  // Checks that need the ledger.
  const unknownProposal = relink({ ...good, choices: [{ ...good.choices[0], proposalId: 'f'.repeat(64) }] });
  assert.throws(() => b.store.receiveRoomUpdate(unknownProposal), /proposal that is not in the room/u);
  const otherSession = { ...good.reviews[0], sessionId: 'e'.repeat(64) };
  assert.throws(() => b.store.receiveRoomUpdate(relink({ ...good, reviews: [{ ...otherSession, hash: eventHash(otherSession) }] })), /node that is not in the room's graphs/u);
  assert.throws(() => a.store.receiveRoomUpdate(good), /written by this ledger/u);
  assert.equal(b.dump(), before, 'nothing stored');
  // A sequence number that comes back with other content: that ledger's history changed.
  b.store.receiveRoomUpdate(good);
  const rewritten = { ...good.reviews[0], decision: 'reject' };
  assert.throws(() => b.store.receiveRoomUpdate(relink({ ...good, reviews: [{ ...rewritten, hash: eventHash(rewritten) }] })), /history changed/u);
  assert.throws(() => parseRoomUpdate(Buffer.from('{')), /not a version 1/u);
  assert.throws(() => parseRoomUpdate(Buffer.alloc(8 * 1024 * 1024 + 1)), /at most 8 MiB/u);
  assert.throws(() => checkRoomUpdate(null), /not a version 1/u);
});

test('R3: a review event whose label looks like a credential stays home', t => {
  const { a, ga, roomId } = pair(t);
  const hash = ga.nodeHashes.find(entry => entry.id === 'ship').sha256;
  a.store.reviewNode(ga.id, { nodeId: 'ship', nodeSha256: hash, decision: 'edit', label: `Ship with token ${fakeToken}`, reviewer: 'Ana Ito' });
  const { update, withheld } = a.store.buildRoomUpdate(roomId);
  assert.equal(withheld, 1);
  assert.equal(update.reviews.length, 0);
  assert.ok(!JSON.stringify(update).includes(fakeToken));
});

test('R3: schema version 9 starts the choice log from the choices already made', t => {
  assert.ok(schemaVersion >= 9, 'the room-sync step is version 9');
  const { a, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'reject' });
  a.store.close();
  // Back to version 8: every version 9 object gone, as a file written before R3 has them.
  const raw = new DatabaseSync(a.path);
  const objects = () => raw.prepare("SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map(row => `${row.type} ${row.name}`);
  const atNine = objects();
  for (const name of ['room_choices_log_insert', 'room_choices_log_update', 'session_excerpts_received', 'sessions_received_gone']) raw.exec(`DROP TRIGGER ${name}`);
  for (const name of ['room_choice_log', 'synced_room_choices', 'synced_review_events', 'synced_links', 'room_sync_peers', 'room_sync_self',
    'room_sync_forgotten', 'received_sessions', 'ledger_origin']) raw.exec(`DROP TABLE ${name}`);
  raw.exec('PRAGMA user_version = 8;');
  const atEight = objects();
  raw.close();
  const store = openStore(a.path);
  let update;
  try {
    update = store.buildRoomUpdate(roomId).update;
  } finally {
    store.close();
  }
  assert.deepEqual(update.choices.map(entry => [entry.proposalId, entry.choice]), [[p1, 'confirm'], [p2, 'reject']]);
  assert.match(update.origin, /^[a-f0-9]{32}$/u);
  const check = new DatabaseSync(a.path);
  assert.throws(() => check.exec('DELETE FROM room_choice_log'), /append-only/u);
  assert.ok(atEight.length < atNine.length);
  assert.deepEqual(check.prepare("SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map(row => `${row.type} ${row.name}`), atNine,
    'the step makes every version 9 object again');
  check.close();
});

test('R3: room push and pull through files and through a relay', async t => {
  const { a, b, roomId, p1 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  b.store.decide(roomId, { proposalId: p1, party: 'ben', choice: 'confirm' });
  a.store.close();
  b.store.close();
  const file = join(a.folder, 'update.json');
  const pushed = await run(['room', 'push', roomId, '--out', file], a.env);
  assert.equal(pushed.code, 0, pushed.stderr);
  assert.match(pushed.stdout, /It carries 1 choice of party ana and 0 review events\./u);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await run(['room', 'push', roomId, '--out', file], a.env)).stderr.trim(), 'The output file already exists. Choose a new file.');
  const pulled = await run(['room', 'pull', file], b.env);
  assert.equal(pulled.code, 0, pulled.stderr);
  assert.match(pulled.stdout, /1 choice and 0 review events from another machine added\.\nAgreed here: 1 of 2 proposals\./u);
  // An update never stores as a parcel, and a parcel never as an update.
  assert.match((await run(['receive', file], b.env)).stderr, /not a version 1 Context Ledger parcel/u);
  const parcelFile = join(a.folder, 'parcel.json');
  writeFileSync(parcelFile, readFileSync(file, 'utf8').replace('context-ledger-room-update', 'context-ledger-parcel'));
  assert.match((await run(['room', 'pull', parcelFile], b.env)).stderr, /not a version 1 Context Ledger room update/u);

  const { server } = createRelay();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const relayed = await run(['room', 'push', roomId, '--relay', `http://127.0.0.1:${server.address().port}`], b.env);
  assert.equal(relayed.code, 0, relayed.stderr);
  const code = relayed.stdout.trim().split('\n').at(-1);
  const fetched = await run(['room', 'pull', '--from', code], a.env);
  assert.equal(fetched.code, 0, fetched.stderr);
  assert.match(fetched.stdout, /Agreed here: 1 of 2 proposals\.\nThe relay says it deleted its sealed copy\./u);
  // The copy is gone: the same code finds nothing.
  assert.match((await run(['room', 'pull', '--from', code], a.env)).stderr, /holds no parcel for this code/u);
  // A refused pull keeps the relay's copy, so it can be tried again.
  const again = (await run(['room', 'push', roomId, '--relay', `http://127.0.0.1:${server.address().port}`, '--full'], b.env)).stdout.trim().split('\n').at(-1);
  assert.match((await run(['room', 'pull', '--from', again], b.env)).stderr, /written by this ledger/u);
  assert.equal((await run(['room', 'pull', '--from', again], a.env)).code, 0, 'still there after the refusal');
});

test('R3: room push and pull take one source and one target', () => {
  const id = 'a'.repeat(64);
  assert.deepEqual(roomSyncArgs(['push', id, '--out', 'x.json']), { action: 'push', roomId: id, out: 'x.json', relay: undefined, full: false, as: undefined });
  assert.equal(roomSyncArgs(['push', id, '--relay', 'http://127.0.0.1:1', '--full']).full, true);
  assert.deepEqual(roomSyncArgs(['pull', 'x.json']), { action: 'pull', filePath: 'x.json', as: undefined });
  assert.deepEqual(roomSyncArgs(['pull', '--from', 'code', '--as', 'ben']), { action: 'pull', code: 'code', as: 'ben' });
  assert.deepEqual(roomSyncArgs(['status', id]), { action: 'status', roomId: id });
  assert.deepEqual(roomSyncArgs(['forget', id, '--origin', 'b'.repeat(32)]), { action: 'forget', roomId: id, origin: 'b'.repeat(32) });
  assert.deepEqual(roomSyncArgs(['renew-origin']), { action: 'renew-origin' });
  assert.deepEqual(roomSyncArgs(['forget', id, '--own-party']), { action: 'forget-self', roomId: id });
  for (const args of [['push', id], ['push', id, '--out', 'x', '--relay', 'y'], ['push', 'nothex', '--out', 'x'], ['pull'], ['pull', 'x', '--from', 'y'], ['pull', 'x', '--full'], ['pull', 'x', '--replace'], ['forget', id], ['forget', id, '--origin', 'B'.repeat(32)], ['forget', id, '--own-party', '--origin', 'b'.repeat(32)], ['renew-origin', id], ['status'], ['push', id, '--out', 'x', '--as', ''], ['push', id, '--out', 'x', '--replace'], ['push', id, '--out', 'x', '--bogus']]) {
    assert.throws(() => roomSyncArgs(args), /^Error: Usage: npm run ledger -- room push/u, JSON.stringify(args));
  }
});
