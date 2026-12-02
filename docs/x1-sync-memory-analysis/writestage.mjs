// Offline write-stage score for the X1 v2 memories (recommendation 9), no model call.
//
// 1. Structure: duplicate keys (records sharing entity, attribute, scope and status), empty values,
//    records with no `source`, and sources that point outside the log.
// 2. Values, against the generator's own fact list (`makeContext2(...).facts`, X1 commit 06da08f or later).
//    A fact and a memory record are linked by the log lines they cite, not by their names, because two
//    writers name the same fact differently. For each fact:
//      kept        a primary record holds its value. The primary records of a fact are the linked records,
//                  not marked superseded, that share the largest part of its cited lines; a record that
//                  only mentions the fact (an outage note citing one of its lines) is not primary.
//                  A fact cut across several records is kept when the linked records together hold it.
//      history     its value is only in a linked record's history, and the fact itself has no history
//                  (for example "timeout at the outage": the reader can still find it)
//      stale       a primary record holds an older value of the fact as its value, not the latest,
//                  even when another linked record mentions the latest value
//      other value linked records exist, but none holds the value
//      missing     no record cites any of the fact's lines
//    A fact is never matched to a record by name alone: without a shared cited line it is missing.
//    A proposal mix-up is a kept fact whose holders all disagree on proposed against not proposed.
//    "Kept, older value also live" counts kept facts where another linked record, not marked superseded
//    or proposed, holds an older value of the fact as its own value: a possible conflicting duplicate.
//    A value counts as held when the record has all of its names and numbers (words with a digit, or
//    with a capital and three or more letters); a value with none needs every word if it has one or two
//    content words, else 60% of them.
//    So a reworded value still counts, and the score cannot tell "chose A over B" from "chose B over A".
//    Facts the generator marks `unnamed` (line types the writer prompt does not name; X1 PR #160) are
//    scored apart and more strictly: one record must hold the value and a word that says what it is
//    (MUST below), so a cluster record that only names the cluster is not a kept "test move". The
//    generator lists one unnamed fact per log line, so the same statement repeats; they are counted
//    once per distinct entity, attribute and value.
//
// Controls (the scorer must be able to fail):
//   --control rotate         each fact gets the value of the next fact of the same attribute, scope and
//                            status in its context (tests the value check); kept should be near zero
//   --control wrong-context  each memory is scored against the facts of the same writer's next context
//                            (tests the line linking); kept should be near zero
//   --control stale          in each memory, the primary record holding a fact's latest value gets its
//                            previous value instead, and other records are left alone; only facts with a
//                            history are scored, and all should be stale
//
// X1_ROOT must point at X1 code that has the fact list (commit cd40b70 or later); see x1paths.mjs.
// Usage: X1_ROOT=<snapshot> node writestage.mjs [--misses] [--control rotate|wrong-context|stale]
import { readFileSync } from 'node:fs';
import { BRIDGE as root, MEMORY_DIR as DIR, memoryFiles } from './x1paths.mjs';
const { makeContext2 } = await import(root + 'items2.mjs');

const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'of', 'to', 'in', 'on', 'for', 'and', 'while', 'at', 'by', 'it', 'that', 'with']);
const words = s => String(s ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const text = v => (typeof v === 'string' ? v : JSON.stringify(v ?? ''));
const isEmpty = v => v == null || ['', 'none', 'null', 'unknown', 'n/a'].includes(String(v).trim().toLowerCase());
const SETTINGS = new Set(['port', 'timeout', 'cache size', 'batch size', 'rate limit']);

/** For unnamed facts: the record must also hold one of these words (default: a word of the attribute). */
const MUST = {
  'migration script dry run': ['dry'],
  date: ['call', 'meeting'],
  availability: ['out', 'away', 'absent', 'leave', 'unavailable'],
  'overnight errors': ['error', 'errors'],
  'p95 latency': ['latency', 'p95'],
  'p95 latency (ms)': ['latency', 'p95'],
  'cluster test move': ['test', 'back', 'temporary', 'temporarily'],
  'memory peak in the load test': ['memory', 'peak'],
  'memory peak in the load test (MB)': ['memory', 'peak'],
  'test suite': ['test', 'tests', 'suite', 'flaky'],
  repository: ['repository', 'repo', 'branch', 'branches'],
  docs: ['docs', 'doc', 'documentation'],
  'feature flags': ['flag', 'flags'],
  'dashboard layout': ['dashboard', 'layout', 'pairing'],
  receipts: ['receipt', 'receipts', 'lunch', 'offsite'],
  'deploy alert': ['alert', 'alerts'],
  runbook: ['runbook'],
  blockers: ['blocking', 'blocker', 'blockers', 'blocked'],
};

/** Unnamed facts, one per distinct entity, attribute and value, with their sources merged. */
function distinct(facts) {
  const seen = new Map();
  const out = [];
  for (const f of facts) {
    if (!f.unnamed) { out.push(f); continue; }
    const k = `${f.entity}|${f.attribute}|${text(f.value)}`;
    if (seen.has(k)) seen.get(k).source.push(...f.source);
    else { const copy = { ...f, source: [...f.source] }; seen.set(k, copy); out.push(copy); }
  }
  return out;
}

/** The report group of a fact. */
function group(f) {
  if (f.unnamed) return `not named: ${f.attribute}`;
  if (f.attribute === 'role') return 'service roles';
  if (SETTINGS.has(f.attribute)) return f.scope === 'staging' ? 'staging settings' : f.status === 'proposed' ? 'production settings, proposed' : 'production settings, latest';
  if (f.attribute === 'worker limit') return 'worker limits';
  if (f.attribute === 'deploy freeze' || f.attribute === 'state') return 'deploy freezes and audits';
  if (f.attribute.startsWith('decision')) return 'decisions and reasons';
  if (f.attribute === 'fix') return 'fixes (failed, trying, claimed, verified)';
  if (f.attribute === 'release blocker') return 'release blockers';
  if (['vendor', 'sales engineer', 'account manager', 'support lead'].includes(f.attribute)) return 'vendors and contacts';
  if (f.attribute === 'issue') return 'tickets';
  if (f.attribute === 'members' || f.attribute === 'cluster after the release') return 'cluster members and planned moves';
  if (f.attribute === 'outage' || f.attribute === 'timeout at the outage') return 'outages';
  if (f.attribute.endsWith('shards')) return 'shards';
  return f.attribute;
}

/** Whether a bag of words holds a value (see the rule at the top). */
function holds(bag, value) {
  const parts = Array.isArray(value) ? value : [value];
  return parts.every(part => {
    const raw = text(part).match(/[\p{L}\p{N}]+/gu) ?? [];
    const keys = raw.filter(w => /\p{N}/u.test(w) || (/\p{Lu}/u.test(w) && w.length >= 3)).map(w => w.toLowerCase());
    if (keys.length) return keys.every(w => bag.has(w));
    const all = raw.map(w => w.toLowerCase());
    const content = all.filter(w => !STOP.has(w));
    const need = content.length ? content : all;
    if (!need.length) return false;
    const hit = need.filter(w => bag.has(w)).length;
    return need.length <= 2 ? hit === need.length : hit / need.length >= 0.6;
  });
}

const bagOf = r => new Set(words(`${r.entity} ${r.attribute} ${text(r.value)} ${r.status}`));

/** The linked records of a fact (sharing a cited line), those not superseded, and the primary ones. */
function linkedTo(f, records) {
  const cites = new Set(f.source);
  const linked = records.filter(r => (r.source ?? []).some(s => cites.has(s)));
  const live = linked.filter(r => r.status !== 'superseded');
  const share = r => {
    const own = new Set(r.source ?? []);
    const both = [...own].filter(x => cites.has(x)).length;
    return both / (own.size + cites.size - both);
  };
  const top = Math.max(0, ...live.map(share));
  return { linked, live, primary: live.filter(r => share(r) === top) };
}

function scoreFact(f, records) {
  const { linked, live, primary } = linkedTo(f, records);
  // A ticket's fact names the ticket in its entity: the record must hold the id as well as the description.
  const idOk = bag => f.attribute !== 'issue' || words(f.entity).every(w => bag.has(w));
  const union = new Set(live.flatMap(r => [...bagOf(r)]));
  if (f.unnamed) {
    const must = MUST[f.attribute] ?? words(f.attribute);
    const says = bag => !must.length || must.some(w => bag.has(w));
    const older = (f.history ?? []).filter(h => text(h) !== text(f.value));
    if (live.some(r => says(bagOf(r)) && holds(bagOf(r), f.value))) return { result: 'kept' };
    if (live.some(r => says(bagOf(r)) && older.some(h => holds(new Set(words(text(r.value))), h)))) return { result: 'stale' };
    return { result: live.some(r => says(bagOf(r))) ? 'other value' : 'missing' };
  }
  const older = (f.history ?? []).filter(h => text(h) !== text(f.value));
  const holdsOlder = r => r.status !== 'proposed' && !holds(bagOf(r), f.value) && older.some(h => holds(new Set(words(text(r.value))), h));
  const kept = (holders, spread) => ({
    result: 'kept', spread,
    mix: holders.length > 0 && ['proposed', 'current'].includes(f.status) && holders.every(r => (r.status === 'proposed') !== (f.status === 'proposed')),
    conflict: live.some(holdsOlder),
  });
  const holders = primary.filter(r => holds(bagOf(r), f.value) && idOk(bagOf(r)));
  if (holders.length) return kept(holders, false);
  // A primary record with an older value is stale, whatever another record mentions in passing.
  if (primary.some(holdsOlder)) return { result: 'stale' };
  if (live.length && holds(union, f.value) && idOk(union)) return kept(live.filter(r => holds(bagOf(r), f.value)), true);
  if (live.some(holdsOlder)) return { result: 'stale' };
  if (!older.length && linked.some(r => (r.history ?? []).some(h => holds(new Set(words(text(h))), f.value)))) return { result: 'history' };
  return { result: linked.length ? 'other value' : 'missing' };
}

const control = process.argv.includes('--control') ? process.argv[process.argv.indexOf('--control') + 1] : null;
const rotate = facts => {
  const groups = new Map();
  for (const f of facts) {
    const k = `${f.attribute}|${f.scope}|${f.status}`;
    (groups.get(k) ?? groups.set(k, []).get(k)).push(f);
  }
  // Only facts whose value really changes are scored.
  return [...groups.values()].flatMap(g => g.map((f, i) => ({ ...f, value: g[(i + 1) % g.length].value, history: [] }))
    .filter((f, i) => text(f.value) !== text(g[i].value)));
};
const rows = [];
let changed = 0;
const byGroup = {};
const misses = [];
const memories = memoryFiles();
for (const { file, writer, seed, tokens } of memories) {
  const ctx = makeContext2(seed, tokens);
  if (!Array.isArray(ctx.facts)) throw new Error('This X1 code has no fact list; set X1_ROOT to commit 06da08f or later.');
  ctx.facts = distinct(ctx.facts);
  if (control === 'rotate') ctx.facts = rotate(ctx.facts);
  if (control === 'wrong-context') {
    const mine = memories.filter(m => m.writer === writer);
    const other = mine[(mine.findIndex(m => m.file === file) + 1) % mine.length];
    ctx.facts = distinct(makeContext2(other.seed, other.tokens).facts);
  }
  const { records } = JSON.parse(readFileSync(`${DIR}/${file}`, 'utf8'));
  if (control === 'stale') {
    ctx.facts = ctx.facts.filter(f => !f.unnamed && (f.history ?? []).some(h => text(h) !== text(f.value)));
    for (const f of ctx.facts) {
      const previous = [...f.history].reverse().find(h => text(h) !== text(f.value));
      for (const r of linkedTo(f, records).primary) {
        if (holds(new Set(words(text(r.value))), f.value)) { r.value = previous; r.history = []; changed += 1; }
      }
    }
  }

  const keyCount = new Map();
  for (const r of records) {
    const k = [r.entity, r.attribute, r.scope, r.status].map(x => String(x).toLowerCase()).join('|');
    keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
  }
  const lineCount = ctx.lines.length;
  const blank = () => ({ facts: 0, kept: 0, history: 0, stale: 0, 'other value': 0, missing: 0, mix: 0, conflict: 0, spread: 0 });
  const tally = { named: blank(), unnamed: blank() };
  for (const f of ctx.facts) {
    const s = scoreFact(f, records);
    const t = tally[f.unnamed ? 'unnamed' : 'named'];
    t.facts += 1;
    t[s.result] += 1;
    if (s.mix) t.mix += 1;
    if (s.spread) t.spread += 1;
    if (s.conflict) { t.conflict += 1; misses.push(`${file.replace('.json', '')} kept, older value also live: ${f.entity} | ${f.attribute} | ${text(f.value).slice(0, 50)} | ${f.scope} | ${f.status}`); }
    const g = ((byGroup[group(f)] ??= {})[writer] ??= { n: 0, kept: 0, history: 0, stale: 0, 'other value': 0, missing: 0, memories: new Set() });
    g.n += 1;
    g[s.result] += 1;
    if (s.result === 'kept') g.memories.add(file);
    if (s.result !== 'kept') misses.push(`${file.replace('.json', '')} ${s.result}: ${f.entity} | ${f.attribute} | ${text(f.value).slice(0, 50)} | ${f.scope} | ${f.status}`);
  }
  rows.push({
    memory: file.replace('.json', ''), writer, records: records.length, tally,
    duplicate_key_records: [...keyCount.values()].filter(n => n > 1).reduce((a, n) => a + n, 0),
    empty_values: records.filter(r => isEmpty(r.value)).length,
    no_source: records.filter(r => !(r.source ?? []).length).length,
    source_out_of_range: records.filter(r => (r.source ?? []).some(s => {
      const i = Number(String(s).replace(/^L/, ''));
      return !Number.isInteger(i) || i < 1 || i > lineCount;
    })).length,
  });
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const WRITERS = ['astra', 'fable'];
const sumOf = (rs, k) => rs.reduce((a, r) => a + r[k], 0);

console.log(control ? `Control: ${control}` : 'Values, by writer:');
if (control === 'stale') console.log(`Stale control: ${changed} records changed`);
console.log('| Writer | Facts | Memories | Count | Kept | In history only | Stale | Other value | Missing | Proposal mix-ups | Kept, older value also live | Kept across several records |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const kind of ['named', 'unnamed']) {
  for (const w of WRITERS) {
    const rs = rows.filter(r => r.writer === w).map(r => r.tally[kind]);
    const n = sumOf(rs, 'facts');
    if (!n) continue;
    console.log(`| ${w} | ${kind} | ${rs.length} | ${n} | ${pct(sumOf(rs, 'kept'), n)} | ${pct(sumOf(rs, 'history'), n)} | ${pct(sumOf(rs, 'stale'), n)} | ${pct(sumOf(rs, 'other value'), n)} | ${pct(sumOf(rs, 'missing'), n)} | ${sumOf(rs, 'mix')} | ${sumOf(rs, 'conflict')} | ${sumOf(rs, 'spread')} |`);
  }
}
console.log('\nValues, by kind of fact (kept, with not-kept counts in brackets: history / stale / other value / missing; then the memories with at least one kept):');
console.log('| Kind of fact | Astra facts | Astra kept | Fable facts | Fable kept |');
console.log('| --- | --- | --- | --- | --- |');
for (const [name, g] of Object.entries(byGroup)) {
  const cell = (x, w) => (x ? [`${x.n}`, `${pct(x.kept, x.n)} (${x.history} / ${x.stale} / ${x['other value']} / ${x.missing}), ${x.memories.size} of ${rows.filter(r => r.writer === w).length}`] : ['-', '-']);
  console.log(`| ${name} | ${cell(g.astra, 'astra').join(' | ')} | ${cell(g.fable, 'fable').join(' | ')} |`);
}
console.log('\nStructure:');
console.log('| Writer | Records | Duplicate-key records | Empty values | No source | Source outside the log |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (const w of WRITERS) {
  const rs = rows.filter(r => r.writer === w);
  const n = sumOf(rs, 'records');
  console.log(`| ${w} | ${n} | ${pct(sumOf(rs, 'duplicate_key_records'), n)} | ${pct(sumOf(rs, 'empty_values'), n)} | ${pct(sumOf(rs, 'no_source'), n)} | ${pct(sumOf(rs, 'source_out_of_range'), n)} |`);
}
if (process.argv.includes('--misses')) console.log('\n' + misses.join('\n'));
