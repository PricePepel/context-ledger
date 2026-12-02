// Card A6: rooms follow the graph. A room's ID is a hash of its two graph snapshots, so a
// party that publishes again gets a new room. When that room is first opened, each choice a
// person made in an earlier room of the same two sessions and parties is copied to the same
// link, if both of the link's end nodes kept their nodeSha256 (version 3 graphs; P2c keeps
// review decisions the same way). A link whose node changed starts undecided again, and the
// room says which choices were carried and which were reset.
//
// Only rows of room_choices are copied, and only the browser's decision route writes
// those. A choice pulled from another machine (card R3) is never copied: it arrives again
// when that machine carries its own and pushes. A copied choice goes through the
// room_choices trigger into room_choice_log, so it syncs like a made one.
import { createHash } from 'node:crypto';
import { selfParty } from './room-sync.mjs';

const digest = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex');

/** The ID of the proposal a link makes in a room: the snapshot that holds it, and the link. */
export const proposalIdOf = (graphId, link) => digest('proposal', graphId, link.type, link.from, link.to);

/** At most this many earlier rooms are read when a room is opened, most recently opened first. */
export const maxEarlierRooms = 32;

/** The version 10 table (src/migrate-steps.mjs): one mark per proposal and party of a room. */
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
`;

/** A version 3 graph's node hashes by node ID; empty for versions 1 and 2 and graphs stored before P2c. */
const hashesOf = graph => new Map(graph.packet.version === 3 && Array.isArray(graph.nodeHashes) ? graph.nodeHashes.map(entry => [entry.id, entry.sha256]) : []);

/**
 * The links between two graphs of a room, keyed by what stays the same across snapshots
 * (the session and party that hold the link, its type and its node IDs), each with its
 * proposal ID in this room and the hashes of its two end nodes (undefined without hashes).
 */
function linksBetween(graphs) {
  const hashes = graphs.map(hashesOf);
  const links = new Map();
  for (const [index, graph] of graphs.entries()) {
    const other = graphs[1 - index];
    for (const link of graph.packet.links ?? []) {
      if (link.graph !== other.id) continue;
      links.set(JSON.stringify([graph.packet.sessionId, graph.packet.party, link.type, link.from, link.to]),
        { id: proposalIdOf(graph.id, link), from: hashes[index].get(link.from), to: hashes[1 - index].get(link.to) });
    }
  }
  return links;
}

/** Rows of (proposalId, party, value) as a map of proposal to a map of party to its values. */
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

  return {
    /**
     * Fills a room that was just created, inside the caller's transaction. `graphs` are its
     * two graphs. For each proposal and party, the most recently opened earlier room in
     * which that party has a local choice on the same link decides: same node hashes and
     * no dispute there, and the choice is copied; otherwise the party starts undecided and
     * the mark says why (a dispute before a changed node). Without node hashes on both
     * graphs, of this room or of that earlier one, nothing is carried and nothing is marked.
     */
    carryInto(roomId, graphs) {
      if (!graphs.every(graph => hashesOf(graph).size > 0)) return;
      const wanted = linksBetween(graphs);
      if (wanted.size === 0) return;
      const [x, y] = graphs.map(graph => graph.packet);
      const earlier = statement(`SELECT r.id, r.graph_a AS a, r.graph_b AS b FROM rooms r
          JOIN graphs ga ON ga.id = r.graph_a JOIN graphs gb ON gb.id = r.graph_b
        WHERE r.id <> $room AND ((ga.session_id = $sx AND ga.party = $px AND gb.session_id = $sy AND gb.party = $py)
          OR (ga.session_id = $sy AND ga.party = $py AND gb.session_id = $sx AND gb.party = $px))
        ORDER BY r.rowid DESC LIMIT $n`).all({ $room: roomId, $sx: x.sessionId, $px: x.party, $sy: y.sessionId, $py: y.party, $n: maxEarlierRooms });
      const settled = new Set();
      const total = wanted.size * 2;
      for (const row of earlier) {
        if (settled.size === total) break;
        const local = byProposal(statement('SELECT proposal_id AS proposalId, party, choice FROM room_choices WHERE room_id = ?').all(row.id));
        if (local.size === 0) continue;
        const olderGraphs = [readGraph(row.a), readGraph(row.b)];
        const hashed = olderGraphs.every(graph => hashesOf(graph).size > 0);
        const before = linksBetween(olderGraphs);
        // What other machines last said, per origin, counted as the room view counts it (R3):
        // not at all while this machine's own party is unknown, and never for its own party.
        const self = selfParty(database, row.id, olderGraphs);
        const pulled = byProposal(self === null ? [] : statement(`SELECT s.proposal_id AS proposalId, s.party, s.choice FROM synced_room_choices s
          WHERE s.room_id = ? AND s.seq = (SELECT max(t.seq) FROM synced_room_choices t
            WHERE t.origin = s.origin AND t.room_id = s.room_id AND t.proposal_id = s.proposal_id AND t.party = s.party)`).all(row.id)
          .filter(entry => entry.party !== self));
        for (const [key, link] of wanted) {
          const old = before.get(key);
          if (!old) continue;
          for (const party of [x.party, y.party]) {
            const mark = `${key}\0${party}`;
            const choice = [...local.get(old.id)?.get(party) ?? []][0];
            if (settled.has(mark) || choice === undefined) continue;
            settled.add(mark);
            // That party's last word was on content without hashes: it cannot be compared, so
            // nothing is carried and nothing is claimed about it.
            if (!hashed) continue;
            const changed = ['from', 'to'].filter(end => old[end] !== link[end]);
            const disputed = [...pulled.get(old.id)?.get(party) ?? []].some(other => other !== choice);
            const reason = disputed ? 'disputed' : changed.length === 2 ? 'both' : changed[0] ?? null;
            if (reason === null) statement('INSERT INTO room_choices (room_id, proposal_id, party, choice) VALUES (?, ?, ?, ?)').run(roomId, link.id, party, choice);
            statement('INSERT INTO room_carries (room_id, proposal_id, party, outcome, choice, from_room, reason) VALUES (?, ?, ?, ?, ?, ?, ?)')
              .run(roomId, link.id, party, reason === null ? 'carried' : 'reset', choice, row.id, reason);
          }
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
