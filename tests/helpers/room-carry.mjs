// Card A6: fixtures for the room carry tests. Synthetic transcripts and parties only.
import assert from 'node:assert/strict';
import { claude, ledger, send, uuid } from './room-sync.mjs';

export const cite = (line, s) => [{ message: `u:${uuid(line, s)}` }];
export const anaNodes = [
  { id: 'port', kind: 'decision', label: 'Port 4317', evidence: cite(1, 'a') },
  { id: 'ship', kind: 'action', status: 'pending', label: 'Ship Friday', evidence: cite(2, 'a') },
];
export const benNodes = [
  { id: 'client', kind: 'action', status: 'pending', label: 'Client calls 4317', evidence: cite(1, 'b') },
  { id: 'uses', kind: 'decision', label: 'Client uses 4317', evidence: cite(2, 'b') },
];
export const benLinks = graphId => [{ from: 'client', graph: graphId, to: 'ship', type: 'matches' }, { from: 'uses', graph: graphId, to: 'port', type: 'conflicts' }];
export const relabel = (nodes, id, label) => nodes.map(node => (node.id === id ? { ...node, label } : node));
export const extra = n => ({ id: `note-${n}`, kind: 'decision', label: `Note ${n}`, evidence: cite(2, 'a') });
export const of = (room, type) => room.proposals.find(proposal => proposal.type === type);

/** One ledger that made both graphs (as before R1): a room with a match and a conflict. */
export function solo(t, version = 3) {
  const one = ledger(t, 'solo');
  const { store } = one;
  const sa = store.importTranscript({ provider: 'claude', source: 'ana.jsonl', transcript: claude([['user', 'Ana: port 4317.'], ['assistant', 'Ship Friday.']], 'a') });
  const sb = store.importTranscript({ provider: 'claude', source: 'ben.jsonl', transcript: claude([['user', 'Ben: client calls 4317.'], ['assistant', 'Uses 4317.']], 'b') });
  const lines = nodes => (version === 3 ? nodes : nodes.map(({ evidence, ...node }, index) => ({ ...node, evidenceLines: [Math.min(index + 1, 2)] })));
  const ana = nodes => store.publishGraph({ version, sessionId: sa.id, party: 'ana', edges: [], nodes: lines(nodes) });
  const ben = (nodes, graphId) => store.publishGraph({ version, sessionId: sb.id, party: 'ben', edges: [], nodes: lines(nodes), links: benLinks(graphId) });
  const ga = ana(anaNodes);
  const gb = ben(benNodes, ga.id);
  const room = store.openRoom({ graphIds: [ga.id, gb.id] });
  const decide = (roomId, type, party, choice) => store.decide(roomId, { proposalId: of(store.getRoom(roomId), type).id, party, choice });
  return { ...one, ana, ben, ga, gb, room, decide };
}

/** Both parties choose on both proposals: the match is agreed, the conflict rejected. */
export function chooseAll({ decide, room }) {
  decide(room.id, 'matches', 'ana', 'confirm');
  decide(room.id, 'matches', 'ben', 'confirm');
  decide(room.id, 'conflicts', 'ana', 'confirm');
  decide(room.id, 'conflicts', 'ben', 'reject');
}

/** Both machines republish (Ana's port label changes when `label` is given), exchange parcels and open the new room. */
export function republish({ a, b, ga, gb }, label) {
  const packet = a.store.getGraph(ga.id).packet;
  const ga2 = a.store.publishGraph({ ...packet, nodes: label ? relabel(packet.nodes, 'port', label) : [...packet.nodes, extra(1)] });
  send(a, b, ga2.id);
  const gb2 = b.store.publishGraph({ ...b.store.getGraph(gb.id).packet, links: benLinks(ga2.id) });
  send(b, a, gb2.id);
  const onA = a.store.openRoom({ graphIds: [ga2.id, gb2.id] });
  const onB = b.store.openRoom({ graphIds: [ga2.id, gb2.id] });
  assert.equal(onA.id, onB.id);
  return { ga2, gb2, onA, onB, nextId: onA.id };
}

export const pulledRow = (roomId, proposalId, party) => `INSERT INTO synced_room_choices (origin, room_id, seq, proposal_id, party, choice)
  VALUES ('ffffffffffffffffffffffffffffffff', '${roomId}', 1, '${proposalId}', '${party}', 'reject')`;
