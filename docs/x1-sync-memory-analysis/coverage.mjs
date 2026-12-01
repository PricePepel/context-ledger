// Held-out coverage probe for the X1 v2 memories, offline, no model call.
// The log holds fact-like lines the writer prompt never names (WRITER_SYSTEM lists the checklist's
// families). For each line type, the share of lines whose key details appear in some memory record.
// Named-and-graded families are the control.
import { readFileSync, readdirSync } from 'node:fs';
const root = 'file:///C:/Users/Asus/Desktop/context-ledger-x1/evals/bridge/';
const { makeContext2 } = await import(root + 'items2.mjs');
const DIR = 'C:/Users/Asus/Desktop/context-ledger-x1/.context-ledger/benchmarks/memory';

const TYPES = [
  // [label, named in WRITER_SYSTEM?, regex, which captured groups must appear in a record,
  //  and for line types whose groups are only a service or company name, words of which the record must hold one]
  ['production setting changes (latest)', 'named', /^(?:set|changed|bumped|moved|switched) the (\w+) (port|timeout|cache size|batch size|rate limit) in production to (\d+)$/, [1, 3]],
  ['staging settings (scope, mostly filler)', 'named', /^set the (\w+) (port|timeout|cache size|batch size|rate limit) in staging to (\d+)$/, [1, 3]],
  ['tickets filed (identifier)', 'named', /^filed ([A-Z]{3}-\d{5}): (.+)$/, [1]],
  ['vendor contacts (two-hop)', 'named', /^(.+?) (account manager|support lead|sales engineer): (.+)$/, [3]],
  ['benchmark latency (not named)', 'not named', /^benchmarked (\w+): p95 latency (\d+) ms, within budget$/, [1, 2]],
  ['memory peak in load test (not named)', 'not named', /^(\w+) memory use peaked at (\d+) MB during the load test$/, [1, 2]],
  ['overnight error count (not named)', 'not named', /^looked at the (\w+) logs for the (\d+) errors reported overnight, all from one client$/, [1, 2]],
  ['person out tomorrow (not named)', 'not named', /^standup: nothing blocking on (\w+), (.+) is out tomorrow$/, [2], ['out', 'away', 'absent', 'leave', 'tomorrow']],
  ['meeting moved (not named)', 'not named', /^call with (.+) moved to next week, agenda unchanged$/, [1], ['call', 'meeting']],
  ['dry run needed before Thursday (not named)', 'not named', /^the (\w+) migration script needs a dry run before Thursday$/, [1], ['dry']],
  ['temporary cluster test moves (not named)', 'not named', /^moved (\w+) to the (\w+) cluster for a test, then back$/, [1, 2], ['test']],
];

const norm = s => String(s).toLowerCase();
const out = {};
for (const f of readdirSync(DIR).filter(f => f.endsWith('.json'))) {
  const [writer, , seed, tokens] = f.replace('.json', '').split('-');
  const ctx = makeContext2(Number(seed), Number(tokens));
  const memory = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));
  const recs = memory.records.map(r => { const { source, ...rest } = r; return new Set(norm(JSON.stringify(rest)).match(/[\p{L}\p{N}]+/gu) ?? []); });
  for (const [label, named, re, groups, must] of TYPES) {
    // Settings: only the last value per service and setting counts (earlier ones are superseded).
    const last = new Map();
    for (const l of ctx.lines) {
      const m = l.text.match(re);
      if (!m) continue;
      const key = /settings|setting changes/.test(label) ? m[1] + '|' + m[2] : groups.map(g => m[g]).join('|');
      last.set(key, m);
    }
    for (const m of last.values()) {
      const toks = g => norm(m[g]).match(/[\p{L}\p{N}]+/gu) ?? [];
      const hit = recs.some(r => groups.every(g => toks(g).every(t => r.has(t))) && (!must || must.some(w => r.has(w))));
      const o = (out[label] ??= { named, astra: [0, 0], fable: [0, 0] });
      o[writer][0] += hit ? 1 : 0; o[writer][1] += 1;
    }
  }
}
for (const [label, o] of Object.entries(out)) {
  const pct = ([h, n]) => n ? `${(100 * h / n).toFixed(0)}% of ${n}` : '-';
  console.log(`${label.padEnd(46)} ${o.named.padEnd(10)} astra ${pct(o.astra).padEnd(12)} fable ${pct(o.fable)}`);
}
