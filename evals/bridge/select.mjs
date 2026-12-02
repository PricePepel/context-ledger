// X1: local selection of a context's lines by BM25, under a character budget. Plain
// JavaScript, no model call. Lines keep their original order and numbers, so the receiver
// can cite them and nothing is rewritten.

const STOP = new Set(('a an and are as at be by for from has have in is it its of on or that the this to was were ' +
  'what which who whom with will would should can could may might must not no your you we our they their there ' +
  'how many much at most once each every need take over current').split(' '));

export function terms(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu) ?? []).filter(t => !STOP.has(t));
}

/** BM25 scores of each document for a query (k1 1.2, b 0.75). */
export function bm25(documents, query, { k1 = 1.2, b = 0.75 } = {}) {
  const docs = documents.map(terms);
  const n = docs.length;
  const avg = docs.reduce((s, d) => s + d.length, 0) / Math.max(1, n);
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const q = [...new Set(terms(query))];
  return docs.map(d => {
    const tf = new Map();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const t of q) {
      const f = tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (n - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.length / avg));
    }
    return score;
  });
}

/**
 * Indices of the lines to keep. queries is a list of strings; each query's best lines are
 * taken in turn (round robin), so one question cannot use the whole budget. budget is a
 * share of the context's characters. Lines with a zero score are never taken.
 */
export function select(lines, queries, budget) {
  const texts = lines.map(l => l.text);
  const total = texts.reduce((s, t) => s + t.length, 0);
  const limit = Math.floor(total * budget);
  const ranked = queries.map(q => bm25(texts, q).map((score, index) => ({ score, index }))
    .filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.index - b.index));
  const keep = new Set();
  let used = 0;
  const cursors = ranked.map(() => 0);
  for (let progressed = true; progressed;) {
    progressed = false;
    for (let q = 0; q < ranked.length; q += 1) {
      while (cursors[q] < ranked[q].length && keep.has(ranked[q][cursors[q]].index)) cursors[q] += 1;
      if (cursors[q] >= ranked[q].length) continue;
      const { index } = ranked[q][cursors[q]];
      if (used + texts[index].length > limit) { cursors[q] = ranked[q].length; continue; }
      keep.add(index);
      used += texts[index].length;
      cursors[q] += 1;
      progressed = true;
    }
  }
  return keep;
}
