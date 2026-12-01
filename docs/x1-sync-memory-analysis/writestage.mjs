// Offline write-stage score for the X1 v2 memories (recommendation 9), no model call.
// The generator exposes only the log lines and the graded questions, not a fact list, so the facts come
// from the log by pattern. That fails for value facts: a first version scored production settings this way
// and flagged correct memories as stale, because the log also rolls settings back in phrasings the pattern
// does not see (profile port 4305 is the graded final value; the last "set ... to" line says 2311). Scoring
// values needs the generator to emit its own fact list. This script keeps only the structural checks:
//   - duplicate keys: records sharing entity, attribute, scope and status.
//   - empty values, records with no `source`, and sources that point outside the log.
// Usage: node writestage.mjs   (reads the X1 checkout's memories; prints one row per memory and totals)
import { readFileSync, readdirSync } from 'node:fs';
const root = 'file:///C:/Users/Asus/Desktop/context-ledger-x1/evals/bridge/';
const { makeContext2 } = await import(root + 'items2.mjs');
const DIR = 'C:/Users/Asus/Desktop/context-ledger-x1/.context-ledger/benchmarks/memory';

const words = s => String(s ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const isEmpty = v => v == null || ['', 'none', 'null', 'unknown', 'n/a'].includes(String(v).trim().toLowerCase());

const rows = [];
for (const f of readdirSync(DIR).filter(n => n.endsWith('.json')).sort()) {
  const [writer, , seed, tokens] = f.replace('.json', '').split('-');
  const ctx = makeContext2(Number(seed), Number(tokens));
  const { records } = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));

  const keyCount = new Map();
  for (const r of records) {
    const k = [r.entity, r.attribute, r.scope, r.status].map(x => String(x).toLowerCase()).join('|');
    keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
  }
  const dupRecords = [...keyCount.values()].filter(n => n > 1).reduce((a, n) => a + n, 0);
  const n = records.length;
  const lineCount = ctx.lines.length;
  const badSource = records.filter(r => (r.source ?? []).some(s => {
    const i = Number(String(s).replace(/^L/, ''));
    return !Number.isInteger(i) || i < 1 || i > lineCount;
  })).length;
  rows.push({
    memory: f.replace('.json', ''), writer, records: n,
    duplicate_key_records: dupRecords, empty_values: records.filter(r => isEmpty(r.value)).length,
    no_source: records.filter(r => !(r.source ?? []).length).length, source_out_of_range: badSource,
  });
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
console.log('| Memory | Records | Duplicate-key records | Empty values | No source | Source out of range |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (const r of rows) {
  console.log(`| ${r.memory} | ${r.records} | ${r.duplicate_key_records} | ${r.empty_values} | ${r.no_source} | ${r.source_out_of_range} |`);
}
for (const w of ['astra', 'fable']) {
  const rs = rows.filter(r => r.writer === w);
  const sum = k => rs.reduce((a, r) => a + r[k], 0);
  console.log(`| **${w}, ${rs.length} memories** | ${sum('records')} | ${pct(sum('duplicate_key_records'), sum('records'))} | ${pct(sum('empty_values'), sum('records'))} | ${pct(sum('no_source'), sum('records'))} | ${pct(sum('source_out_of_range'), sum('records'))} |`);
}
