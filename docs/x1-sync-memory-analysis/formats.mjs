// Size of the same X1 v2 memory written in different text formats, offline, no model call.
// Prints characters per record. For real token counts, pass a folder: every format of every memory is
// written there as text, and formats_tokens.py counts them with a model tokenizer.
// Usage: node formats.mjs [dump folder]   (reads the X1 checkout's memories)
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
const DIR = 'C:/Users/Asus/Desktop/context-ledger-x1/.context-ledger/benchmarks/memory';

const val = v => (typeof v === 'string' ? v : JSON.stringify(v));
const cell = v => val(v).replace(/\|/g, '/').replace(/\n/g, ' ');
const src = r => (r.source ?? []).join(' ');
const hist = r => (r.history ?? []).map(val).join(' ; ');

const FORMATS = {
  // What the writers emit today, as stored (pretty-printed).
  'JSON, indented (stored today)': rs => JSON.stringify(rs, null, 2),
  'JSON, one record per line': rs => rs.map(r => JSON.stringify(r)).join('\n'),
  'YAML-style list': rs => rs.map(r => Object.entries(r).map(([k, v], i) =>
    `${i ? '  ' : '- '}${k}: ${Array.isArray(v) ? `[${v.map(val).join(', ')}]` : val(v)}`).join('\n')).join('\n'),
  // What X1's memory-all arm sends to the reader today (memory.mjs renderRecord).
  'X1 rows (sent to the reader today)': rs => rs.map((r, i) => `M${i + 1} ${r.entity} | ${r.attribute} | ${cell(r.value)} | ${r.scope ?? 'none'} | ${r.status ?? 'current'}` +
    `${hist(r) ? ` | earlier: ${(r.history ?? []).map(val).join(' -> ')}` : ''}${src(r) ? ` | ${(r.source ?? []).join(',')}` : ''}`).join('\n'),
  // One header, then one row per record (what TOON and CSV do for uniform arrays).
  'Table, one header row': rs => ['entity | attribute | value | scope | status | history | source',
    ...rs.map(r => [r.entity, r.attribute, cell(r.value), r.scope, r.status, hist(r), src(r)].join(' | '))].join('\n'),
  // The same table with default fields left out: scope "none", status "current", empty history.
  'Table, defaults omitted': rs => ['entity | attribute | value | scope | status | history | source',
    ...rs.map(r => [r.entity, r.attribute, cell(r.value), r.scope === 'none' ? '' : r.scope,
      r.status === 'current' ? '' : r.status, hist(r), src(r)].join(' | '))].join('\n'),
  // Grouped by entity: the entity name once, then one line per fact.
  'Entity blocks': rs => {
    const by = new Map();
    for (const r of rs) (by.get(r.entity) ?? by.set(r.entity, []).get(r.entity)).push(r);
    return [...by].map(([e, list]) => `## ${e}\n` + list.map(r => {
      const tags = [r.scope === 'none' ? '' : r.scope, r.status === 'current' ? '' : r.status].filter(Boolean).join(', ');
      return `- ${r.attribute}: ${val(r.value)}${tags ? ` (${tags})` : ''}${hist(r) ? ` [was ${hist(r)}]` : ''} {${src(r)}}`;
    }).join('\n')).join('\n');
  },
  // The same blocks without citations, to show what provenance costs.
  'Entity blocks, no sources': rs => {
    const by = new Map();
    for (const r of rs) (by.get(r.entity) ?? by.set(r.entity, []).get(r.entity)).push(r);
    return [...by].map(([e, list]) => `## ${e}\n` + list.map(r => {
      const tags = [r.scope === 'none' ? '' : r.scope, r.status === 'current' ? '' : r.status].filter(Boolean).join(', ');
      return `- ${r.attribute}: ${val(r.value)}${tags ? ` (${tags})` : ''}${hist(r) ? ` [was ${hist(r)}]` : ''}`;
    }).join('\n')).join('\n');
  },
  // Subject, predicate, object triples; status, scope, history and source each become extra triples.
  'Triples (reified)': rs => rs.flatMap((r, i) => {
    const id = `f${i + 1}`;
    return [`(${r.entity}, ${r.attribute}, ${val(r.value)}) as ${id}`,
      ...(r.scope !== 'none' ? [`(${id}, scope, ${r.scope})`] : []),
      ...(r.status !== 'current' ? [`(${id}, status, ${r.status})`] : []),
      ...(r.history ?? []).map(h => `(${id}, was, ${val(h)})`),
      ...(r.source ?? []).map(s => `(${id}, source, ${s})`)];
  }).join('\n'),
};

const files = readdirSync(DIR).filter(n => n.endsWith('.json')).sort();
const dump = process.argv[2];
if (dump) mkdirSync(dump, { recursive: true });
const names = Object.keys(FORMATS);
const chars = Object.fromEntries(names.map(k => [k, 0]));
let records = 0;
for (const f of files) {
  const rs = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8')).records;
  records += rs.length;
  names.forEach((name, i) => {
    const text = FORMATS[name](rs);
    chars[name] += text.length;
    if (dump) writeFileSync(`${dump}/${i}__${f.replace('.json', '')}.txt`, text);
  });
}
if (dump) writeFileSync(`${dump}/index.json`, JSON.stringify({ names, records, memories: files.length }));
console.log(`${files.length} memories, ${records} records, mean ${(records / files.length).toFixed(0)} per memory`);
console.log('| Format | Characters per record |');
console.log('| --- | --- |');
for (const name of names) console.log(`| ${name} | ${(chars[name] / records).toFixed(0)} |`);
