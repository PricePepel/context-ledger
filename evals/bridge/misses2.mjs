// X1 v2: why search loses answers. Replays the searches of the `memory`, `pull` and `oracle`
// arms offline (no model call) from the saved queries and memories, and puts every wrong
// checklist item into one bucket:
//   not-asked     no query named the item's subject, so the evidence was never fetched
//   not-returned  a query named the subject, but the evidence did not make the cut
//   fragment      the evidence was returned, and the answer was still wrong
//   unclear       the item has no single evidence line to check (yes/no, counts)
// Usage: node evals/bridge/misses2.mjs [rows file]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerLines } from './diagnose2.mjs';
import { parseReply } from './grade.mjs';
import { canon, gradeOne } from './grade2.mjs';
import { SERVICES, makeContext2, renderLog2 } from './items2.mjs';
import { loadMemory, renderRecord, searchMemory } from './memory.mjs';
import { DIR } from './run.mjs';
import { countedRows } from './run2.mjs';
import { select } from './select.mjs';

const words = text => new Set(canon(text).split(' ').filter(Boolean));

/** The item's subject: the service, cluster, dataset, component or project its lexical twin names. */
export function subject(q, context) {
  const lex = q.lexical;
  const svc = Object.keys(SERVICES).find(s => new RegExp(`\\b${s}\\b`).test(lex));
  const named = lex.match(/the (\w+) (?:cluster|dataset)/)?.[1] ?? lex.match(/vendor of the ([\w ]+)\?/)?.[1] ?? (lex.includes(context.project) ? context.project : null);
  const bug = q.kind === 'identifier' || q.kind === 'verified' ? lex.split(': ')[1]?.replace(/\?$/, '') : null;
  return { service: svc ?? null, role: svc ? SERVICES[svc] : null, other: named, bug };
}

function asked(queries, subj) {
  const qs = queries.map(q => canon(q));
  const hit = term => term && qs.some(q => canon(term).split(' ').every(t => q.split(' ').includes(t)));
  if (subj.bug) return qs.some(q => canon(subj.bug).split(' ').filter(t => t.length > 3).some(t => q.split(' ').includes(t)));
  return hit(subj.service) || hit(subj.role?.replace(/^the /, '')) || hit(subj.other);
}

function evidenceIn(texts, q) {
  const all = new Set(texts.flatMap(t => [...words(t)]));
  const has = v => canon(v).split(' ').every(t => all.has(t));
  if (q.grade.type === 'value' || q.grade.type === 'reason') return has(q.grade.answer);
  if (q.grade.type === 'set') return q.grade.answer.every(has);
  return null;
}

export function analyse(rows, dir) {
  const out = {};
  const bump = (arm, kind, bucket) => {
    const a = (out[arm] ??= { items: 0, wrong: 0, buckets: {}, byKind: {} });
    a.buckets[bucket] = (a.buckets[bucket] ?? 0) + 1;
    const k = (a.byKind[kind] ??= {});
    k[bucket] = (k[bucket] ?? 0) + 1;
  };
  for (const row of rows.filter(r => ['memory', 'pull', 'oracle'].includes(r.arm))) {
    const context = makeContext2(row.seed, row.tokens);
    const reply = parseReply(row.reply) ?? {};
    let texts;
    const queries = row.queries ?? context.questions.map(q => q.question);
    if (row.arm === 'memory') {
      const memory = loadMemory(dir, row.sender, context.id);
      if (!memory) continue;
      texts = searchMemory(memory.records, queries.length ? queries : [context.task], 40);
    } else {
      const keep = select(context.lines, queries.length ? queries : [context.task], 0.10);
      texts = renderLog2(context, keep).split('\n');
    }
    for (const q of context.questions) {
      if (q.kind === 'unknown') continue;
      const a = (out[row.arm] ??= { items: 0, wrong: 0, buckets: {}, byKind: {} });
      a.items += 1;
      if (gradeOne(q.grade, reply[q.id]) === 1) continue;
      a.wrong += 1;
      const evidence = evidenceIn(texts, q);
      const askedFor = row.arm === 'oracle' ? true : asked(queries, subject(q, context));
      const bucket = evidence === true ? 'fragment' : evidence === null ? (askedFor ? 'unclear' : 'not-asked')
        : askedFor ? 'not-returned' : 'not-asked';
      bump(row.arm, q.kind, bucket);
    }
  }
  return out;
}

/** Whether the memory's records carry the service roles the checklist uses. */
export function rolesInMemory(dir, rows) {
  const seen = new Set();
  let withRoles = 0;
  let total = 0;
  for (const r of rows.filter(x => x.arm === 'memory')) {
    if (seen.has(r.context)) continue;
    seen.add(r.context);
    const m = loadMemory(dir, r.sender, r.context);
    if (!m) continue;
    total += 1;
    const text = m.records.map((x, i) => renderRecord(x, i)).join('\n');
    const roles = Object.values(SERVICES).filter(role => text.includes(role.replace(/^the /, ''))).length;
    if (roles >= 10) withRoles += 1;
  }
  return { memories: total, withMostRoles: withRoles };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const path = process.argv[2] ?? join(DIR, 'bridge2-test-rows.jsonl');
  const rows = countedRows(readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l)));
  console.log(JSON.stringify({ misses: analyse(rows, DIR), roles: rolesInMemory(DIR, rows) }, null, 1));
}
