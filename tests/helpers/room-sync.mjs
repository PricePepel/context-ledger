// Card R3: shared fixtures for the room sync tests. Synthetic transcripts, parties and
// reviewer names only; the fake token is put together from fragments so no committed file
// holds one whole.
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

export const uuid = (n, s = 'a') => `0000000${n}-${s.repeat(4)}-4bbb-8ccc-00000000000${n}`;

export const claude = (turns, s) => turns
  .map(([role, text], index) => JSON.stringify({ type: role, uuid: uuid(index + 1, s), message: { role, content: text } })).join('\n');

export const fakeToken = ['gh', 'p_', 'Ab3D'.repeat(9)].join('');

const anaTurns = [['user', 'Ana: the adapter ships on port 4317.'], ['assistant', 'Noted: port 4317 on Friday.']];

const benTurns = [['user', 'Ben: the client calls port 4317.'], ['assistant', 'Noted: the client uses 4317.']];

const tables = ['room_choices', 'room_choice_log', 'synced_room_choices', 'synced_review_events', 'synced_links', 'room_sync_peers', 'room_sync_self',
  'room_sync_forgotten', 'review_events'];

export function ledger(t, name) {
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

export const send = (from, to, graphId) => {
  const graph = from.store.getGraph(graphId);
  to.store.receiveParcel(parseParcel(Buffer.from(buildParcel(graph, from.store.get(graph.packet.sessionId)).text)));
};

/** An update through its file form, as `room pull` reads it. */
export const viaFile = update => parseRoomUpdate(Buffer.from(serializeParcel(update)));

/** A crafted update linked again: its since heads as given (or kept), its upTo heads from its entries. */
export function relink(update, since = {}) {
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
export function pair(t) {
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

export const state = (store, roomId, proposalId) => store.getRoom(roomId).proposals.find(proposal => proposal.id === proposalId);

export const sync = (from, to, roomId, options) => to.store.receiveRoomUpdate(viaFile(from.store.buildRoomUpdate(roomId, options).update));

export function run(args, env) {
  return new Promise(resolve => {
    execFile(process.execPath, ['src/cli.mjs', ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr: stderr.split('\n').filter(line => !/ExperimentalWarning|trace-warnings/u.test(line)).join('\n') });
    });
  });
}

export const count = (ledgerOf, sql, ...params) => {
  const raw = new DatabaseSync(ledgerOf.path, { readOnly: true });
  try {
    return raw.prepare(sql).get(...params).n;
  } finally {
    raw.close();
  }
};

/** Ana's second graph from the same session, and a second room with Ben's graph on both machines. */
export function secondRoom(a, b, ga, gb) {
  const packet = a.store.getGraph(ga.id).packet;
  const ga2 = a.store.publishGraph({ ...packet, nodes: [...packet.nodes,
    { id: 'demo', kind: 'decision', label: 'Demo on Friday', evidence: [{ message: `u:${uuid(2, 'a')}` }] }] });
  send(a, b, ga2.id);
  b.store.openRoom({ graphIds: [ga2.id, gb.id] });
  return a.store.openRoom({ graphIds: [ga2.id, gb.id] }).id;
}

/** Closes a ledger, runs SQL on its file, and opens it again (a restore from a backup). */
export function restore(ledgerOf, sql) {
  ledgerOf.store.close();
  const raw = new DatabaseSync(ledgerOf.path);
  raw.exec(sql);
  raw.close();
  return openStore(ledgerOf.path);
}
