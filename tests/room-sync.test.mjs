// Card R3 (ADR-24): a room's choices and review events move between the two machines whose
// parties made its graphs. Synthetic transcripts, parties and reviewer names only; the fake
// token is put together from fragments so no committed file holds one whole.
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

const uuid = (n, s = 'a') => `0000000${n}-${s.repeat(4)}-4bbb-8ccc-00000000000${n}`;
const claude = (turns, s) => turns
  .map(([role, text], index) => JSON.stringify({ type: role, uuid: uuid(index + 1, s), message: { role, content: text } })).join('\n');
const fakeToken = ['gh', 'p_', 'Ab3D'.repeat(9)].join('');
const anaTurns = [['user', 'Ana: the adapter ships on port 4317.'], ['assistant', 'Noted: port 4317 on Friday.']];
const benTurns = [['user', 'Ben: the client calls port 4317.'], ['assistant', 'Noted: the client uses 4317.']];
const tables = ['room_choices', 'room_choice_log', 'synced_room_choices', 'synced_review_events', 'room_sync_peers', 'review_events'];

function ledger(t, name) {
  const folder = mkdtempSync(join(tmpdir(), `ledger-r3-${name}-`));
  const path = join(folder, 'ledger.sqlite');
  const store = openStore(path);
  t.after(() => {
    try { store.close(); } catch { /* closed by the test */ }
    rmSync(folder, { recursive: true, force: true });
  });
  const dump = () => {
    const raw = new DatabaseSync(path, { readOnly: true });
    try {
      return JSON.stringify(tables.map(table => raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()));
    } finally {
      raw.close();
    }
  };
  return { folder, path, store, dump, env: { CONTEXT_LEDGER_DB: path } };
}

const send = (from, to, graphId) => {
  const graph = from.store.getGraph(graphId);
  to.store.receiveParcel(parseParcel(Buffer.from(buildParcel(graph, from.store.get(graph.packet.sessionId)).text)));
};
/** An update through its file form, as `room pull` reads it. */
const viaFile = update => parseRoomUpdate(Buffer.from(serializeParcel(update)));
/** A crafted update linked again: its since heads as given (or kept), its upTo heads from its entries. */
function relink(update, since = {}) {
  const heads = {};
  for (const kind of ['choices', 'reviews']) {
    heads[kind] = { since: since[kind] ?? (update.since[kind] === 0 ? genesis : update.heads[kind].since), upTo: '' };
  }
  const draft = { ...update, heads };
  const links = linksOf(draft);
  for (const kind of ['choices', 'reviews']) heads[kind].upTo = links[kind].at(-1)?.[1] ?? heads[kind].since;
  return draft;
}

/** Ana made GA on A, Ben made GB on B; each received the other's graph and opened the room. */
function pair(t) {
  const a = ledger(t, 'a');
  const b = ledger(t, 'b');
  const sa = a.store.importTranscript({ provider: 'claude', source: 'ana.jsonl', transcript: claude(anaTurns, 'a') });
  const ga = a.store.publishGraph({ version: 3, sessionId: sa.id, party: 'ana', edges: [], nodes: [
    { id: 'port', kind: 'decision', label: 'Port 4317', evidence: [{ message: `u:${uuid(1, 'a')}` }] },
    { id: 'ship', kind: 'action', status: 'pending', label: 'Ship Friday', evidence: [{ message: `u:${uuid(2, 'a')}` }] },
  ] });
  send(a, b, ga.id);
  const sb = b.store.importTranscript({ provider: 'claude', source: 'ben.jsonl', transcript: claude(benTurns, 'b') });
  const gb = b.store.publishGraph({ version: 3, sessionId: sb.id, party: 'ben', edges: [], nodes: [
    { id: 'client', kind: 'action', status: 'pending', label: 'Client calls 4317', evidence: [{ message: `u:${uuid(1, 'b')}` }] },
    { id: 'uses', kind: 'decision', label: 'Client uses 4317', evidence: [{ message: `u:${uuid(2, 'b')}` }] },
  ], links: [{ from: 'client', graph: ga.id, to: 'ship', type: 'matches' }, { from: 'uses', graph: ga.id, to: 'port', type: 'conflicts' }] });
  send(b, a, gb.id);
  const roomA = a.store.openRoom({ graphIds: [ga.id, gb.id] });
  const roomB = b.store.openRoom({ graphIds: [gb.id, ga.id] });
  assert.equal(roomA.id, roomB.id, 'the same room ID on both machines');
  const [p1, p2] = roomA.proposals.map(proposal => proposal.id);
  return { a, b, ga, gb, roomId: roomA.id, p1, p2 };
}

const state = (store, roomId, proposalId) => store.getRoom(roomId).proposals.find(proposal => proposal.id === proposalId);
const sync = (from, to, roomId, options) => to.store.receiveRoomUpdate(viaFile(from.store.buildRoomUpdate(roomId, options).update));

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
  assert.throws(() => b.store.receiveRoomUpdate(viaFile(first)), /older than what this ledger already holds/u);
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
  assert.throws(() => a.store.receiveRoomUpdate(viaFile(forged)), /party whose graph was made on this machine/u);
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
  assert.throws(() => c.store.buildRoomUpdate(roomId), /one graph made here and one received/u);
  assert.throws(() => c.store.receiveRoomUpdate(viaFile(a.store.buildRoomUpdate(roomId).update)), /one graph made here and one received/u);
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
  assert.equal(schemaVersion, 9);
  const { a, roomId, p1, p2 } = pair(t);
  a.store.decide(roomId, { proposalId: p1, party: 'ana', choice: 'confirm' });
  a.store.decide(roomId, { proposalId: p2, party: 'ana', choice: 'reject' });
  a.store.close();
  // Back to version 8: the version 9 objects gone, as a file written before R3 has them.
  const raw = new DatabaseSync(a.path);
  raw.exec(`DROP TRIGGER room_choices_log_insert; DROP TRIGGER room_choices_log_update; DROP TRIGGER room_choice_log_keep;
    DROP TRIGGER room_choice_log_keep_rows; DROP TABLE room_choice_log; DROP TABLE synced_room_choices; DROP TABLE synced_review_events;
    DROP TABLE room_sync_peers; DROP TABLE ledger_origin; PRAGMA user_version = 8;`);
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
  check.close();
});

function run(args, env) {
  return new Promise(resolve => {
    execFile(process.execPath, ['src/cli.mjs', ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr: stderr.split('\n').filter(line => !/ExperimentalWarning|trace-warnings/u.test(line)).join('\n') });
    });
  });
}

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
});

test('R3: room push and pull take one source and one target', () => {
  const id = 'a'.repeat(64);
  assert.deepEqual(roomSyncArgs(['push', id, '--out', 'x.json']), { action: 'push', roomId: id, out: 'x.json', relay: undefined, full: false });
  assert.equal(roomSyncArgs(['push', id, '--relay', 'http://127.0.0.1:1', '--full']).full, true);
  assert.deepEqual(roomSyncArgs(['pull', 'x.json']), { action: 'pull', filePath: 'x.json', replace: false });
  assert.deepEqual(roomSyncArgs(['pull', '--from', 'code', '--replace']), { action: 'pull', code: 'code', replace: true });
  for (const args of [['push', id], ['push', id, '--out', 'x', '--relay', 'y'], ['push', 'nothex', '--out', 'x'], ['pull'], ['pull', 'x', '--from', 'y'], ['pull', 'x', '--full'], ['push', id, '--out', 'x', '--replace'], ['push', id, '--out', 'x', '--bogus']]) {
    assert.throws(() => roomSyncArgs(args), /^Error: Usage: npm run ledger -- room push/u, JSON.stringify(args));
  }
});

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

const count = (ledgerOf, sql, ...params) => {
  const raw = new DatabaseSync(ledgerOf.path, { readOnly: true });
  try {
    return raw.prepare(sql).get(...params).n;
  } finally {
    raw.close();
  }
};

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

/** Ana's second graph from the same session, and a second room with Ben's graph on both machines. */
function secondRoom(a, b, ga, gb) {
  const packet = a.store.getGraph(ga.id).packet;
  const ga2 = a.store.publishGraph({ ...packet, nodes: [...packet.nodes,
    { id: 'demo', kind: 'decision', label: 'Demo on Friday', evidence: [{ message: `u:${uuid(2, 'a')}` }] }] });
  send(a, b, ga2.id);
  b.store.openRoom({ graphIds: [ga2.id, gb.id] });
  return a.store.openRoom({ graphIds: [ga2.id, gb.id] }).id;
}

/** Closes a ledger, runs SQL on its file, and opens it again (a restore from a backup). */
function restore(ledgerOf, sql) {
  ledgerOf.store.close();
  const raw = new DatabaseSync(ledgerOf.path);
  raw.exec(sql);
  raw.close();
  return openStore(ledgerOf.path);
}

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
