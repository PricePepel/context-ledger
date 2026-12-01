// Offline replay of the X1 v2 "memory with search" arm: the reader's saved queries against the
// saved memories, no model call. For each checklist item it asks whether the retrieved records hold
// the evidence, under several search variants. Evidence is checked only where it is well defined:
//   value / reason / set items: every answer token appears in the retrieved records (misses2.mjs rule);
//   count items: every memory record that names the cluster is retrieved.
// Yes/no items are left out (no single evidence line). This measures retrieval, not answers.
import { readFileSync } from 'node:fs';
const root = 'file:///C:/Users/Asus/Desktop/context-ledger-x1/evals/bridge/';
const { makeContext2 } = await import(root + 'items2.mjs');
const { loadMemory, renderRecord, searchMemory } = await import(root + 'memory.mjs');
const { bm25 } = await import(root + 'select.mjs');
const { canon } = await import(root + 'grade2.mjs');
const DIR = 'C:/Users/Asus/Desktop/context-ledger-x1/.context-ledger/benchmarks';
const rows = readFileSync(DIR + '/bridge2-test-rows.jsonl', 'utf8').trim().split('\n').map(JSON.parse)
  .filter(r => r.arm === 'memory' && r.sender && Array.isArray(r.queries));

const words = t => new Set(canon(t).split(' ').filter(Boolean));
const ALIAS = new Set(['description', 'code name', 'role', 'service role', 'what it is']);

/** Alias pairs from the memory's own records (code name <-> role). */
function aliasMap(records) {
  const m = new Map();
  for (const r of records) if (ALIAS.has(String(r.attribute)) && typeof r.value === 'string') {
    const role = r.value.replace(/^the /, '');
    m.set(role.toLowerCase(), String(r.entity));
    m.set(String(r.entity).toLowerCase(), role);
  }
  return m;
}

function expand(query, alias) {
  let q = query;
  for (const [k, v] of alias) if (query.toLowerCase().includes(k)) q += ' ' + v;
  return q;
}

/** All records of the entities that the top hits of each query name. */
function entityBlocks(records, queries, limitPerQuery = 3) {
  const texts = records.map((r, i) => renderRecord(r, i));
  const keep = new Set();
  for (const q of queries) {
    const top = bm25(texts, q).map((s, i) => [s, i]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, limitPerQuery);
    for (const [, i] of top) {
      const e = String(records[i].entity);
      records.forEach((r, j) => { if (String(r.entity) === e) keep.add(j); });
      // follow one hop: records whose entity is this record's value (vendor -> contact), or that name it
      const v = typeof records[i].value === 'string' ? records[i].value : JSON.stringify(records[i].value);
      records.forEach((r, j) => { if (String(r.entity) === v || (v.length > 3 && JSON.stringify(r).includes(v) && String(r.entity) !== e)) keep.add(j); });
    }
  }
  return keep;
}

/** All records whose attribute best matches a query (list and count questions): "fetch all of a kind". */
function attributeFamilies(records, queries) {
  const attrs = [...new Set(records.map(r => String(r.attribute)))];
  const keep = new Set();
  for (const q of queries) {
    const scores = bm25(attrs, q);
    const best = Math.max(...scores);
    if (best <= 0) continue;
    const chosen = new Set(attrs.filter((a, i) => scores[i] >= best * 0.8));
    records.forEach((r, j) => { if (chosen.has(String(r.attribute))) keep.add(j); });
  }
  return keep;
}

function evidence(q, context, texts, records) {
  const all = new Set(texts.flatMap(t => [...words(t)]));
  const has = v => canon(v).split(' ').every(t => all.has(t));
  if (q.grade.type === 'value' || q.grade.type === 'reason') return has(q.grade.answer);
  if (q.grade.type === 'set') return q.grade.answer.every(has);
  if (q.grade.type === 'count') {
    const name = q.lexical.match(/the (\w+) cluster/)?.[1];
    const need = records.map((r, i) => renderRecord(r, i)).filter(t => t.includes(name));
    const got = new Set(texts.map(t => t.replace(/^M\d+ /, '')));
    return need.every(t => got.has(t.replace(/^M\d+ /, '')));
  }
  return null;
}

const variants = {
  'bm25 top-40 (as run)': (recs, qs) => searchMemory(recs, qs, 40),
  'bm25 top-80': (recs, qs) => searchMemory(recs, qs, 80),
  'alias-expanded queries, top-40': (recs, qs) => { const a = aliasMap(recs); return searchMemory(recs, qs.map(q => expand(q, a)), 40); },
  'top-40 + entity blocks': (recs, qs) => {
    const a = aliasMap(recs); const eq = qs.map(q => expand(q, a));
    const texts = new Set(searchMemory(recs, eq, 40));
    for (const j of entityBlocks(recs, eq)) texts.add(renderRecord(recs[j], j));
    return [...texts];
  },
  'top-40 + entity blocks + fetch-all by attribute': (recs, qs) => {
    const a = aliasMap(recs); const eq = qs.map(q => expand(q, a));
    const texts = new Set(searchMemory(recs, eq, 40));
    for (const j of entityBlocks(recs, eq)) texts.add(renderRecord(recs[j], j));
    for (const j of attributeFamilies(recs, eq)) texts.add(renderRecord(recs[j], j));
    return [...texts];
  },
  'whole memory': (recs) => recs.map((r, i) => renderRecord(r, i)),
};

const out = {};
for (const [name, fn] of Object.entries(variants)) {
  const acc = { items: 0, hit: 0, records: 0, chars: 0, total: 0, byKind: {} };
  for (const row of rows) {
    const context = makeContext2(row.seed, row.tokens);
    const memory = loadMemory(DIR, row.sender, context.id);
    if (!memory) continue;
    const texts = fn(memory.records, row.queries.length ? row.queries : [context.task]);
    acc.records += texts.length; acc.total += memory.records.length; acc.chars += texts.join('\n').length;
    for (const q of context.questions) {
      const e = evidence(q, context, texts, memory.records);
      if (e === null) continue;
      acc.items += 1; acc.hit += e ? 1 : 0;
      const k = (acc.byKind[q.kind] ??= [0, 0]); k[0] += e ? 1 : 0; k[1] += 1;
    }
  }
  out[name] = { evidenceRecall: +(acc.hit / acc.items).toFixed(3), items: acc.items,
    shareOfMemoryRead: +(acc.records / acc.total).toFixed(2), approxTokens: Math.round(acc.chars / 4 / rows.length),
    byKind: Object.fromEntries(Object.entries(acc.byKind).map(([k, [h, n]]) => [k, `${h}/${n}`])) };
}
console.log('rows', rows.length);
console.log(JSON.stringify(out, null, 1));
