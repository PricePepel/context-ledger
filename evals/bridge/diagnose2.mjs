// X1 v2: checks of the data set that need no model (docs/evals/X1.md, "X1 v2: validity").
//   node evals/bridge/diagnose2.mjs [--tokens 48000] [--seeds dev|test]
// For each question it reports whether the line holding the answer survives a 10% BM25
// selection keyed on the paraphrased question and on its lexical twin, and whether the
// "last value mentioned for this key" shortcut would get a latest-value check right.
import { fileURLToPath } from 'node:url';
import { canon } from './grade2.mjs';
import { DEV_SEEDS, TEST_SEED_BASE, makeContext2 } from './items2.mjs';
import { select } from './select.mjs';

/** Line indices whose text holds every word of the expected answer (or of one set member). */
export function answerLines(context, q) {
  const want = q.grade.type === 'set' ? q.grade.answer : q.grade.type === 'unknown' || q.grade.type === 'boolean' || q.grade.type === 'count'
    ? [] : [q.grade.answer];
  const hits = new Set();
  context.lines.forEach((l, i) => {
    const words = new Set(canon(l.text).split(' '));
    if (want.some(w => canon(w).split(' ').every(t => words.has(t)))) hits.add(i);
  });
  return hits;
}

export function diagnose(contexts) {
  const rows = [];
  for (const c of contexts) {
    for (const q of c.questions) {
      const lines = answerLines(c, q);
      if (!lines.size) { rows.push({ kind: q.kind, measurable: false }); continue; }
      const para = select(c.lines, [q.question], 0.10);
      const lex = select(c.lines, [q.lexical], 0.10);
      rows.push({ kind: q.kind, measurable: true, para: [...lines].some(i => para.has(i)) ? 1 : 0, lex: [...lines].some(i => lex.has(i)) ? 1 : 0 });
    }
    // The "last number for this key" shortcut on latest-value checks.
    for (const q of c.questions.filter(x => x.kind === 'latest')) {
      const m = q.lexical.match(/current (\w+) (.+) in production/);
      const key = `${m[1]} ${m[2]} in production`;
      const values = c.lines.filter(l => l.text.includes(key)).map(l => (l.text.match(/(\d+)\s*$/) ?? [])[1]).filter(Boolean);
      rows.push({ kind: 'shortcut-last-value', measurable: true, para: values.at(-1) === q.grade.answer ? 1 : 0, lex: null });
    }
  }
  const by = {};
  for (const r of rows.filter(x => x.measurable)) {
    const b = (by[r.kind] ??= { n: 0, para: 0, lex: 0 });
    b.n += 1; b.para += r.para; b.lex += r.lex ?? 0;
  }
  return Object.fromEntries(Object.entries(by).map(([k, b]) => [k, { n: b.n, paraphrased: +(b.para / b.n).toFixed(2), lexical: k === 'shortcut-last-value' ? null : +(b.lex / b.n).toFixed(2) }]));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const tokens = Number(args[args.indexOf('--tokens') + 1] || 48000) || 48000;
  const seeds = args.includes('test') ? Array.from({ length: 10 }, (_, i) => TEST_SEED_BASE + i) : DEV_SEEDS;
  const contexts = seeds.map(s => makeContext2(s, tokens));
  console.log(JSON.stringify({ tokens, contexts: contexts.length, questions: contexts[0].questions.length, retrievalAt10pct: diagnose(contexts) }, null, 1));
}
