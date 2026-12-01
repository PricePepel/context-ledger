// A completeness check that needs no gold answers: which log lines that carry a number, an identifier
// or a capitalised name are cited by no memory record (the records' `source` field)? Those lines would
// go back to the writer for a second pass. Reports how many lines that is, and, using the generator's
// own line types, how many of them are graded facts versus filler. Offline, no model call.
import { readFileSync, readdirSync } from 'node:fs';
const root = 'file:///C:/Users/Asus/Desktop/context-ledger-x1/evals/bridge/';
const { makeContext2 } = await import(root + 'items2.mjs');
const DIR = 'C:/Users/Asus/Desktop/context-ledger-x1/.context-ledger/benchmarks/memory';
const FACTY = /\d|[A-Z]{3}-\d{5}|\b[A-Z][a-z]+ (?:Labs|Systems|Works|Group|Partners)\b/;
const FILLER = [/^benchmarked /, / memory use peaked at /, /errors reported overnight/, /^standup: /, /^call with /,
  /^ran the .* test suite/, /^pairing with/, /^reviewed /, /^renamed the /, /docs still mention/, /^opened a discussion/,
  /^lunch order/, /^cleaned up stale/, /migration script needs a dry run/, /for a test, then back$/, /^note: /];
const rows = [];
for (const f of readdirSync(DIR).filter(f => f.endsWith('.json'))) {
  const [writer, , seed, tokens] = f.replace('.json', '').split('-');
  const ctx = makeContext2(Number(seed), Number(tokens));
  const memory = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));
  const cited = new Set(memory.records.flatMap(r => (Array.isArray(r.source) ? r.source : [r.source]).map(String)));
  let facty = 0, uncited = 0, uncitedFiller = 0, uncitedOther = 0;
  const others = [];
  ctx.lines.forEach((l, i) => {
    if (!FACTY.test(l.text)) return;
    facty += 1;
    if (cited.has(`L${i + 1}`)) return;
    uncited += 1;
    if (FILLER.some(re => re.test(l.text))) uncitedFiller += 1;
    else { uncitedOther += 1; if (others.length < 4) others.push(l.text); }
  });
  rows.push({ f, lines: ctx.lines.length, facty, uncited, uncitedFiller, uncitedOther, others });
}
for (const r of rows) console.log(`${r.f.padEnd(28)} lines ${r.lines} with numbers/ids ${r.facty} uncited ${r.uncited} (filler ${r.uncitedFiller}, other ${r.uncitedOther})  ${r.others.slice(0, 2).join(' || ')}`);
const sum = k => rows.reduce((s, r) => s + r[k], 0);
console.log('total uncited share of fact-like lines', (sum('uncited') / sum('facty')).toFixed(2), 'non-filler uncited', sum('uncitedOther'));
