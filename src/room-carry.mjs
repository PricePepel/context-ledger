// Card A6: rooms follow the graph. A room's ID is a hash of its two graph snapshots, so a
// party that publishes again gets a new room. When that room is first opened, each party's
// last choice on the same link, in any earlier room of the same two sessions and parties, is
// copied if both of the link's end nodes kept their nodeSha256 (version 3 graphs; P2c keeps
// review decisions the same way). A link whose node changed starts undecided again, and the
// room says which choices were carried and which were reset.
//
// Only rows of room_choices are copied, and only the browser's decision route and this
// carry write those. A choice pulled from another machine (card R3) is never copied: it arrives again
// when that machine carries its own and pushes. A copied choice goes through the
// room_choices trigger into room_choice_log, so it syncs like a made one.
//
// "Last" is when the party last chose, also when the choice was the same as before
// (room_choice_made; review round 4: room_choice_log records changes only). Each room records a key for every link it holds
// (room_links), the same in every room of the two sessions and parties, so the last choice
// on a link is found by index however many rooms there are (review round 3: a window of
// recent rooms let opened rooms push a person's later word out of reach).
import { createHash } from 'node:crypto';
import { selfParty } from './room-sync.mjs';

const digest = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex');

/** The ID of the proposal a link makes in a room: the snapshot that holds it, and the link. */
export const proposalIdOf = (graphId, link) => digest('proposal', graphId, link.type, link.from, link.to);

/** The version 11 tables (src/migrate-steps.mjs): marks, and the link key of each proposal. */
export const roomCarrySchema = `
  CREATE TABLE IF NOT EXISTS room_carries (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    proposal_id TEXT NOT NULL,
    party TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('carried', 'reset')),
    choice TEXT NOT NULL CHECK (choice IN ('confirm', 'reject')),
    from_room TEXT NOT NULL REFERENCES rooms(id),
    reason TEXT CHECK (reason IN ('from', 'to', 'both', 'disputed')),
    PRIMARY KEY (room_id, proposal_id, party),
    CHECK ((outcome = 'carried') = (reason IS NULL))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_links (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    proposal_id TEXT NOT NULL,
    link_key TEXT NOT NULL CHECK (length(link_key) = 64),
    PRIMARY KEY (room_id, proposal_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS room_links_key ON room_links (link_key, room_id);
  -- When each choice of a room was last made, also when it was made again unchanged, which
  -- room_choice_log leaves out (review round 4). Choices before this step take their last
  -- place in the log; choices before schema 9 the order the log was seeded in (ADR-24a).
  CREATE TABLE IF NOT EXISTS room_choice_made (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    proposal_id TEXT NOT NULL,
    party TEXT NOT NULL,
    made INTEGER NOT NULL UNIQUE,
    PRIMARY KEY (room_id, proposal_id, party)
  ) STRICT;
  INSERT OR IGNORE INTO room_choice_made (room_id, proposal_id, party, made)
    SELECT room_id, proposal_id, party, max(seq) FROM room_choice_log GROUP BY room_id, proposal_id, party;
  -- Update, then insert if nothing was updated: OR REPLACE would not do, because the
  -- decision's upsert overrides a trigger's conflict clause.
  CREATE TRIGGER IF NOT EXISTS room_choices_made_insert AFTER INSERT ON room_choices BEGIN
    UPDATE room_choice_made SET made = (SELECT max(made) + 1 FROM room_choice_made)
      WHERE room_id = NEW.room_id AND proposal_id = NEW.proposal_id AND party = NEW.party;
    INSERT INTO room_choice_made (room_id, proposal_id, party, made)
      SELECT NEW.room_id, NEW.proposal_id, NEW.party, (SELECT coalesce(max(made), 0) + 1 FROM room_choice_made)
      WHERE changes() = 0;
  END;
  CREATE TRIGGER IF NOT EXISTS room_choices_made_update AFTER UPDATE OF choice ON room_choices BEGIN
    UPDATE room_choice_made SET made = (SELECT max(made) + 1 FROM room_choice_made)
      WHERE room_id = NEW.room_id AND proposal_id = NEW.proposal_id AND party = NEW.party;
    INSERT INTO room_choice_made (room_id, proposal_id, party, made)
      SELECT NEW.room_id, NEW.proposal_id, NEW.party, (SELECT coalesce(max(made), 0) + 1 FROM room_choice_made)
      WHERE changes() = 0;
  END;
`;

/** A version 3 graph's node hashes by node ID; empty for versions 1 and 2 and graphs stored before P2c. */
const hashesOf = graph => new Map(graph.packet.version === 3 && Array.isArray(graph.nodeHashes) ? graph.nodeHashes.map(entry => [entry.id, entry.sha256]) : []);

/**
 * The links between two graphs of a room, keyed by what stays the same across snapshots:
 * the session and party that hold the link and of the other graph, its type and its node
 * IDs. Each has its proposal ID in this room and the hashes of its two end nodes
 * (undefined without hashes).
 */
export function linksBetween(graphs) {
  const hashes = graphs.map(hashesOf);
  const links = new Map();
  for (const [index, graph] of graphs.entries()) {
    const other = graphs[1 - index];
    for (const link of graph.packet.links ?? []) {
      if (link.graph !== other.id) continue;
      const key = digest('link', JSON.stringify([graph.packet.sessionId, graph.packet.party, other.packet.sessionId, other.packet.party,
        link.type, link.from, link.to]));
      links.set(key, { id: proposalIdOf(graph.id, link), from: hashes[index].get(link.from), to: hashes[1 - index].get(link.to) });
    }
  }
  return links;
}

/** Records the link key of every proposal of a room (when it is made, and in schema step 11). */
export function indexRoomLinks(database, roomId, links) {
  const insert = database.prepare('INSERT OR IGNORE INTO room_links (room_id, proposal_id, link_key) VALUES (?, ?, ?)');
  for (const [key, link] of links) insert.run(roomId, link.id, key);
}

/** Rows of (proposalId, party, choice) as a map of proposal to a map of party to its choices. */
function byProposal(rows) {
  const map = new Map();
  for (const { proposalId, party, choice } of rows) {
    if (!map.has(proposalId)) map.set(proposalId, new Map());
    const parties = map.get(proposalId);
    if (!parties.has(party)) parties.set(party, new Set());
    parties.get(party).add(choice);
  }
  return map;
}

export function mountRoomCarry(database, readGraph) {
  // Prepared on first use: the tables come from migrations that run after mounting.
  const prepared = new Map();
  const statement = sql => {
    if (!prepared.has(sql)) prepared.set(sql, database.prepare(sql));
    return prepared.get(sql);
  };

  /** One earlier room as the carry needs it, read once per open. */
  function earlierRoom(roomId) {
    const row = statement('SELECT graph_a AS a, graph_b AS b FROM rooms WHERE id = ?').get(roomId);
    const graphs = [readGraph(row.a), readGraph(row.b)];
    // What other machines last said, per origin, counted as the room view counts it (R3):
    // not at all while this machine's own party is unknown, and never for its own party.
    const self = selfParty(database, roomId, graphs);
    const pulled = byProposal(self === null ? [] : statement(`SELECT s.proposal_id AS proposalId, s.party, s.choice FROM synced_room_choices s
      WHERE s.room_id = ? AND s.seq = (SELECT max(t.seq) FROM synced_room_choices t
        WHERE t.origin = s.origin AND t.room_id = s.room_id AND t.proposal_id = s.proposal_id AND t.party = s.party)`).all(roomId)
      .filter(entry => entry.party !== self));
    return { hashed: graphs.every(graph => hashesOf(graph).size > 0), links: linksBetween(graphs), pulled };
  }

  return {
    /**
     * Fills a room that was just created, inside the caller's transaction. `graphs` are its
     * two graphs, read under the lock. It records the room's link keys; then, for each
     * proposal and party, the choice made last on the same link in any earlier room
     * decides: same node hashes and no dispute there, and the choice is copied; otherwise
     * the party starts undecided and the mark says why (a dispute before a changed node).
     * Without node hashes on both graphs, of this room or of that earlier one, nothing is
     * carried and nothing is marked.
     */
    carryInto(roomId, graphs) {
      const links = linksBetween(graphs);
      indexRoomLinks(database, roomId, links);
      if (!graphs.every(graph => hashesOf(graph).size > 0)) return;
      const lastMade = statement(`SELECT m.room_id AS roomId, c.choice FROM room_links k
        JOIN room_choice_made m ON m.room_id = k.room_id AND m.proposal_id = k.proposal_id
        JOIN room_choices c ON c.room_id = m.room_id AND c.proposal_id = m.proposal_id AND c.party = m.party
        WHERE k.link_key = ? AND k.room_id <> ? AND m.party = ? ORDER BY m.made DESC LIMIT 1`);
      const rooms = new Map();
      const room = id => {
        if (!rooms.has(id)) rooms.set(id, earlierRoom(id));
        return rooms.get(id);
      };
      // The party's word may be a copy no one chose again in its room: a dispute in the room
      // it was copied from, and so on back to where a person chose it, counts too (review
      // round 6: a contradiction pulled there after the copy was otherwise skipped).
      const carriedFrom = statement(`SELECT from_room AS fromRoom FROM room_carries
        WHERE room_id = ? AND proposal_id = ? AND party = ? AND outcome = 'carried'`);
      const disputedSince = (key, party, last) => {
        const seen = new Set();
        for (let at = last.roomId; at !== undefined && !seen.has(at); ) {
          seen.add(at);
          const proposalId = room(at).links.get(key)?.id;
          if (proposalId === undefined) return false;
          if ([...room(at).pulled.get(proposalId)?.get(party) ?? []].some(other => other !== last.choice)) return true;
          at = carriedFrom.get(at, proposalId, party)?.fromRoom;
        }
        return false;
      };
      const parties = [...new Set(graphs.map(graph => graph.packet.party))];
      for (const [key, link] of links) {
        for (const party of parties) {
          const last = lastMade.get(key, roomId, party);
          if (!last) continue;
          const earlier = room(last.roomId);
          // That party's last word was on content without hashes: it cannot be compared, so
          // nothing is carried and nothing is claimed about it.
          if (!earlier.hashed) continue;
          const old = earlier.links.get(key);
          const changed = ['from', 'to'].filter(end => old[end] !== link[end]);
          const disputed = disputedSince(key, party, last);
          const reason = disputed ? 'disputed' : changed.length === 2 ? 'both' : changed[0] ?? null;
          if (reason === null) statement('INSERT INTO room_choices (room_id, proposal_id, party, choice) VALUES (?, ?, ?, ?)').run(roomId, link.id, party, last.choice);
          statement('INSERT INTO room_carries (room_id, proposal_id, party, outcome, choice, from_room, reason) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(roomId, link.id, party, reason === null ? 'carried' : 'reset', last.choice, last.roomId, reason);
        }
      }
    },

    /** A room's marks: proposal ID to a map of party to { outcome, choice, fromRoomId, reason? }. */
    marksOf(roomId) {
      const marks = new Map();
      for (const { proposalId, party, outcome, choice, fromRoomId, reason } of statement(`SELECT proposal_id AS proposalId, party, outcome, choice,
        from_room AS fromRoomId, reason FROM room_carries WHERE room_id = ? ORDER BY proposal_id, party`).all(roomId)) {
        if (!marks.has(proposalId)) marks.set(proposalId, new Map());
        marks.get(proposalId).set(party, { outcome, choice, fromRoomId, ...(reason === null ? {} : { reason }) });
      }
      return marks;
    },

    /** A person chose again in this room, so that party's mark on the proposal goes. */
    clear(roomId, proposalId, party) {
      statement('DELETE FROM room_carries WHERE room_id = ? AND proposal_id = ? AND party = ?').run(roomId, proposalId, party);
    },
  };
}
