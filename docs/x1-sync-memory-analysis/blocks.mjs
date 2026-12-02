// The "entity blocks" text of a memory: the entity name once, then one line per fact.
// One renderer for both users, so the text whose tokens formats.mjs counts is the text
// formats_reader.mjs sends to the reader.
//
//   ## profile
//   - port: 4305 (production) [was 8839 -> 3431] {L115,L313}
//
// Scope and status are written only when they are not "none" and "current"; earlier values follow "was";
// the cited log lines are in braces and are left out when withSources is false.
const text = v => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));

export function entityBlocks(records, withSources = true) {
  const by = new Map();
  for (const r of records) {
    const entity = String(r.entity);
    (by.get(entity) ?? by.set(entity, []).get(entity)).push(r);
  }
  return [...by].map(([entity, list]) => `## ${entity}\n` + list.map(r => {
    const tags = [(r.scope ?? 'none') === 'none' ? '' : r.scope, (r.status ?? 'current') === 'current' ? '' : r.status].filter(Boolean).join(', ');
    const was = Array.isArray(r.history) && r.history.length ? ` [was ${r.history.map(text).join(' -> ')}]` : '';
    const src = withSources && Array.isArray(r.source) && r.source.length ? ` {${r.source.join(',')}}` : '';
    return `- ${r.attribute}: ${text(r.value)}${tags ? ` (${tags})` : ''}${was}${src}`;
  }).join('\n')).join('\n');
}
