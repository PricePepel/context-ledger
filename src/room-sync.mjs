// Card R3 (ADR-24): sync a room's choices and review events between the two machines
// whose parties made its graphs. An update carries what one ledger decided since what the
// other last acknowledged; acknowledgements travel inside the other ledger's own updates.
// Pulled data is kept apart from local data and is never folded into the review chain.
// A pulled choice counts only for the party whose graph this ledger received, so a
// proposal is agreed here only after a person confirms it in this machine's browser.
// Errors are fixed sentences that never echo a value.
import { InputError } from './errors.mjs';
import { decisionProblem, eventHash } from './reviews.mjs';
import { serializeParcel } from './parcel.mjs';
import { findSecrets } from './secrets.mjs';

export const updateFormat = 'context-ledger-room-update';
export const maxUpdateBytes = 8 * 1024 * 1024;
const maxEntries = 100_000;
const hashPattern = /^[a-f0-9]{64}$/u;
const originPattern = /^[a-f0-9]{32}$/u;
// One line of visible text, as reviewer names are.
const oneLine = /^[^\p{C}\p{Zl}\p{Zp}]{1,200}$/u;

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
    proposal_id TEXT NOT NULL,
    party TEXT NOT NULL,
    choice TEXT NOT NULL CHECK (choice IN ('confirm', 'reject')),
    seq INTEGER NOT NULL,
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
    PRIMARY KEY (origin, room_id, seq),
    UNIQUE (origin, room_id, hash)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_sync_peers (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    origin TEXT NOT NULL,
    got_choices INTEGER NOT NULL DEFAULT 0,
    got_reviews INTEGER NOT NULL DEFAULT 0,
    acked_choices INTEGER NOT NULL DEFAULT 0,
    acked_reviews INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER NOT NULL DEFAULT 0,
    replaced_at INTEGER NOT NULL DEFAULT 0,
    heard INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, origin)
  ) STRICT;
`;

const notUpdate = 'This is not a version 1 Context Ledger room update.';
const historyChanged = 'The other ledger\'s history changed since its last update (it may have been restored from a backup), so this update was not stored. '
  + 'If you trust it, ask for a full update (room push --full) and pull it with --replace.';
const needsFull = 'Only a full update (room push --full) can replace what another machine sent.';
const wentBack = 'This update is older than what this ledger already holds from that machine, or that machine went back to a backup, so it was not stored. '
  + 'If the other machine was restored, ask for a full update (room push --full) and pull it with --replace.';
const beforeReplace = 'This update was written before the full update you replaced with, so it is an old file, and it was not stored.';
const partial = 'This full update is split into parts, so it cannot replace what that machine sent. Ask for a full update of a room with fewer choices or reviews.';
// Each update says when it was written, in milliseconds, and never twice the same from one process.
let lastSent = 0;
const sendTime = () => (lastSent = Math.max(Date.now(), lastSent + 1));
/** At most this many entries of each kind in one update, so it stays under the 8 MiB limit; the rest follows. */
export const maxChoicesPerUpdate = 5_000;
export const maxReviewsPerUpdate = 1_500;
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value, required, optional = []) => isObject(value)
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key)) && required.every(key => Object.hasOwn(value, key));
const seqOk = value => Number.isSafeInteger(value) && value >= 0;
const cursorOk = value => exactKeys(value, ['choices', 'reviews']) && seqOk(value.choices) && seqOk(value.reviews);
const ascending = list => list.every((entry, index) => entry.seq >= 1 && (index === 0 || list[index - 1].seq < entry.seq));

function choiceOk(entry) {
  return exactKeys(entry, ['seq', 'proposalId', 'party', 'choice']) && seqOk(entry.seq) && typeof entry.proposalId === 'string'
    && hashPattern.test(entry.proposalId) && typeof entry.party === 'string' && (entry.choice === 'confirm' || entry.choice === 'reject');
}

function reviewOk(event) {
  if (!exactKeys(event, ['seq', 'prev', 'hash', 'sessionId', 'party', 'nodeId', 'nodeSha256', 'decision', 'reviewer', 'decidedAt'], ['label'])) return false;
  if (!seqOk(event.seq) || ![event.prev, event.hash, event.sessionId, event.nodeSha256].every(value => typeof value === 'string' && hashPattern.test(value))) return false;
  if (![event.party, event.nodeId, event.decidedAt].every(value => typeof value === 'string' && oneLine.test(value))) return false;
  return decisionProblem(event.decision, event.reviewer, event.label) === null && event.hash === eventHash(event);
}

/**
 * A checked update from a parsed JSON value, or an InputError. Everything that needs no
 * ledger is checked here: the shape, each review event's own hash and fields, the order of
 * sequence numbers and that the sender sent only its own party's choices.
 */
export function checkRoomUpdate(value) {
  const keys = ['format', 'version', 'origin', 'roomId', 'graphs', 'party', 'sentAt', 'complete', 'since', 'upTo', 'choices', 'reviews', 'acks'];
  if (!exactKeys(value, keys) || value.format !== updateFormat || value.version !== 1) throw new InputError(notUpdate);
  const { origin, roomId, graphs, party, sentAt, complete, since, upTo, choices, reviews, acks } = value;
  if (!seqOk(sentAt) || typeof complete !== 'boolean') throw new InputError(notUpdate);
  if (typeof origin !== 'string' || !originPattern.test(origin) || typeof roomId !== 'string' || !hashPattern.test(roomId)) throw new InputError(notUpdate);
  if (!Array.isArray(graphs) || graphs.length !== 2 || !graphs.every(id => typeof id === 'string' && hashPattern.test(id)) || !(graphs[0] < graphs[1])) {
    throw new InputError(notUpdate);
  }
  if (typeof party !== 'string' || !oneLine.test(party) || !cursorOk(since) || !cursorOk(upTo)) throw new InputError(notUpdate);
  if (since.choices > upTo.choices || since.reviews > upTo.reviews) throw new InputError(notUpdate);
  for (const [list, most] of [[choices, maxChoicesPerUpdate], [reviews, maxReviewsPerUpdate], [acks, maxEntries]]) {
    if (!Array.isArray(list) || list.length > most) throw new InputError(notUpdate);
  }
  if (!choices.every(choiceOk) || !ascending(choices) || choices.some(entry => entry.seq <= since.choices || entry.seq > upTo.choices)) {
    throw new InputError(notUpdate);
  }
  if (choices.some(entry => entry.party !== party)) throw new InputError('A room update may carry only its sender\'s own party\'s choices.');
  if (!reviews.every(reviewOk)) throw new InputError('A review event in this update does not check: its hash, decision, reviewer or label is wrong.');
  if (!ascending(reviews) || reviews.some(event => event.seq <= since.reviews || event.seq > upTo.reviews)) throw new InputError(notUpdate);
  // An event is one decision: the same hash twice is not.
  if (new Set(reviews.map(event => event.hash)).size !== reviews.length) throw new InputError(notUpdate);
  const ackOrigins = new Set();
  for (const ack of acks) {
    if (!exactKeys(ack, ['origin', 'choices', 'reviews']) || typeof ack.origin !== 'string' || !originPattern.test(ack.origin)) throw new InputError(notUpdate);
    if (!seqOk(ack.choices) || !seqOk(ack.reviews) || ackOrigins.has(ack.origin)) throw new InputError(notUpdate);
    ackOrigins.add(ack.origin);
  }
  return value;
}

/** A checked update from the bytes of an update file. */
export function parseRoomUpdate(bytes) {
  if (bytes.length > maxUpdateBytes) throw new InputError('A room update is at most 8 MiB.');
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new InputError(notUpdate);
  }
  return checkRoomUpdate(value);
}

/**
 * The fold of one party's synced review events, per origin: the latest event on each
 * current node hash. Kept beside the graph's own reviews, never mixed into them.
 */
export function syncedReviewsOf(database, roomId, graph) {
  if (graph?.packet.version !== 3 || !Array.isArray(graph.nodeHashes)) return [];
  const rows = database.prepare(`SELECT origin, seq, hash, node_id AS nodeId, node_sha256 AS nodeSha256, decision, label_json AS labelJson,
    reviewer, decided_at AS decidedAt FROM synced_review_events WHERE room_id = ? AND session_id = ? AND party = ? ORDER BY origin, seq`)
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
    const local = graphs[flags[0] ? 1 : 0];
    const remote = graphs[flags[0] ? 0 : 1];
    return { graphIds: [row.a, row.b], graphs, local, remote };
  }

  return {
    ledgerOrigin,

    /**
     * Card R3: an update for one room with this ledger's own party's choices and the review
     * events on the room's two graphs. Sequence numbers are positions among those entries
     * in this room, so writes elsewhere in the ledger never move them. It starts after what
     * the peer heard from last acknowledged (from the start with full, or with none), and
     * reads on one snapshot. Review events whose label or reviewer looks like a credential
     * are left out, keeping their places. Reads only.
     */
    buildRoomUpdate(roomId, { full = false } = {}) {
      const { graphIds, graphs, local } = sides(roomId);
      const party = local.packet.party;
      const pairs = [graphs[0].packet.sessionId, graphs[0].packet.party, graphs[1].packet.sessionId, graphs[1].packet.party];
      const ownChoices = 'FROM room_choice_log WHERE room_id = ? AND party = ?';
      const roomEvents = 'FROM review_events WHERE (session_id = ? AND party = ?) OR (session_id = ? AND party = ?)';
      database.exec('BEGIN');
      try {
        const top = {
          choices: statement(`SELECT count(*) AS n ${ownChoices}`).get(roomId, party).n,
          reviews: statement(`SELECT count(*) AS n ${roomEvents}`).get(...pairs).n,
        };
        const peer = statement('SELECT acked_choices, acked_reviews FROM room_sync_peers WHERE room_id = ? ORDER BY heard DESC LIMIT 1').get(roomId);
        const since = { choices: 0, reviews: 0 };
        if (!full && peer) {
          for (const field of ['choices', 'reviews']) {
            // A peer that acknowledges more than this ledger holds saw another history: start over.
            since[field] = peer[`acked_${field}`] <= top[field] ? peer[`acked_${field}`] : 0;
          }
        }
        // At most a bounded number of each kind; when more is left, upTo stops at the last one
        // sent and the update is not complete, so the next push, once the other machine has
        // acknowledged this one, goes on from there.
        const choices = statement(`SELECT seq, proposalId, party, choice FROM (SELECT ROW_NUMBER() OVER (ORDER BY seq) AS seq,
          proposal_id AS proposalId, party, choice ${ownChoices}) WHERE seq > ? ORDER BY seq LIMIT ${maxChoicesPerUpdate + 1}`)
          .all(roomId, party, since.choices).map(row => ({ ...row }));
        const upTo = { ...top };
        if (choices.length > maxChoicesPerUpdate) {
          choices.length = maxChoicesPerUpdate;
          upTo.choices = choices.at(-1).seq;
        }
        const rows = statement(`SELECT * FROM (SELECT ROW_NUMBER() OVER (ORDER BY seq) AS position, seq AS chainSeq, prev, hash,
          session_id AS sessionId, party, node_id AS nodeId, node_sha256 AS nodeSha256, decision, label_json AS labelJson, reviewer,
          decided_at AS decidedAt ${roomEvents}) WHERE position > ? ORDER BY position LIMIT ${maxReviewsPerUpdate + 1}`).all(...pairs, since.reviews);
        if (rows.length > maxReviewsPerUpdate) {
          rows.length = maxReviewsPerUpdate;
          upTo.reviews = rows.at(-1).position;
        }
        let withheld = 0;
        const reviews = [];
        for (const { position, chainSeq, labelJson, ...row } of rows) {
          const event = { ...row, seq: chainSeq };
          if (labelJson !== null) event.label = JSON.parse(labelJson);
          if (event.hash !== eventHash(event)) throw new InputError('This ledger\'s review chain does not check, so nothing was written. Run ledger reviews verify.');
          if (findSecrets(event.reviewer).length > 0 || (event.label !== undefined && findSecrets(event.label).length > 0)) {
            withheld += 1;
            continue;
          }
          reviews.push({ ...event, seq: position });
        }
        const acks = statement('SELECT origin, got_choices AS choices, got_reviews AS reviews FROM room_sync_peers WHERE room_id = ? ORDER BY origin')
          .all(roomId).map(row => ({ ...row }));
        const complete = upTo.choices === top.choices && upTo.reviews === top.reviews;
        const update = { format: updateFormat, version: 1, origin: ledgerOrigin(), roomId, graphs: graphIds, party, sentAt: sendTime(), complete,
          since, upTo, choices, reviews, acks };
        checkRoomUpdate(update);
        // The bounds above keep it far below what pull accepts; this is the last guard.
        if (Buffer.byteLength(serializeParcel(update)) > maxUpdateBytes) throw new InputError('This room update would be over 8 MiB, so nothing was written.');
        return { update, withheld, more: !complete };
      } finally {
        database.exec('COMMIT');
      }
    },

    /**
     * Card R3: stores a checked update in one transaction, or nothing. Returns what it added
     * and the room as it now is. Per origin and room, an update is refused when:
     * - a sequence number or an event hash comes back with other content (that ledger's
     *   history changed: a restored backup, or a forged update);
     * - it ends before what this ledger already holds from that origin (an old file, or a
     *   ledger that went back);
     * - it starts before what the person last replaced (an old file from before it).
     * With replace, a full update stands for everything that origin said about this room.
     */
    receiveRoomUpdate(update, { replace = false } = {}) {
      checkRoomUpdate(update);
      database.exec('BEGIN IMMEDIATE');
      let pending = true;
      try {
        const own = ledgerOrigin();
        if (update.origin === own) throw new InputError('This update was written by this ledger.');
        const { graphIds, graphs, remote } = sides(update.roomId);
        if (graphIds[0] !== update.graphs[0] || graphIds[1] !== update.graphs[1]) throw new InputError(notUpdate);
        if (update.party !== remote.packet.party) {
          throw new InputError('This update comes from the party whose graph was made on this machine, so it was not stored.');
        }
        const proposals = new Set(getRoom(update.roomId).proposals.map(proposal => proposal.id));
        if (!update.choices.every(entry => proposals.has(entry.proposalId))) throw new InputError('This update names a proposal that is not in the room.');
        const pairs = new Set(graphs.map(graph => `${graph.packet.sessionId}\0${graph.packet.party}`));
        if (!update.reviews.every(event => pairs.has(`${event.sessionId}\0${event.party}`))) {
          throw new InputError('This update carries a review event for a graph that is not in the room.');
        }
        const fields = ['choices', 'reviews'];
        const peer = statement('SELECT * FROM room_sync_peers WHERE room_id = ? AND origin = ?').get(update.roomId, update.origin)
          ?? { got_choices: 0, got_reviews: 0, acked_choices: 0, acked_reviews: 0, sent_at: 0, replaced_at: 0 };
        // Written before the full update the person replaced with: an old file.
        if (update.sentAt < peer.replaced_at) throw new InputError(beforeReplace);
        if (replace) {
          if (update.since.choices !== 0 || update.since.reviews !== 0) throw new InputError(needsFull);
          if (!update.complete) throw new InputError(partial);
          statement('DELETE FROM synced_room_choices WHERE origin = ? AND room_id = ?').run(update.origin, update.roomId);
          statement('DELETE FROM synced_review_events WHERE origin = ? AND room_id = ?').run(update.origin, update.roomId);
        } else if (fields.some(field => update.upTo[field] < peer[`got_${field}`])) {
          throw new InputError(wentBack);
        }
        const storedChoice = statement('SELECT proposal_id AS proposalId, party, choice FROM synced_room_choices WHERE origin = ? AND room_id = ? AND seq = ?');
        const addChoice = statement('INSERT INTO synced_room_choices (origin, room_id, proposal_id, party, choice, seq) VALUES (?, ?, ?, ?, ?, ?)');
        let choices = 0;
        for (const entry of update.choices) {
          const have = storedChoice.get(update.origin, update.roomId, entry.seq);
          if (have) {
            if (have.proposalId !== entry.proposalId || have.party !== entry.party || have.choice !== entry.choice) throw new InputError(historyChanged);
            continue;
          }
          addChoice.run(update.origin, update.roomId, entry.proposalId, entry.party, entry.choice, entry.seq);
          choices += 1;
        }
        const storedAt = statement('SELECT hash FROM synced_review_events WHERE origin = ? AND room_id = ? AND seq = ?');
        const storedHash = statement('SELECT seq FROM synced_review_events WHERE origin = ? AND room_id = ? AND hash = ?');
        const addEvent = statement(`INSERT INTO synced_review_events (origin, room_id, seq, hash, prev, session_id, party, node_id, node_sha256, decision,
          label_json, reviewer, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        let reviews = 0;
        for (const event of update.reviews) {
          const have = storedAt.get(update.origin, update.roomId, event.seq);
          const seen = storedHash.get(update.origin, update.roomId, event.hash);
          // One decision has one place in its ledger's history.
          if ((have && have.hash !== event.hash) || (seen && seen.seq !== event.seq)) throw new InputError(historyChanged);
          if (have) continue;
          addEvent.run(update.origin, update.roomId, event.seq, event.hash, event.prev, event.sessionId, event.party, event.nodeId, event.nodeSha256,
            event.decision, event.decision === 'edit' ? JSON.stringify(event.label) : null, event.reviewer, event.decidedAt);
          reviews += 1;
        }
        // What this ledger now holds without a gap; after a replace, exactly what the full update covers.
        const got = field => (replace ? update.upTo[field]
          : update.since[field] <= peer[`got_${field}`] ? Math.max(peer[`got_${field}`], update.upTo[field]) : peer[`got_${field}`]);
        // The peer's word on what it holds from this ledger counts only when it is newer than the
        // last one heard, so a file pulled again cannot bring an old acknowledgement back. Then
        // even a lower one counts (the peer may have lost data), and no entry means nothing held.
        const newer = update.sentAt > peer.sent_at;
        const ack = newer ? update.acks.find(entry => entry.origin === own) ?? { choices: 0, reviews: 0 } : { choices: peer.acked_choices, reviews: peer.acked_reviews };
        // Which peer this ledger heard from last; a push starts after that one's acknowledgement.
        const heard = newer || peer.heard === undefined
          ? statement('SELECT coalesce(max(heard), 0) + 1 AS n FROM room_sync_peers WHERE room_id = ?').get(update.roomId).n : peer.heard;
        statement(`INSERT INTO room_sync_peers (room_id, origin, got_choices, got_reviews, acked_choices, acked_reviews, sent_at, replaced_at, heard)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (room_id, origin) DO UPDATE SET got_choices = excluded.got_choices, got_reviews = excluded.got_reviews,
            acked_choices = excluded.acked_choices, acked_reviews = excluded.acked_reviews, sent_at = excluded.sent_at,
            replaced_at = excluded.replaced_at, heard = excluded.heard`)
          .run(update.roomId, update.origin, got('choices'), got('reviews'), ack.choices, ack.reviews, Math.max(peer.sent_at, update.sentAt),
            replace ? update.sentAt : peer.replaced_at, heard);
        // Read before the commit, so a pull that reports success has stored exactly this.
        const room = getRoom(update.roomId);
        database.exec('COMMIT');
        pending = false;
        return { room, choices, reviews };
      } finally {
        if (pending) database.exec('ROLLBACK');
      }
    },
  };
}
