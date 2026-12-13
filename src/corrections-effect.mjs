// Card F4: did a correction stop coming back after its fix landed? The person records each
// fix in rules/correction-routes.json with the newest session ID at that moment; sessions
// imported after it count as after. Import order is the only order the ledger keeps (no
// session or message time, no tool calls), and the report says so. Aggregate numbers only.
import { readFile } from 'node:fs/promises';
import { sessionId } from './corrections-draft.mjs';
import { homes } from './corrections.mjs';
import { terminalLine } from './text.mjs';

export const routesUrl = new URL('../rules/correction-routes.json', import.meta.url);
// How messages name the routes file: the shipped one by its repository path, a custom one
// (--routes) only as "the routes file", so a path from the command line is never echoed.
export const shippedRoutes = 'rules/correction-routes.json';
export const customRoutes = 'the routes file';
const enoughAfter = 5;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

// A real calendar date: 2026-02-30 is refused (it would roll over to March).
function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Checks the routes file's text against the catalogue's kind IDs; returns the routes or throws
 * naming the first problem. name is how messages call the file (shippedRoutes or customRoutes).
 * One route per kind: a kind's route is replaced, not added to, when a later fix lands.
 */
export function checkRoutes(text, kinds, name = shippedRoutes) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Correction routes: ${name} is not valid JSON.`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.routes)) {
    throw new Error(`Correction routes: ${name} must be a JSON object with a routes list.`);
  }
  const seen = new Set();
  return value.routes.map((entry, index) => {
    const where = `Correction routes: routes[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${where} must be an object.`);
    // The kind is named only when it is a slug, so the message cannot carry odd text.
    if (typeof entry.kind !== 'string' || !kinds.has(entry.kind)) {
      throw new Error(`${where}.kind ${typeof entry.kind === 'string' && slug.test(entry.kind) ? `${entry.kind} ` : ''}is not a kind in rules/correction-kinds.json.`);
    }
    if (typeof entry.home !== 'string' || !Object.hasOwn(homes, entry.home)) throw new Error(`${where}.home must be check, agents, skill or rule.`);
    if (!isDate(entry.landed)) throw new Error(`${where}.landed must be a date (YYYY-MM-DD).`);
    if (typeof entry.after !== 'string' || !sessionId.test(entry.after)) throw new Error(`${where}.after must be a session ID (letters, digits and hyphens).`);
    if (seen.has(entry.kind)) throw new Error(`${where} repeats the kind ${entry.kind}; keep one route per kind.`);
    seen.add(entry.kind);
    return { kind: entry.kind, home: entry.home, landed: entry.landed, after: entry.after };
  });
}

export async function loadRoutes(kinds, url = routesUrl, name = url === routesUrl ? shippedRoutes : customRoutes) {
  let text;
  try {
    text = await readFile(url, 'utf8');
  } catch {
    throw new Error('Cannot read the correction routes file.');
  }
  return checkRoutes(text, kinds, name);
}

/**
 * Per route: of the sessions before the fix (the marker and older imports) and after it
 * (newer imports), how many had at least one correction of the kind. order is every session
 * ID in the ledger, newest import first, from the same store.list read the scan walked
 * (scanLedger), so a marker outside the scan (another project, a parcel) is still found;
 * counted is the IDs that were scanned, and only those are counted. result is
 * findCorrections's result. Every effect has the same keys; before, after and tooEarly are
 * null when the marker is missing.
 */
export function effectOf(order, result, routes, counted = new Set(order)) {
  const position = new Map(order.map((id, index) => [id, index]));
  const sessionsWith = new Map(result.kinds.map(kind => [kind.id, new Set(kind.citations.map(citation => citation.sessionId))]));
  return routes.map(({ kind, home, landed, after }) => {
    const marker = position.get(after);
    if (marker === undefined) return { kind, home, landed, marker: after, before: null, after: null, tooEarly: null, missing: true };
    const found = sessionsWith.get(kind) ?? new Set();
    const count = ids => {
      const scanned = ids.filter(id => counted.has(id));
      return { sessions: scanned.length, with: scanned.filter(id => found.has(id)).length };
    };
    const later = count(order.slice(0, marker));
    return { kind, home, landed, marker: after, before: count(order.slice(marker)), after: later, tooEarly: later.sessions < enoughAfter, missing: false };
  });
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const rate = ({ sessions, with: hits }) => `${hits} of ${plural(sessions, 'session')} (${sessions ? `${Math.round((hits / sessions) * 100)}%` : 'none'})`;

/**
 * The terminal report, every line escaped; newest is the newest session ID, or undefined for an
 * empty ledger. An empty ledger with routes still lists them, each with its missing marker.
 * name is how the routes file is called (shippedRoutes or customRoutes).
 */
export function effectReport(effects, newest, name = shippedRoutes) {
  if (effects.length === 0) {
    return terminalLine(newest === undefined ? 'corrections: no imported sessions' : `corrections: no routes in ${name} yet. Newest session: ${newest}`);
  }
  const lines = effects.map(effect => {
    const head = `${effect.kind} (${effect.home}, landed ${effect.landed})`;
    if (effect.missing) return `${head}: its marker session ${effect.marker} is not in the ledger; set after to a session ID that is.`;
    const early = effect.tooEarly ? ` Too early to judge: fewer than ${enoughAfter} sessions after.` : '';
    return `${head}: before ${rate(effect.before)}, after ${rate(effect.after)}.${early}`;
  });
  lines.push('', 'Before and after follow import order, not when a session ran: a transcript imported late counts as after.');
  lines.push('A session deleted and imported again counts as newly imported; if the marker session was deleted, set after to a session that is in the ledger.');
  // The store completes a parcel's session in its row (R1), and keeps no import time, so this
  // cannot be told apart afterwards (Codex round 1 after merge).
  lines.push('A session first received in a parcel keeps the parcel\'s place: importing its full transcript later does not move it to after.');
  if (effects.some(effect => effect.home === 'skill')) lines.push('Whether sessions read the skill cannot be measured: the ledger keeps message text, not tool calls.');
  lines.push(newest === undefined ? 'Newest session: none; the ledger has no imported sessions.' : `Newest session: ${newest}`);
  return lines.map(text => terminalLine(text)).join('\n');
}
