// Card A4: two snapshots of one party's graph, for the tests of a briefing of what changed.
// Synthetic data only. The newer snapshot adds, changes, supersedes, answers and removes;
// `stack`, `no-cloud` and `length` stay as they were.
export const say = text => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });

export const leoTranscript = [
  say('First plan: port 4400. Record the demo. Who owns the GPU box? What is the budget?'),
  say('Use SQLite. Nothing leaves the laptop. Keep the demo under five minutes.'),
  say('Change of plan: port 4317. The demo is recorded. Pair on the adapter. The budget is 40 dollars.'),
].join('\n');

export const olderNodes = [
  { id: 'old-port', kind: 'decision', label: 'Use port 4400', evidenceLines: [1] },
  { id: 'stack', kind: 'decision', label: 'Use SQLite', evidenceLines: [2] },
  { id: 'record', kind: 'action', status: 'pending', label: 'Record the demo', evidenceLines: [1] },
  { id: 'gpu-owner', kind: 'question', to: 'ali', status: 'open', label: 'Who owns the GPU box?', evidenceLines: [1] },
  { id: 'budget-q', kind: 'question', to: 'ali', status: 'open', label: 'What is the budget?', evidenceLines: [1] },
  { id: 'demo', kind: 'goal', label: 'Demo live', evidenceLines: [1] },
  { id: 'no-cloud', kind: 'constraint', label: 'Nothing leaves the laptop', evidenceLines: [2] },
  { id: 'length', kind: 'constraint', label: 'Keep the demo under five minutes', evidenceLines: [2] },
];
export const olderEdges = [
  { from: 'record', to: 'demo', type: 'advances' },
  { from: 'length', to: 'record', type: 'constrains' },
  { from: 'no-cloud', to: 'record', type: 'constrains' },
];

export const newerNodes = [
  { id: 'old-port', kind: 'decision', label: 'Use port 4400', evidenceLines: [1] },
  { id: 'port', kind: 'decision', label: 'Use port 4317', evidenceLines: [3] },
  { id: 'stack', kind: 'decision', label: 'Use SQLite', evidenceLines: [2] },
  { id: 'budget', kind: 'decision', label: 'The budget is 40 dollars', evidenceLines: [3] },
  { id: 'record', kind: 'action', status: 'completed', label: 'Record the demo', evidenceLines: [1, 3] },
  { id: 'pairing', kind: 'offer', label: 'Pair on the adapter', evidenceLines: [3] },
  { id: 'budget-q', kind: 'question', to: 'ali', status: 'open', label: 'What is the budget?', evidenceLines: [1] },
  { id: 'demo', kind: 'goal', label: 'Demo live tonight', evidenceLines: [1] },
  { id: 'no-cloud', kind: 'constraint', label: 'Nothing leaves the laptop', evidenceLines: [2] },
  { id: 'length', kind: 'constraint', label: 'Keep the demo under five minutes', evidenceLines: [2] },
];
export const newerEdges = [
  { from: 'port', to: 'old-port', type: 'supersedes' },
  { from: 'budget', to: 'budget-q', type: 'answers' },
  { from: 'record', to: 'demo', type: 'advances' },
  { from: 'no-cloud', to: 'record', type: 'constrains' },
];

/** Publishes ali's graph and the two snapshots of leo's through publish(packet), in order. */
export async function publishSnapshots({ importTranscript, publish }) {
  const aliSession = await importTranscript({ provider: 'claude', source: 'ali.jsonl', transcript: say('Ali: GPU time. Which port does the ledger use?') });
  const ali = await publish({ version: 2, sessionId: aliSession.id, party: 'ali', edges: [], nodes: [
    { id: 'gpu-time', kind: 'offer', label: 'GPU time', evidenceLines: [1] },
    { id: 'which-port', kind: 'question', to: 'leo', status: 'open', label: 'Which port does the ledger use?', evidenceLines: [1] },
  ] });
  const session = await importTranscript({ provider: 'claude', source: 'leo.jsonl', transcript: leoTranscript });
  const older = await publish({ version: 2, sessionId: session.id, party: 'leo', nodes: olderNodes, edges: olderEdges,
    links: [{ from: 'old-port', graph: ali.id, to: 'which-port', type: 'answers' }] });
  const newer = await publish({ version: 2, sessionId: session.id, party: 'leo', nodes: newerNodes, edges: newerEdges,
    links: [{ from: 'port', graph: ali.id, to: 'which-port', type: 'answers' }, { from: 'pairing', graph: ali.id, to: 'gpu-time', type: 'matches' }] });
  return { ali, session, older, newer };
}

/** The IDs of the nodes a briefing has a node line for, in order. */
export const nodeIds = text => [...text.matchAll(/^- ([a-z0-9-]+)(?: \[[^\]]*\])?: /gmu)].map(match => match[1]);
export const linesWith = (text, start) => text.split('\n').filter(line => line.startsWith(start));
