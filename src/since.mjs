// Card A4: a briefing of what changed since an older snapshot of the same party. The
// G11 diff (src/diff.mjs) says what differs; this module picks the nodes to show, cuts
// the graph to them and writes the state lines that name what is gone.
import { diffCounts, diffGraphs } from './diff.mjs';
import { InputError } from './errors.mjs';
import { compareBy, isPartyGraph } from './graph.mjs';
import { graphWith } from './scope.mjs';
import { inlineText } from './text.mjs';

/**
 * The older graph, when it may be read as `since` for `newer`; otherwise a fixed message
 * that echoes nothing. project(id) is a graph's project slug or null, and order(id) grows
 * with each publish.
 */
export function checkSince(newer, older, { project, order }) {
  if (!older) throw new InputError('since names no graph on this ledger.');
  if (!isPartyGraph(newer.packet) || !isPartyGraph(older.packet) || newer.packet.party !== older.packet.party) {
    throw new InputError('since and the graph must be version 2 or 3 graphs of the same party.');
  }
  // Party names are self-asserted, so another session counts only inside the project
  // (the rule rooms use for a newer graph, G11 and P2a). A missing project matches nothing.
  if (newer.packet.sessionId !== older.packet.sessionId) {
    const shared = project(newer.id);
    if (shared === null || project(older.id) !== shared) {
      throw new InputError('since must be a graph of the same session, or of a session in the same project.');
    }
  }
  if (order(older.id) > order(newer.id)) {
    throw new InputError('since was published after the graph; give the older graph as since.');
  }
  return older;
}

const citationFields = new Set(['evidenceLines', 'evidence']);
const count = (number, one, many = one + 's') => (number ? [`${number} ${number === 1 ? one : many}`] : []);

/**
 * What a since briefing shows. `shown` holds the IDs of the newer graph's nodes that were
 * added or changed, or whose derived state changed; wrap(render) turns a briefing renderer
 * (graph, scope line) into one that renders the cut graph with the since lines last.
 */
export function sinceView(older, newer, lookupGraph) {
  const diff = diffGraphs(older, newer);
  const sameSession = older.packet.sessionId === newer.packet.sessionId;
  // Lines and message keys name turns of their own session. Across sessions (a transcript
  // imported again is a new session) the diff reports every citation as changed, so there
  // a node that differs only in its citations is not a change.
  const changed = diff.nodes.changed.filter(node => sameSession || Object.keys(node.changes).some(field => !citationFields.has(field)));
  const counts = diffCounts({ ...diff, nodes: { ...diff.nodes, changed } });
  const present = new Set(newer.packet.nodes.map(node => node.id));
  const shown = [...new Set([...diff.nodes.added, ...changed, ...diff.supersededDecisions, ...diff.answeredQuestions,
    ...diff.openedQuestions, ...diff.readyActionsGained, ...diff.readyActionsLost].map(node => node.id))].filter(id => present.has(id));

  // A removed node takes its edges and links with it; only the ones that went while
  // their nodes stayed are named.
  const linkName = link => `${lookupGraph?.(link.graph)?.packet.party ?? 'unknown'}@${link.graph.slice(0, 12)}`;
  const edgesRemoved = diff.edges.removed.filter(edge => present.has(edge.from) && present.has(edge.to));
  const linksRemoved = diff.links.removed.filter(link => present.has(link.from));
  const removed = [
    ...diff.nodes.removed.map(node => `removed: ${node.kind} ${node.id}: ${inlineText(node.label)}`),
    ...edgesRemoved.map(edge => `removed edge: ${edge.from} ${edge.type} ${edge.to}`),
    ...linksRemoved.map(link => `removed link: ${link.from} ${link.type} ${linkName(link)}:${link.to}`),
  ];
  const summary = [
    ...count(counts.added, 'node added', 'nodes added'), ...count(counts.changed, 'node changed', 'nodes changed'),
    ...count(counts.removed, 'node removed', 'nodes removed'), ...count(counts.superseded, 'decision superseded', 'decisions superseded'),
    ...count(counts.answered, 'question answered', 'questions answered'), ...count(counts.opened, 'question opened', 'questions opened'),
    ...count(counts.readyGained, 'action now ready', 'actions now ready'),
    ...count(counts.readyLost, 'action no longer ready', 'actions no longer ready'),
    // A4 review round 1: the edges and links a removed node took with it are counted with
    // the node, so each count matches the lines it summarises.
    ...count(diff.edges.added.length, 'edge added', 'edges added'), ...count(edgesRemoved.length, 'edge removed', 'edges removed'),
    ...count(diff.links.added.length, 'link added', 'links added'), ...count(linksRemoved.length, 'link removed', 'links removed'),
  ].join(', ');
  const total = newer.packet.nodes.length;
  const sessions = sameSession ? '' : '; citations not compared, the graphs cite different sessions';
  // The reader gave the ID, so twelve characters name it, as a link names its graph.
  const from = older.id.slice(0, 12);
  const changedIds = new Set(shown);

  /** The scoped graph with only the added edges and links that touch a shown node. */
  const cut = (scoped, all) => {
    const ids = new Set(scoped.packet.nodes.map(node => node.id));
    const packet = { ...scoped.packet, edges: diff.edges.added.filter(edge => all || ids.has(edge.from) || ids.has(edge.to)) };
    if (newer.packet.links) packet.links = diff.links.added.filter(link => all || ids.has(link.from));
    return { ...scoped, packet };
  };

  function wrap(render, all = false) {
    return (scoped, scope) => {
      if (!counts.any) {
        // The reader's copy is current: nothing is named again, and a question has nothing to pick from.
        return render({ ...cut(scoped, false), leftOutNodes: [] }, `since: nothing changed since graph ${from}${sessions}`);
      }
      // G9c names a current decision or constraint that is not shown, with its label. Here
      // the reader has the label of each one that did not change, from the graph it gave as
      // since, so those are named by ID only; a change the question did not pick keeps its line.
      const leftOut = scoped.leftOutNodes ?? [];
      const unchanged = ['constraint', 'decision'].flatMap(kind => {
        const ids = leftOut.filter(node => node.kind === kind && !changedIds.has(node.id)).sort(compareBy('id')).map(node => node.id);
        return ids.length ? [`unchanged: ${kind} ${ids.join(', ')}`] : [];
      });
      const last = `since: changes from graph ${from}: ${summary}; ${scoped.packet.nodes.length} of ${total} nodes shown${sessions}`
        + '; call context_for without since for the whole graph';
      return render({ ...cut(scoped, all), leftOutNodes: leftOut.filter(node => changedIds.has(node.id)) },
        [...(scope ? [scope] : []), ...unchanged, ...removed, last].join('\n'));
    };
  }

  return {
    graphId: older.id,
    shown,
    wrap,
    /** The briefing of every change, with no question. */
    whole: render => wrap(render, true)(graphWith(newer, shown)),
  };
}
