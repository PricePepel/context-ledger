// Card R3 (ADR-24): sync a room's choices and review events between the two machines
// whose parties made its graphs. An update carries what one ledger decided since what the
// other last acknowledged, linked into a chain per room, so the receiver knows exactly
// which history it continues and refuses one it cannot check. Pulled data is kept apart
// from local data and is never folded into the review chain. A pulled choice counts only
// for the other party, never for this machine's own, so a proposal is agreed here only
// after a person confirms it in this machine's browser. A ledger restored from a backup
// takes a new origin, and the other machine forgets the old one. The format and its checks
// are in src/room-update.mjs, the tables in src/room-sync-schema.mjs. Errors are fixed
// sentences that never echo a value.
import { randomBytes } from 'node:crypto';
import { InputError } from './errors.mjs';
import { serializeParcel } from './parcel.mjs';
import { eventHash } from './reviews.mjs';
import {
  batchBytes, checkRoomUpdate, choiceLink, genesis, linksOf, maxChoicesPerUpdate, maxReviewsPerUpdate, maxUpdateBytes, notUpdate, reviewLink,
  updateFormat,
} from './room-update.mjs';
import { findSecrets } from './secrets.mjs';

export { checkRoomUpdate, maxChoicesPerUpdate, maxReviewsPerUpdate, maxUpdateBytes, parseRoomUpdate, updateFormat } from './room-update.mjs';
export { roomSyncSchema } from './room-sync-schema.mjs';

/** At most this many other machines per room; a room syncs between two, so more means stale or forged origins. */
export const maxOriginsPerRoom = 8;
const restoredAdvice = 'If that machine was restored from a backup, it runs ledger room renew-origin, and you run ledger room forget with the room and its old origin '
  + '(ledger room status shows the origins).';
const historyChanged = `The other ledger's history changed since its last update, so this update was not stored. ${restoredAdvice}`;
const gap = 'This update starts after what this ledger holds from that machine, so it was not stored. '
  + 'Pull the updates in between, or ask for a full update (room push --full).';
const kinds = ['choices', 'reviews'];

/** The pairs of a room's graphs and the node hashes of each, as "session\0party" to a set of "node\0hash". */
const roomNodes = graphs => new Map(graphs.map(graph => [`${graph.packet.sessionId}\0${graph.packet.party}`,
  new Set((graph.nodeHashes ?? []).map(entry => `${entry.id}\0${entry.sha256}`))]));
const inRoom = (nodes, event) => nodes.get(`${event.sessionId}\0${event.party}`)?.has(`${event.nodeId}\0${event.nodeSha256}`) === true;

/**
 * This machine's own party in a room: the one it recorded on its first pull, else the one
 * whose graph was made here while the other came in a parcel, else null.
 */
export function selfParty(database, roomId, graphs) {
  const stored = database.prepare('SELECT party FROM room_sync_self WHERE room_id = ?').get(roomId)?.party;
  if (stored !== undefined) return stored;
  const received = graphs.map(graph => database.prepare('SELECT 1 AS yes FROM received_sessions WHERE session_id = ?').get(graph.packet.sessionId) !== undefined);
  return received[0] === received[1] ? null : graphs[received[0] ? 1 : 0].packet.party;
}

/**
 * The fold of one party's synced review events in one room, per origin: the latest event on
 * each current node hash. Kept beside the graph's own reviews, never mixed into them.
 */
export function syncedReviewsOf(database, roomId, graph) {
  if (graph?.packet.version !== 3 || !Array.isArray(graph.nodeHashes)) return [];
  // One indexed lookup per node of the snapshot, so the cost follows the graph and the
  // origins, not how many events were pulled (Codex round 8).
  const latestOnNode = database.prepare(`SELECT origin, seq, hash, node_id AS nodeId, node_sha256 AS nodeSha256, decision, label_json AS labelJson,
    reviewer, decided_at AS decidedAt FROM synced_review_events e WHERE room_id = ? AND session_id = ? AND party = ? AND node_id = ? AND node_sha256 = ?
    AND seq = (SELECT max(t.seq) FROM synced_review_events t WHERE t.room_id = e.room_id AND t.session_id = e.session_id AND t.party = e.party
      AND t.node_id = e.node_id AND t.node_sha256 = e.node_sha256 AND t.origin = e.origin) ORDER BY origin`);
  return graph.nodeHashes.flatMap(entry => latestOnNode.all(roomId, graph.packet.sessionId, graph.packet.party, entry.id, entry.sha256)).map(({ origin, hash, nodeId, nodeSha256, decision, labelJson, reviewer, decidedAt }) => ({
    origin, nodeId, nodeSha256, decision, ...(decision === 'edit' ? { label: JSON.parse(labelJson) } : {}), reviewer, decidedAt, event: hash,
  }));
}

export function mountRoomSync(database, readGraph, getRoom) {
  const prepared = new Map();
  const statement = sql => {
    if (!prepared.has(sql)) prepared.set(sql, database.prepare(sql));
    return prepared.get(sql);
  };
  const ledgerOrigin = () => statement('SELECT id FROM ledger_origin WHERE one = 1').get()?.id;

  /** The room's two graphs and this machine's own and other party's graph; or an InputError. */
  function sides(roomId, as) {
    const row = statement('SELECT graph_a AS a, graph_b AS b FROM rooms WHERE id = ?').get(roomId);
    if (!row) throw new InputError('Room not found. Open the room on this machine first.');
    const graphs = [readGraph(row.a), readGraph(row.b)];
    let self = selfParty(database, roomId, graphs);
    if (as !== undefined) {
      if (!graphs.some(graph => graph.packet.party === as)) throw new InputError('--as must name one of the two parties of this room.');
      if (self !== null && self !== as) throw new InputError('This machine already speaks for the other party in this room.');
      self = as;
    }
    if (self === null) {
      throw new InputError('This ledger cannot tell which party of this room is its own (it holds both graphs, or neither, as received). Name it with --as <party>.');
    }
    const local = graphs.find(graph => graph.packet.party === self);
    return { graphIds: [row.a, row.b], graphs, local, remote: graphs.find(graph => graph !== local) };
  }

  /** Walks this ledger's own entries for a room in order, with positions and links. */
  function* ownChoices(roomId, party) {
    let link = genesis;
    let seq = 0;
    for (const row of statement('SELECT proposal_id AS proposalId, party, choice FROM room_choice_log WHERE room_id = ? AND party = ? ORDER BY seq').iterate(roomId, party)) {
      seq += 1;
      link = choiceLink(link, row);
      yield { entry: { seq, proposalId: row.proposalId, party: row.party, choice: row.choice }, link };
    }
  }
  // Only events on the nodes of the room's two graph snapshots: a later graph of the same
  // session is not part of this room. Content is read only for what an update carries.
  function* ownEvents(graphs) {
    const nodes = roomNodes(graphs);
    let link = genesis;
    let seq = 0;
    for (const row of statement(`SELECT seq AS chainSeq, hash, session_id AS sessionId, party, node_id AS nodeId, node_sha256 AS nodeSha256 FROM review_events
      WHERE (session_id = ? AND party = ?) OR (session_id = ? AND party = ?) ORDER BY seq`).iterate(...graphs.flatMap(graph => [graph.packet.sessionId, graph.packet.party]))) {
      if (!inRoom(nodes, row)) continue;
      seq += 1;
      link = reviewLink(link, row.hash);
      yield { seq, chainSeq: row.chainSeq, link };
    }
  }
  function eventAt(chainSeq) {
    const { labelJson, ...row } = statement(`SELECT prev, hash, session_id AS sessionId, party, node_id AS nodeId, node_sha256 AS nodeSha256, decision,
      label_json AS labelJson, reviewer, decided_at AS decidedAt FROM review_events WHERE seq = ?`).get(chainSeq);
    const event = { ...row, ...(labelJson !== null ? { label: JSON.parse(labelJson) } : {}) };
    if (event.hash !== eventHash({ ...event, seq: chainSeq })) {
      throw new InputError('This ledger\'s review chain does not check, so nothing was written. Run ledger reviews verify.');
    }
    return event;
  }

  return {
    ledgerOrigin,

    /**
     * Card R3: an update for one room with this ledger's own party's choices and the review
     * events on the room's two graphs, from after what the peer heard from last acknowledged
     * (from the start with full, or with none), cut at a size and a count so the rest follows
     * in the next update. Review events whose label or reviewer looks like a credential go
     * as their hash alone. Reads only, on one snapshot, keeping only one batch in memory.
     */
    buildRoomUpdate(roomId, { full = false, as } = {}) {
      database.exec('BEGIN');
      try {
        const { graphIds, graphs, local } = sides(roomId, as);
        const party = local.packet.party;
        const peer = statement('SELECT acked_choices, acked_reviews FROM room_sync_peers WHERE room_id = ? ORDER BY heard DESC LIMIT 1').get(roomId);
        // One pass over this ledger's own history for the room: what follows `since`, up to a
        // count and a size, and the links at the start and the end of it.
        const collect = since => {
          const top = { choices: 0, reviews: 0 };
          const headAt = { choices: new Map([[0, genesis]]), reviews: new Map([[0, genesis]]) };
          const batch = { choices: [], reviews: [], withheld: [], withheldCount: 0 };
          let bytes = 0;
          let open = true;
          for (const { entry, link } of ownChoices(roomId, party)) {
            top.choices = entry.seq;
            if (entry.seq === since.choices) headAt.choices.set(entry.seq, link);
            if (entry.seq <= since.choices || !open) continue;
            const size = Buffer.byteLength(serializeParcel(entry));
            if (batch.choices.length >= maxChoicesPerUpdate || bytes + size > batchBytes) {
              open = false;
              continue;
            }
            bytes += size;
            batch.choices.push(entry);
            headAt.choices.set(entry.seq, link);
          }
          open = true;
          for (const { seq, chainSeq, link } of ownEvents(graphs)) {
            top.reviews = seq;
            if (seq === since.reviews) headAt.reviews.set(seq, link);
            if (seq <= since.reviews || !open) continue;
            const event = eventAt(chainSeq);
            const secret = findSecrets(event.reviewer).length > 0 || (event.label !== undefined && findSecrets(event.label).length > 0);
            const sent = secret ? { seq, hash: event.hash } : { seq, ...event };
            const size = Buffer.byteLength(serializeParcel(sent));
            if (batch.reviews.length + batch.withheld.length >= maxReviewsPerUpdate || bytes + size > batchBytes) {
              open = false;
              continue;
            }
            bytes += size;
            (secret ? batch.withheld : batch.reviews).push(sent);
            if (secret) batch.withheldCount += 1;
            headAt.reviews.set(seq, link);
          }
          return { top, headAt, ...batch };
        };
        let since = { choices: full || !peer ? 0 : peer.acked_choices, reviews: full || !peer ? 0 : peer.acked_reviews };
        let collected = collect(since);
        // A peer that acknowledges more than this ledger holds saw another history: start over.
        if (since.choices > collected.top.choices || since.reviews > collected.top.reviews) {
          since = { choices: since.choices > collected.top.choices ? 0 : since.choices, reviews: since.reviews > collected.top.reviews ? 0 : since.reviews };
          collected = collect(since);
        }
        const { top, headAt, choices, reviews, withheld, withheldCount } = collected;
        const last = list => list.at(-1)?.seq;
        const upTo = { choices: last(choices) ?? since.choices, reviews: Math.max(last(reviews) ?? 0, last(withheld) ?? 0) || since.reviews };
        const head = (kind, at) => headAt[kind].get(at);
        const heads = Object.fromEntries(kinds.map(kind => [kind, { since: head(kind, since[kind]), upTo: head(kind, upTo[kind]) }]));
        const acks = statement('SELECT origin, got_choices AS choices, got_reviews AS reviews FROM room_sync_peers WHERE room_id = ? ORDER BY origin')
          .all(roomId).map(row => ({ ...row }));
        const complete = upTo.choices === top.choices && upTo.reviews === top.reviews;
        const update = { format: updateFormat, version: 1, origin: ledgerOrigin(), roomId, graphs: graphIds, party, complete, since, upTo, heads,
          choices, reviews, withheld, acks };
        checkRoomUpdate(update);
        if (Buffer.byteLength(serializeParcel(update)) > maxUpdateBytes) throw new InputError('This room update would be over 8 MiB, so nothing was written.');
        return { update, withheld: withheldCount, more: !complete };
      } finally {
        database.exec('COMMIT');
      }
    },

    /**
     * Card R3: stores a checked update in one transaction, or nothing. Returns what it added
     * and the room as it now is. Per origin and room, an update must continue the history
     * this ledger holds from that origin: it starts at or before what is held (a later start
     * is a gap), names the link held at its start, and repeats every held position it covers
     * with the same link. An update that ends before what is held adds nothing and moves no
     * cursor. A forgotten origin is refused.
     */
    receiveRoomUpdate(update, { as } = {}) {
      checkRoomUpdate(update);
      database.exec('BEGIN IMMEDIATE');
      let pending = true;
      try {
        const own = ledgerOrigin();
        const { origin, roomId } = update;
        if (origin === own) throw new InputError('This update was written by this ledger.');
        const { graphIds, graphs, local, remote } = sides(roomId, as);
        if (graphIds[0] !== update.graphs[0] || graphIds[1] !== update.graphs[1]) throw new InputError(notUpdate);
        if (update.party !== remote.packet.party) {
          throw new InputError('This update speaks for this machine\'s own party in the room, so it was not stored.');
        }
        if (statement('SELECT 1 AS yes FROM room_sync_forgotten WHERE room_id = ? AND origin = ?').get(roomId, origin)) {
          throw new InputError('This ledger forgot that machine\'s history for this room. That machine runs ledger room renew-origin and pushes again.');
        }
        const proposals = new Set(getRoom(roomId).proposals.map(proposal => proposal.id));
        if (!update.choices.every(entry => proposals.has(entry.proposalId))) throw new InputError('This update names a proposal that is not in the room.');
        const nodes = roomNodes(graphs);
        if (!update.reviews.every(event => inRoom(nodes, event))) {
          throw new InputError('This update carries a review event for a node that is not in the room\'s graphs.');
        }
        let peer = statement('SELECT * FROM room_sync_peers WHERE room_id = ? AND origin = ?').get(roomId, origin);
        if (!peer) {
          const origins = statement('SELECT count(*) AS n FROM room_sync_peers WHERE room_id = ?').get(roomId).n;
          if (origins >= maxOriginsPerRoom) {
            throw new InputError('This room already holds updates from several other machines. Forget the ones that are gone (ledger room status, ledger room forget).');
          }
          peer = { got_choices: 0, got_reviews: 0, acked_choices: 0, acked_reviews: 0, heard: 0 };
        }
        const got = { choices: peer.got_choices, reviews: peer.got_reviews };
        const linkAt = statement('SELECT link FROM synced_links WHERE origin = ? AND room_id = ? AND kind = ? AND seq = ?');
        for (const kind of kinds) {
          if (update.since[kind] > got[kind]) throw new InputError(gap);
          const held = update.since[kind] === 0 ? genesis : linkAt.get(origin, roomId, kind, update.since[kind])?.link;
          if (held !== update.heads[kind].since) throw new InputError(historyChanged);
        }
        const links = linksOf(update);
        const hashAt = statement("SELECT seq FROM synced_links WHERE origin = ? AND room_id = ? AND kind = 'reviews' AND hash = ?");
        const addLink = statement('INSERT INTO synced_links (origin, room_id, kind, seq, link, hash) VALUES (?, ?, ?, ?, ?, ?)');
        const fresh = new Set();
        for (const kind of kinds) {
          for (const [seq, link, hash = null] of links[kind]) {
            const have = linkAt.get(origin, roomId, kind, seq);
            if (have) {
              if (have.link !== link) throw new InputError(historyChanged);
              continue;
            }
            // One decision has one place in its ledger's history.
            if (hash !== null && hashAt.get(origin, roomId, hash)) throw new InputError(historyChanged);
            addLink.run(origin, roomId, kind, seq, link, hash);
            fresh.add(`${kind}\0${seq}`);
          }
        }
        const addChoice = statement('INSERT INTO synced_room_choices (origin, room_id, seq, proposal_id, party, choice) VALUES (?, ?, ?, ?, ?, ?)');
        const added = { choices: 0, reviews: 0 };
        for (const entry of update.choices.filter(entry => fresh.has(`choices\0${entry.seq}`))) {
          addChoice.run(origin, roomId, entry.seq, entry.proposalId, entry.party, entry.choice);
          added.choices += 1;
        }
        const addEvent = statement(`INSERT INTO synced_review_events (origin, room_id, seq, hash, prev, session_id, party, node_id, node_sha256, decision,
          label_json, reviewer, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        // An event held so far as its hash alone (a copy sent with it withheld) gets its
        // content when an update brings the full event at the same, already checked, link.
        const hasEvent = statement('SELECT 1 AS yes FROM synced_review_events WHERE origin = ? AND room_id = ? AND seq = ?');
        for (const event of update.reviews.filter(entry => fresh.has(`reviews\0${entry.seq}`) || !hasEvent.get(origin, roomId, entry.seq))) {
          addEvent.run(origin, roomId, event.seq, event.hash, event.prev, event.sessionId, event.party, event.nodeId, event.nodeSha256, event.decision,
            event.decision === 'edit' ? JSON.stringify(event.label) : null, event.reviewer, event.decidedAt);
          added.reviews += 1;
        }
        statement('INSERT OR IGNORE INTO room_sync_self (room_id, party) VALUES (?, ?)').run(roomId, local.packet.party);
        // Per kind, what is now held without a gap: the further of what was held and where this
        // update ends, so an update ahead on one chain and behind on the other still moves the
        // first (Codex round 7).
        const held = { choices: Math.max(got.choices, update.upTo.choices), reviews: Math.max(got.reviews, update.upTo.reviews) };
        // An update behind on a chain and ahead on none is an old one, or the first batch of a
        // resend: it does not make that peer the one heard from last.
        const older = kinds.some(kind => update.upTo[kind] < got[kind]) && !kinds.some(kind => update.upTo[kind] > got[kind]);
        // The peer's word on what it holds from this ledger counts from every update, even when
        // lower (it may have lost data); no entry means it holds nothing. Ignoring it on an older
        // update could stall two machines that both resend from the start (Codex round 9). A
        // stale one costs at most a resend the peer ignores, or a gap it refuses and --full ends.
        const ack = update.acks.find(entry => entry.origin === own) ?? { choices: 0, reviews: 0 };
        const latest = statement('SELECT coalesce(max(heard), 0) AS n FROM room_sync_peers WHERE room_id = ?').get(roomId).n;
        const heard = older || (peer.heard > 0 && peer.heard === latest) ? peer.heard : latest + 1;
        statement(`INSERT INTO room_sync_peers (room_id, origin, got_choices, got_reviews, acked_choices, acked_reviews, heard) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (room_id, origin) DO UPDATE SET got_choices = excluded.got_choices, got_reviews = excluded.got_reviews,
            acked_choices = excluded.acked_choices, acked_reviews = excluded.acked_reviews, heard = excluded.heard`)
          .run(roomId, origin, held.choices, held.reviews, ack.choices, ack.reviews, heard);
        // Read before the commit, so a pull that reports success has stored exactly this.
        const room = getRoom(roomId);
        database.exec('COMMIT');
        pending = false;
        return { room, choices: added.choices, reviews: added.reviews };
      } finally {
        if (pending) database.exec('ROLLBACK');
      }
    },

    /** Card R3: the other machines this ledger holds updates from for a room, heard from last first. */
    roomSyncStatus(roomId) {
      if (!statement('SELECT 1 AS yes FROM rooms WHERE id = ?').get(roomId)) throw new InputError('Room not found. Open the room on this machine first.');
      return {
        origin: ledgerOrigin(),
        self: statement('SELECT party FROM room_sync_self WHERE room_id = ?').get(roomId)?.party ?? null,
        peers: statement(`SELECT origin, got_choices AS choices, got_reviews AS reviews FROM room_sync_peers WHERE room_id = ? ORDER BY heard DESC`)
          .all(roomId).map(row => ({ ...row })),
        forgotten: statement('SELECT origin FROM room_sync_forgotten WHERE room_id = ? ORDER BY origin').all(roomId).map(row => row.origin),
      };
    },

    /** Card R3: drops all that one origin sent about a room and refuses it from now on. */
    forgetRoomOrigin(roomId, origin) {
      database.exec('BEGIN IMMEDIATE');
      let pending = true;
      try {
        if (!statement('SELECT 1 AS yes FROM rooms WHERE id = ?').get(roomId)) throw new InputError('Room not found. Open the room on this machine first.');
        let dropped = 0;
        for (const table of ['synced_room_choices', 'synced_review_events', 'synced_links', 'room_sync_peers']) {
          dropped += Number(statement(`DELETE FROM ${table} WHERE room_id = ? AND origin = ?`).run(roomId, origin).changes);
        }
        statement('INSERT OR IGNORE INTO room_sync_forgotten (room_id, origin) VALUES (?, ?)').run(roomId, origin);
        database.exec('COMMIT');
        pending = false;
        return dropped;
      } finally {
        if (pending) database.exec('ROLLBACK');
      }
    },

    /**
     * Card R3: gives this ledger a new random origin, after it was restored from a backup.
     * Other machines then see a new history from it, and forget the old origin.
     */
    renewOrigin() {
      const id = randomBytes(16).toString('hex');
      database.exec('BEGIN IMMEDIATE');
      try {
        statement('UPDATE ledger_origin SET id = ? WHERE one = 1').run(id);
        // What peers acknowledged was held from the old origin; under the new one they hold
        // nothing yet, so the next push starts from the beginning (review round 6).
        statement('UPDATE room_sync_peers SET acked_choices = 0, acked_reviews = 0').run();
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
      return id;
    },

    /**
     * Card R3: forgets which party of a room this machine recorded as its own, for a person
     * who named the wrong one with --as. The next pull records it again.
     */
    forgetRoomSelf(roomId) {
      if (!statement('SELECT 1 AS yes FROM rooms WHERE id = ?').get(roomId)) throw new InputError('Room not found. Open the room on this machine first.');
      return Number(statement('DELETE FROM room_sync_self WHERE room_id = ?').run(roomId).changes) > 0;
    },
  };
}
