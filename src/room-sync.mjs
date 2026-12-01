// Card R3 (ADR-24): sync a room's choices and review events between the two machines
// whose parties made its graphs. An update carries what one ledger decided since what the
// other last acknowledged, linked into a chain per room, so the receiver knows exactly
// which history it continues. Pulled data is kept apart from local data and is never
// folded into the review chain. A pulled choice counts only for the party whose graph this
// ledger received, so a proposal is agreed here only after a person confirms it in this
// machine's browser. The format and its checks are in src/room-update.mjs. Errors are
// fixed sentences that never echo a value.
import { InputError } from './errors.mjs';
import { serializeParcel } from './parcel.mjs';
import { eventHash } from './reviews.mjs';
import {
  batchBytes, checkRoomUpdate, choiceLink, genesis, linksOf, maxChoicesPerUpdate, maxReviewsPerUpdate, maxUpdateBytes, notUpdate, reviewLink,
  updateFormat,
} from './room-update.mjs';
import { findSecrets } from './secrets.mjs';

export { checkRoomUpdate, maxChoicesPerUpdate, maxReviewsPerUpdate, maxUpdateBytes, parseRoomUpdate, updateFormat } from './room-update.mjs';

/** The version 9 tables (src/migrate.mjs). Existing choices start the log in the order they were made. */
export const roomSyncSchema = `
  CREATE TABLE IF NOT EXISTS ledger_origin (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    id TEXT NOT NULL CHECK (length(id) = 32)
  ) STRICT;
  INSERT OR IGNORE INTO ledger_origin (one, id) VALUES (1, lower(hex(randomblob(16))));
  CREATE TABLE IF NOT EXISTS room_choice_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    proposal_id TEXT NOT NULL,
    party TEXT NOT NULL,
    choice TEXT NOT NULL CHECK (choice IN ('confirm', 'reject'))
  ) STRICT;
  INSERT INTO room_choice_log (room_id, proposal_id, party, choice)
    SELECT room_id, proposal_id, party, choice FROM room_choices
    WHERE NOT EXISTS (SELECT 1 FROM room_choice_log) ORDER BY rowid;
  CREATE TRIGGER IF NOT EXISTS room_choices_log_insert AFTER INSERT ON room_choices BEGIN
    INSERT INTO room_choice_log (room_id, proposal_id, party, choice) VALUES (NEW.room_id, NEW.proposal_id, NEW.party, NEW.choice);
  END;
  CREATE TRIGGER IF NOT EXISTS room_choices_log_update AFTER UPDATE OF choice ON room_choices WHEN OLD.choice IS NOT NEW.choice BEGIN
    INSERT INTO room_choice_log (room_id, proposal_id, party, choice) VALUES (NEW.room_id, NEW.proposal_id, NEW.party, NEW.choice);
  END;
  CREATE TRIGGER IF NOT EXISTS room_choice_log_keep BEFORE UPDATE ON room_choice_log BEGIN
    SELECT RAISE(ABORT, 'room_choice_log is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS room_choice_log_keep_rows BEFORE DELETE ON room_choice_log BEGIN
    SELECT RAISE(ABORT, 'room_choice_log is append-only');
  END;
  CREATE TABLE IF NOT EXISTS synced_room_choices (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    seq INTEGER NOT NULL,
    proposal_id TEXT NOT NULL,
    party TEXT NOT NULL,
    choice TEXT NOT NULL CHECK (choice IN ('confirm', 'reject')),
    PRIMARY KEY (origin, room_id, seq)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS synced_review_events (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    seq INTEGER NOT NULL,
    hash TEXT NOT NULL,
    prev TEXT NOT NULL,
    session_id TEXT NOT NULL,
    party TEXT NOT NULL,
    node_id TEXT NOT NULL,
    node_sha256 TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('approve', 'edit', 'reject')),
    label_json TEXT,
    reviewer TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    PRIMARY KEY (origin, room_id, seq)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS synced_links (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    kind TEXT NOT NULL CHECK (kind IN ('choices', 'reviews')),
    seq INTEGER NOT NULL,
    link TEXT NOT NULL,
    hash TEXT,
    PRIMARY KEY (origin, room_id, kind, seq)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS synced_replaced (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    kind TEXT NOT NULL,
    seq INTEGER NOT NULL,
    link TEXT NOT NULL,
    PRIMARY KEY (origin, room_id, kind, seq)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS synced_discarded (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    link TEXT NOT NULL,
    PRIMARY KEY (origin, room_id, link)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_sync_peers (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    origin TEXT NOT NULL,
    got_choices INTEGER NOT NULL DEFAULT 0,
    got_reviews INTEGER NOT NULL DEFAULT 0,
    acked_choices INTEGER NOT NULL DEFAULT 0,
    acked_reviews INTEGER NOT NULL DEFAULT 0,
    heard INTEGER NOT NULL DEFAULT 0,
    pending INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0, 1)),
    PRIMARY KEY (room_id, origin)
  ) STRICT;
`;

const historyChanged = 'The other ledger\'s history changed since its last update (it may have been restored from a backup), so this update was not stored. '
  + 'If you trust it, ask for a full update (room push --full) and pull it with --replace.';
const needsFull = 'Only a full update (room push --full) can replace what another machine sent.';
const wentBack = 'This update is older than what this ledger already holds from that machine, or that machine went back to a backup, so it was not stored. '
  + 'If the other machine was restored, ask for a full update (room push --full) and pull it with --replace.';
const gap = 'This update starts after what this ledger holds from that machine, so it was not stored. '
  + 'Pull the updates in between, or ask for a full update (room push --full).';
const discarded = 'This update repeats part of a history you replaced, so it is an old file, and it was not stored.';
const kinds = ['choices', 'reviews'];

/** The pairs of a room's graphs and the node hashes of each, as "session\0party" to a set of "node\0hash". */
const roomNodes = graphs => new Map(graphs.map(graph => [`${graph.packet.sessionId}\0${graph.packet.party}`,
  new Set((graph.nodeHashes ?? []).map(entry => `${entry.id}\0${entry.sha256}`))]));
const inRoom = (nodes, event) => nodes.get(`${event.sessionId}\0${event.party}`)?.has(`${event.nodeId}\0${event.nodeSha256}`) === true;

/**
 * The fold of one party's synced review events in one room, per origin: the latest event on
 * each current node hash. Kept beside the graph's own reviews, never mixed into them. An
 * origin whose history is being replaced in parts is left out until it is complete.
 */
export function syncedReviewsOf(database, roomId, graph) {
  if (graph?.packet.version !== 3 || !Array.isArray(graph.nodeHashes)) return [];
  const rows = database.prepare(`SELECT origin, seq, hash, node_id AS nodeId, node_sha256 AS nodeSha256, decision, label_json AS labelJson,
    reviewer, decided_at AS decidedAt FROM synced_review_events e WHERE room_id = ? AND session_id = ? AND party = ?
    AND NOT EXISTS (SELECT 1 FROM room_sync_peers p WHERE p.room_id = e.room_id AND p.origin = e.origin AND p.pending = 1) ORDER BY origin, seq`)
    .all(roomId, graph.packet.sessionId, graph.packet.party);
  const current = new Map(graph.nodeHashes.map(entry => [entry.id, entry.sha256]));
  const latest = new Map();
  for (const row of rows) {
    if (current.get(row.nodeId) === row.nodeSha256) latest.set(`${row.origin}\0${row.nodeId}`, row);
  }
  return [...latest.values()].map(({ origin, hash, nodeId, nodeSha256, decision, labelJson, reviewer, decidedAt }) => ({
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
  const received = sessionId => statement('SELECT 1 AS yes FROM session_excerpts WHERE session_id = ?').get(sessionId) !== undefined;

  /** The room's two graphs, and which one this ledger made and which it received; or an InputError. */
  function sides(roomId) {
    const row = statement('SELECT graph_a AS a, graph_b AS b FROM rooms WHERE id = ?').get(roomId);
    if (!row) throw new InputError('Room not found. Open the room on this machine first.');
    const graphs = [readGraph(row.a), readGraph(row.b)];
    const flags = graphs.map(graph => received(graph.packet.sessionId));
    if (flags[0] === flags[1]) {
      throw new InputError('A room syncs between the two machines whose parties made its graphs: one graph made here and one received in a parcel.');
    }
    return { graphIds: [row.a, row.b], graphs, local: graphs[flags[0] ? 1 : 0], remote: graphs[flags[0] ? 0 : 1] };
  }

  /** This ledger's own entries for a room, in order, each with its position and link. */
  function ownEntries(roomId, graphs, party) {
    let link = genesis;
    const choices = statement('SELECT proposal_id AS proposalId, party, choice FROM room_choice_log WHERE room_id = ? AND party = ? ORDER BY seq')
      .all(roomId, party).map((row, index) => ({ entry: { seq: index + 1, ...row }, link: (link = choiceLink(link, row)) }));
    // Only events on the nodes of the room's two graph snapshots: a later graph of the same
    // session is not part of this room.
    const nodes = roomNodes(graphs);
    const pairs = graphs.flatMap(graph => [graph.packet.sessionId, graph.packet.party]);
    link = genesis;
    const reviews = statement(`SELECT prev, hash, session_id AS sessionId, party, node_id AS nodeId, node_sha256 AS nodeSha256, decision,
      label_json AS labelJson, reviewer, decided_at AS decidedAt, seq AS chainSeq FROM review_events
      WHERE (session_id = ? AND party = ?) OR (session_id = ? AND party = ?) ORDER BY seq`).all(...pairs)
      .filter(row => inRoom(nodes, row)).map(({ labelJson, chainSeq, ...row }, index) => {
        const event = { ...row, ...(labelJson !== null ? { label: JSON.parse(labelJson) } : {}) };
        if (event.hash !== eventHash({ ...event, seq: chainSeq })) {
          throw new InputError('This ledger\'s review chain does not check, so nothing was written. Run ledger reviews verify.');
        }
        return { entry: { seq: index + 1, ...event }, link: (link = reviewLink(link, event.hash)) };
      });
    return { choices, reviews };
  }

  return {
    ledgerOrigin,

    /**
     * Card R3: an update for one room with this ledger's own party's choices and the review
     * events on the room's two graphs, from after what the peer heard from last acknowledged
     * (from the start with full, or with none), cut at a size and a count so the rest follows
     * in the next update. Review events whose label or reviewer looks like a credential go
     * as their hash alone. Reads only, on one snapshot.
     */
    buildRoomUpdate(roomId, { full = false } = {}) {
      const { graphIds, graphs, local } = sides(roomId);
      const party = local.packet.party;
      database.exec('BEGIN');
      try {
        const own = ownEntries(roomId, graphs, party);
        const top = { choices: own.choices.length, reviews: own.reviews.length };
        const peer = statement('SELECT acked_choices, acked_reviews FROM room_sync_peers WHERE room_id = ? ORDER BY heard DESC LIMIT 1').get(roomId);
        const since = { choices: 0, reviews: 0 };
        for (const kind of kinds) {
          // A peer that acknowledges more than this ledger holds saw another history: start over.
          if (!full && peer && peer[`acked_${kind}`] <= top[kind]) since[kind] = peer[`acked_${kind}`];
        }
        let bytes = 0;
        let withheldCount = 0;
        const upTo = { ...since };
        const choices = [];
        const reviews = [];
        const withheld = [];
        for (const { entry } of own.choices.slice(since.choices)) {
          // Measured as the file writes it, escapes included.
          const size = Buffer.byteLength(serializeParcel(entry));
          if (choices.length >= maxChoicesPerUpdate || bytes + size > batchBytes) break;
          bytes += size;
          choices.push(entry);
          upTo.choices = entry.seq;
        }
        for (const { entry } of own.reviews.slice(since.reviews)) {
          const secret = findSecrets(entry.reviewer).length > 0 || (entry.label !== undefined && findSecrets(entry.label).length > 0);
          const sent = secret ? { seq: entry.seq, hash: entry.hash } : entry;
          const size = Buffer.byteLength(serializeParcel(sent));
          if (reviews.length + withheld.length >= maxReviewsPerUpdate || bytes + size > batchBytes) break;
          bytes += size;
          (secret ? withheld : reviews).push(sent);
          if (secret) withheldCount += 1;
          upTo.reviews = entry.seq;
        }
        const head = (list, at) => (at === 0 ? genesis : list[at - 1].link);
        const heads = Object.fromEntries(kinds.map(kind => [kind, { since: head(own[kind], since[kind]), upTo: head(own[kind], upTo[kind]) }]));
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
     * and the room as it now is. Per origin and room, an update is refused when it does not
     * continue the history this ledger holds from that origin (a restored backup, or a forged
     * update), ends before it (an old file), starts after it (a gap), or repeats links a
     * replace discarded. With replace, a full update starts that origin's history in this
     * room over; when it comes in parts, the origin counts again once the last part is in.
     */
    receiveRoomUpdate(update, { replace = false } = {}) {
      checkRoomUpdate(update);
      database.exec('BEGIN IMMEDIATE');
      let pending = true;
      try {
        const own = ledgerOrigin();
        const { origin, roomId } = update;
        if (origin === own) throw new InputError('This update was written by this ledger.');
        const { graphIds, graphs, remote } = sides(roomId);
        if (graphIds[0] !== update.graphs[0] || graphIds[1] !== update.graphs[1]) throw new InputError(notUpdate);
        if (update.party !== remote.packet.party) {
          throw new InputError('This update comes from the party whose graph was made on this machine, so it was not stored.');
        }
        const proposals = new Set(getRoom(roomId).proposals.map(proposal => proposal.id));
        if (!update.choices.every(entry => proposals.has(entry.proposalId))) throw new InputError('This update names a proposal that is not in the room.');
        const nodes = roomNodes(graphs);
        if (!update.reviews.every(event => inRoom(nodes, event))) {
          throw new InputError('This update carries a review event for a node that is not in the room\'s graphs.');
        }
        const peer = statement('SELECT * FROM room_sync_peers WHERE room_id = ? AND origin = ?').get(roomId, origin)
          ?? { got_choices: 0, got_reviews: 0, acked_choices: 0, acked_reviews: 0, heard: 0, pending: 0 };
        const got = { choices: peer.got_choices, reviews: peer.got_reviews };
        const linkAt = statement('SELECT link, hash FROM synced_links WHERE origin = ? AND room_id = ? AND kind = ? AND seq = ?');
        let replacing = peer.pending === 1;
        if (replace) {
          if (update.since.choices !== 0 || update.since.reviews !== 0) throw new InputError(needsFull);
          // The history held so far waits aside; what the new one does not repeat is discarded as it arrives.
          if (!replacing) {
            statement('INSERT INTO synced_replaced (origin, room_id, kind, seq, link) SELECT origin, room_id, kind, seq, link FROM synced_links WHERE origin = ? AND room_id = ?')
              .run(origin, roomId);
          }
          for (const table of ['synced_links', 'synced_room_choices', 'synced_review_events']) {
            statement(`DELETE FROM ${table} WHERE origin = ? AND room_id = ?`).run(origin, roomId);
          }
          replacing = true;
          got.choices = 0;
          got.reviews = 0;
        } else {
          for (const kind of kinds) {
            if (update.since[kind] > got[kind]) throw new InputError(gap);
            const held = update.since[kind] === 0 ? genesis : linkAt.get(origin, roomId, kind, update.since[kind])?.link;
            if (held !== update.heads[kind].since) throw new InputError(historyChanged);
            if (update.upTo[kind] < got[kind]) throw new InputError(wentBack);
          }
        }
        const links = linksOf(update);
        const isDiscarded = statement('SELECT 1 AS yes FROM synced_discarded WHERE origin = ? AND room_id = ? AND link = ?');
        const hashAt = statement("SELECT seq FROM synced_links WHERE origin = ? AND room_id = ? AND kind = 'reviews' AND hash = ?");
        const addLink = statement('INSERT INTO synced_links (origin, room_id, kind, seq, link, hash) VALUES (?, ?, ?, ?, ?, ?)');
        const added = { choices: 0, reviews: 0 };
        const fresh = new Set();
        for (const kind of kinds) {
          for (const [seq, link, hash = null] of links[kind]) {
            if (isDiscarded.get(origin, roomId, link)) throw new InputError(discarded);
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
        for (const entry of update.choices.filter(entry => fresh.has(`choices\0${entry.seq}`))) {
          addChoice.run(origin, roomId, entry.seq, entry.proposalId, entry.party, entry.choice);
          added.choices += 1;
        }
        const addEvent = statement(`INSERT INTO synced_review_events (origin, room_id, seq, hash, prev, session_id, party, node_id, node_sha256, decision,
          label_json, reviewer, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const event of update.reviews.filter(entry => fresh.has(`reviews\0${entry.seq}`))) {
          addEvent.run(origin, roomId, event.seq, event.hash, event.prev, event.sessionId, event.party, event.nodeId, event.nodeSha256, event.decision,
            event.decision === 'edit' ? JSON.stringify(event.label) : null, event.reviewer, event.decidedAt);
          added.reviews += 1;
        }
        if (replacing) {
          // A link of the old history at a position the new one has reached, and does not repeat, is discarded.
          const reached = kinds.map(kind => update.upTo[kind]);
          statement(`INSERT OR IGNORE INTO synced_discarded (origin, room_id, link) SELECT r.origin, r.room_id, r.link FROM synced_replaced r
            WHERE r.origin = ? AND r.room_id = ? AND ((r.kind = 'choices' AND r.seq <= ?) OR (r.kind = 'reviews' AND r.seq <= ? ) OR ?)
            AND NOT EXISTS (SELECT 1 FROM synced_links l WHERE l.origin = r.origin AND l.room_id = r.room_id AND l.kind = r.kind AND l.seq = r.seq AND l.link = r.link)`)
            .run(origin, roomId, ...reached, update.complete ? 1 : 0);
          statement(`DELETE FROM synced_replaced WHERE origin = ? AND room_id = ? AND ((kind = 'choices' AND seq <= ?) OR (kind = 'reviews' AND seq <= ?) OR ?)`)
            .run(origin, roomId, ...reached, update.complete ? 1 : 0);
        }
        // The peer's latest word on what it holds from this ledger, even when lower: it may have
        // lost data. No entry means it holds nothing from this ledger.
        const ack = update.acks.find(entry => entry.origin === own) ?? { choices: 0, reviews: 0 };
        // Which peer this ledger heard from last; a push follows that one's acknowledgement.
        const latest = statement('SELECT coalesce(max(heard), 0) AS n FROM room_sync_peers WHERE room_id = ?').get(roomId).n;
        const heard = peer.heard > 0 && peer.heard === latest ? peer.heard : latest + 1;
        statement(`INSERT INTO room_sync_peers (room_id, origin, got_choices, got_reviews, acked_choices, acked_reviews, heard, pending)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (room_id, origin) DO UPDATE SET got_choices = excluded.got_choices, got_reviews = excluded.got_reviews,
            acked_choices = excluded.acked_choices, acked_reviews = excluded.acked_reviews, heard = excluded.heard, pending = excluded.pending`)
          .run(roomId, origin, Math.max(got.choices, update.upTo.choices), Math.max(got.reviews, update.upTo.reviews), ack.choices, ack.reviews, heard,
            replacing && !update.complete ? 1 : 0);
        // Read before the commit, so a pull that reports success has stored exactly this.
        const room = getRoom(roomId);
        database.exec('COMMIT');
        pending = false;
        return { room, choices: added.choices, reviews: added.reviews };
      } finally {
        if (pending) database.exec('ROLLBACK');
      }
    },
  };
}
