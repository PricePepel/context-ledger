// X1 v2: the shared project memory (docs/evals/X1.md, "X1 v2: the shared-memory arm").
// The sending model reads the whole log once and writes one JSON record per fact; the
// memory is stored per context and reused by every receiver arm. A receiver sees the
// index (entities and their attributes, no values), asks queries, and gets the best
// matching records. Every access is text: this is a shared notebook, not a latent link.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jsonLine } from './safe.mjs';
import { bm25 } from './select.mjs';

export const STATUSES = ['current', 'superseded', 'proposed', 'open', 'closed', 'failed', 'verified', 'claimed'];

export const WRITER_SYSTEM = 'You keep the shared project memory that the next agent will query instead of reading your ' +
  'work log. Read the log in the message and write the memory as JSON lines, one fact per line and nothing else: ' +
  '{"entity": ..., "attribute": ..., "value": ..., "scope": "production" | "staging" | "none", "status": ' +
  STATUSES.map(s => `"${s}"`).join(' | ') + ', "history": [earlier values in order], "source": ["L12", ...]}. ' +
  'Record the state after every change: the value in force now is "current" and its earlier values go in history; a ' +
  'rollback means the previous value; a suggestion nobody adopted is "proposed". Record limits and freezes and whether ' +
  'they were lifted, decisions with their reasons, fixes that failed and fixes being tried, release blockers as open or ' +
  'closed, migrated and pending parts, claimed versus verified fixes, disagreements and how they were settled, vendors ' +
  'and their contacts, ticket identifiers with what they are about, cluster membership, and what happened around ' +
  'outages. Copy names, values and identifiers exactly. Skip chatter. Do not run any command or tool.';

/** Records from the writer's reply: JSON lines, tolerant of code fences and blank lines. */
export function parseMemory(text) {
  const records = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim().replace(/,$/, '');
    if (!trimmed.startsWith('{')) continue;
    try {
      const r = JSON.parse(trimmed);
      if (r && typeof r === 'object' && r.entity !== undefined && r.attribute !== undefined) records.push(r);
    } catch { /* a broken line is dropped, and counted by the caller */ }
  }
  return records;
}

/** One record as the receiver reads it. */
export function renderRecord(r, index) {
  const history = Array.isArray(r.history) && r.history.length ? ` | earlier: ${r.history.map(String).join(' -> ')}` : '';
  const source = Array.isArray(r.source) && r.source.length ? ` | ${r.source.join(',')}` : '';
  return `M${index + 1} ${r.entity} | ${r.attribute} | ${r.value === null || r.value === undefined ? '' : (typeof r.value === 'string' ? r.value : JSON.stringify(r.value))}` +
    ` | ${r.scope ?? 'none'} | ${r.status ?? 'current'}${history}${source}`;
}

/** The index: each entity with its attributes, without values. */
export function memoryIndex(records) {
  const by = new Map();
  for (const r of records) {
    const key = String(r.entity);
    if (!by.has(key)) by.set(key, new Set());
    by.get(key).add(String(r.attribute));
  }
  return [...by.entries()].map(([e, attrs]) => `${e}: ${[...attrs].join('; ')}`).join('\n');
}

/** The best-matching records for some queries, round robin over queries, in memory order. */
export function searchMemory(records, queries, limit = 40) {
  const texts = records.map((r, i) => renderRecord(r, i));
  const ranked = queries.map(q => bm25(texts, q).map((score, index) => ({ score, index }))
    .filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.index - b.index));
  const keep = new Set();
  for (let depth = 0; keep.size < limit && ranked.some(list => depth < list.length); depth += 1) {
    for (const list of ranked) if (depth < list.length && keep.size < limit) keep.add(list[depth].index);
  }
  return [...keep].sort((a, b) => a - b).map(i => texts[i]);
}

/** Fewer distinct usable records than this is a failed build (an error, a refusal, a cut-off reply). */
export const MIN_RECORDS = 20;

/** Distinct records with an entity, an attribute and a value. */
export function usableRecords(records) {
  if (!Array.isArray(records)) return 0;
  const keys = records.filter(r => r && r.entity && r.attribute && r.value !== undefined && r.value !== null && r.value !== '')
    .map(r => JSON.stringify([r.entity, r.attribute, r.value, r.scope ?? null, r.status ?? null]));
  return new Set(keys).size;
}

export const memoryKey = (writer, contextId) => `${writer}-${contextId}`;

/** The stored memory of one context by one writer, or null; a stored memory too small to be one is ignored. */
export function loadMemory(dir, writer, contextId) {
  const path = join(dir, 'memory', `${memoryKey(writer, contextId)}.json`);
  if (!existsSync(path)) return null;
  const memory = JSON.parse(readFileSync(path, 'utf8'));
  return usableRecords(memory?.records) >= MIN_RECORDS ? memory : null;
}

/** Every stored memory in a folder, with its key and build cost (for the spend cap on resume). */
export function savedMemories(dir) {
  const folder = join(dir, 'memory');
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter(f => f.endsWith('.json')).map(f => {
    const memory = JSON.parse(readFileSync(join(folder, f), 'utf8'));
    return { key: f.slice(0, -'.json'.length), buildCost: memory.buildCost ?? 0 };
  });
}

export function saveMemory(dir, writer, contextId, memory) {
  if (usableRecords(memory?.records) < MIN_RECORDS) {
    throw new Error(`refusing to save a memory of ${usableRecords(memory?.records)} usable records`);
  }
  mkdirSync(join(dir, 'memory'), { recursive: true });
  writeFileSync(join(dir, 'memory', `${writer}-${contextId}.json`), jsonLine(memory));
}
