// Card G9: a briefing scoped to a question, cut to a token budget. The question picks
// the nodes that match it and the nodes one edge away; the budget drops nodes,
// neighbours first, until the briefing's estimate fits.
import { InputError } from './errors.mjs';

export const maxQuestionCharacters = 500;
export const minBudget = 50;
export const maxBudget = 100_000;

// Common words that would match almost any node.
const stopWords = new Set(['the', 'and', 'for', 'are', 'was', 'not', 'but', 'its', 'has', 'had', 'can', 'all', 'any',
  'out', 'one', 'how', 'why', 'who', 'what', 'which', 'when', 'where', 'whose', 'with', 'from', 'that', 'this', 'these',
  'those', 'there', 'their', 'they', 'them', 'then', 'than', 'have', 'does', 'did', 'will', 'would', 'should', 'could',
  'into', 'about', 'over', 'under', 'some', 'more', 'most', 'also', 'just', 'only', 'very', 'you', 'your', 'our', 'ours',
  'now', 'yet', 'still', 'tell', 'show', 'give', 'list', 'need', 'needs', 'know', 'want', 'wants', 'let', 'get', 'got']);

/** The length that the 500-character limit counts: code points, as JSON Schema does. */
export const questionLength = question => Array.from(question).length;

// Words in any script, a letter keeping its combining marks.
const wordsOf = text => text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
const isAscii = word => !/\P{ASCII}/u.test(word);
// Letters with their combining marks, so a Devanagari vowel sign stays with its letter.
const lettersOf = word => word.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];

/**
 * The question's words, each once and each with one rule (review of 103051b): an ASCII
 * word of three or more characters that is not a common word, or a word in another
 * script. "café" is one word in another script, not "caf" plus "é".
 */
export function questionTerms(question) {
  const words = [...new Set(wordsOf(question))];
  return {
    ascii: words.filter(word => isAscii(word) && word.length >= 3 && !stopWords.has(word)),
    foreign: words.filter(word => !isAscii(word)),
  };
}

// A space joins the two letters: it cannot occur inside a word.
const pairsOf = letters => letters.slice(1).map((letter, index) => `${letters[index]} ${letter}`);

function nodeText(node) {
  const text = [node.label, node.id.replace(/[-_.]/gu, ' '), node.kind, node.to].filter(Boolean).join(' ');
  const words = wordsOf(text);
  // Pairs of whole letters (each with its marks), so a pair never ends inside a letter.
  return { words, pairs: new Set(words.flatMap(word => pairsOf(lettersOf(word)))) };
}

// Four letters or more compare by their first four, so "decided" finds a decision; a
// three-letter word must start a word ("gpu" finds "GPU time" and "GPU時", not "upgpu").
// The prefix is compared in whole letters, so "qax" does not stop inside an x with an accent.
const asciiMatch = (term, words) => {
  const prefix = term.length >= 4 ? term.slice(0, 4) : term;
  return words.some(word => lettersOf(word).slice(0, prefix.length).join('') === prefix);
};
// Another script: two letters in a row of the word, one of them outside ASCII, must be two
// letters in a row of the node. A one-letter word must be a whole word of the node.
const foreignMatch = (word, { words, pairs }) => {
  const letters = lettersOf(word);
  if (letters.length === 1) return words.includes(word);
  return pairsOf(letters).some(pair => !isAscii(pair) && pairs.has(pair));
};

/** How many of the question's words a node matches, each word counted once. */
export function nodeScore(node, terms) {
  const text = nodeText(node);
  return terms.ascii.filter(term => asciiMatch(term, text.words)).length
    + terms.foreign.filter(word => foreignMatch(word, text)).length;
}

/**
 * The nodes to show for a question, in the order they are kept under a budget:
 * matches by score (ties in packet order), then their neighbours in packet order.
 */
export function rankNodes(packet, question) {
  const terms = questionTerms(question);
  const scored = packet.nodes.map((node, index) => ({ id: node.id, index, score: nodeScore(node, terms) }));
  const matched = scored.filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  const matchedIds = new Set(matched.map(entry => entry.id));
  const near = new Set();
  for (const { from, to } of packet.edges) {
    if (matchedIds.has(from) && !matchedIds.has(to)) near.add(to);
    if (matchedIds.has(to) && !matchedIds.has(from)) near.add(from);
  }
  const neighbours = packet.nodes.filter(node => near.has(node.id)).map(node => node.id);
  return { matched: matched.map(entry => entry.id), neighbours };
}

/** The graph cut down to the given node IDs: their edges, their links and their state. */
export function graphWith(graph, ids) {
  const shown = new Set(ids);
  const packet = graph.packet;
  const cut = {
    ...packet,
    nodes: packet.nodes.filter(node => shown.has(node.id)),
    edges: packet.edges.filter(edge => shown.has(edge.from) && shown.has(edge.to)),
  };
  if (packet.links) cut.links = packet.links.filter(link => shown.has(link.from));
  const scoped = { ...graph, packet: cut };
  // Every derived ID list (ready actions, current decisions, open questions and any
  // later one) names only nodes that are shown. Card G9b: leftOut counts the rest, so a
  // state line can say that some were left out instead of reading as none.
  scoped.leftOut = {};
  for (const [key, value] of Object.entries(graph)) {
    if (!key.endsWith('Ids') || !Array.isArray(value)) continue;
    scoped[key] = value.filter(id => shown.has(id));
    scoped.leftOut[key] = value.length - scoped[key].length;
  }
  // Card G9c: the current decisions and constraints not shown, named so a narrow question
  // shows which requirements it missed. Constraints cannot be superseded: all are current.
  const current = new Set(graph.currentDecisionIds ?? []);
  scoped.leftOutNodes = packet.nodes
    .filter(node => !shown.has(node.id) && (node.kind === 'constraint' || (node.kind === 'decision' && current.has(node.id))))
    .map(({ id, kind, label }) => ({ id, kind, label }));
  return scoped;
}

const estimateTokens = text => Math.ceil(text.length / 4);

function scopeLine({ total, matched, shownMatched, shownNeighbours, left, budget, changed }) {
  // Card A4: with since, the question picks among the changed nodes only.
  const nodes = changed ? 'changed nodes' : 'nodes';
  const whole = changed ? 'call context_for with the same since and without a question for every change'
    : 'call context_for without a question for the whole graph';
  if (!matched) return `scope: the question matched none of the ${total} ${nodes}; ${whole}`;
  const parts = [`scope: the question matched ${matched} of ${total} ${nodes}`,
    `showing ${shownMatched} of them and ${shownNeighbours} neighbours`];
  if (budget !== undefined) parts.push(`${left} left out for a budget of ${budget} tokens`);
  // Card G9b: whenever a node is not shown, say how to read the whole graph.
  if (shownMatched + shownNeighbours < total) parts.push(whole);
  return parts.join('; ');
}

/**
 * Render a scoped briefing. render(graph, scope) returns the briefing text for a graph
 * and a scope line. Returns the text and the counts behind the scope line. among (card
 * A4) limits the nodes the question may show to the given IDs.
 */
export function scopedText(graph, { question, budget, among }, render) {
  const allowed = among && new Set(among);
  // A4 review round 1: with among, only those nodes can match, and a neighbour is one edge
  // from a node that matched among them, never from a node outside them.
  const packet = allowed ? { ...graph.packet, nodes: graph.packet.nodes.filter(node => allowed.has(node.id)),
    edges: graph.packet.edges.filter(edge => allowed.has(edge.from) && allowed.has(edge.to)) } : graph.packet;
  const { matched, neighbours } = rankNodes(packet, question);
  const order = [...matched, ...neighbours];
  const total = allowed ? allowed.size : graph.packet.nodes.length;
  const textFor = count => {
    // Matches come first in the order, so the first min(count, matches) shown are matches.
    const shownMatched = Math.min(count, matched.length);
    return render(graphWith(graph, order.slice(0, count)), scopeLine({
      total, matched: matched.length, shownMatched, shownNeighbours: count - shownMatched,
      left: order.length - count, budget, changed: Boolean(allowed),
    }));
  };
  if (budget === undefined) return textFor(order.length);
  // G9b review: the whole-graph hint makes a cut briefing longer, and card G9c names each
  // left-out decision and constraint, so fewer nodes can make a longer briefing. The size
  // is not monotonic in the count, so try every count from the most (a graph has at most
  // 100 nodes) and keep the first that fits.
  let smallest = Infinity;
  for (let count = order.length; count >= 0; count -= 1) {
    const text = textFor(count);
    const tokens = estimateTokens(text);
    if (tokens <= budget) return text;
    smallest = Math.min(smallest, tokens);
  }
  // Review of 103051b: even with no nodes the header and state lines cost tokens. A
  // budget below every size is refused rather than answered over budget.
  throw new InputError(`budget is below the smallest briefing of this graph, about ${smallest} tokens.`);
}

/**
 * The context route's parameters (cards G9 and A4): an optional question, token budget
 * and since graph ID. The messages are fixed and echo nothing back.
 */
export function contextParameters(url) {
  for (const name of ['question', 'budget', 'since']) {
    if (url.searchParams.getAll(name).length > 1) throw new InputError('Each context parameter may appear once.');
  }
  const question = url.searchParams.get('question') ?? undefined;
  const budgetText = url.searchParams.get('budget') ?? undefined;
  const since = url.searchParams.get('since') ?? undefined;
  if (question !== undefined && (!question.trim() || questionLength(question) > maxQuestionCharacters)) {
    throw new InputError(`question must be 1 to ${maxQuestionCharacters} characters.`);
  }
  let budget;
  if (budgetText !== undefined) {
    budget = /^[1-9]\d{0,5}$/u.test(budgetText) ? Number(budgetText) : NaN;
    if (!(budget >= minBudget && budget <= maxBudget)) throw new InputError(`budget must be a whole number from ${minBudget} to ${maxBudget}.`);
    if (question === undefined) throw new InputError('budget needs a question.');
  }
  if (since !== undefined && !/^[a-f0-9]{64}$/u.test(since)) throw new InputError('since must be a graph ID.');
  return { question, budget, since };
}
