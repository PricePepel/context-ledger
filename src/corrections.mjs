// Card F1: find the person's own corrections in imported sessions, sort them into the
// kinds in rules/correction-kinds.json, and report the kinds that come back in two or
// more sessions with a suggested home. Pure functions: the command reads the store.
import { readFile } from 'node:fs/promises';
import { terminalLine } from './text.mjs';

export const catalogueUrl = new URL('../rules/correction-kinds.json', import.meta.url);

export const homes = {
  check: 'a scripts/check.mjs rule',
  agents: 'AGENTS.md',
  skill: 'a skill',
  rule: 'an always-on rule',
};

const signalWindow = 300;
const longestCorrection = 800;
const excerptLength = 100;
const citationsShown = 5;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Combining marks continue a word, so they count as part of it (Codex round 1).
const word = '[\\p{L}\\p{M}\\p{N}_]';
// Whole words: the phrase is neither preceded nor followed by a letter, mark, digit or underscore.
const anywhere = (phrase, flags = 'iu') => new RegExp(`(?<!${word})${escapeRegExp(phrase)}(?!${word})`, flags);
// The leading space is a named group, so where the phrase itself starts can be measured.
const atStart = phrase => new RegExp(`^(?<lead>\\s*)${escapeRegExp(phrase)}(?!${word})`, 'giu');
const curlyApostrophes = new RegExp(`[${String.fromCodePoint(0x2018, 0x2019)}]`, 'gu');
// One code point for one, so positions in the text keep their meaning.
const straightApostrophes = text => text.replace(curlyApostrophes, "'");
const codePoints = text => [...text].length;

const stringList = (value, name) => {
  if (!Array.isArray(value) || value.length === 0 || !value.every(item => typeof item === 'string' && item.trim() !== '')) {
    throw new Error(`Correction catalogue: ${name} must be a non-empty list of non-empty strings.`);
  }
  return value.map(item => straightApostrophes(item.trim()));
};

/** Checks a parsed catalogue and returns it with its phrases compiled, or throws naming the first problem. */
export function checkCatalogue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Correction catalogue: must be a JSON object.');
  const signals = value.signals;
  if (!signals || typeof signals !== 'object') throw new Error('Correction catalogue: signals must have start and anywhere lists.');
  const start = stringList(signals.start, 'signals.start');
  const everywhere = stringList(signals.anywhere, 'signals.anywhere');
  // Optional: phrases that only look like a correction ("i don't", "no thanks"), blanked before the signal test.
  const exceptions = signals.exceptions === undefined ? [] : stringList(signals.exceptions, 'signals.exceptions');
  if (!Array.isArray(value.kinds) || value.kinds.length === 0) throw new Error('Correction catalogue: kinds must be a non-empty list.');
  const seen = new Set();
  const kinds = value.kinds.map((kind, index) => {
    const where = `kinds[${index}]`;
    if (!kind || typeof kind !== 'object' || Array.isArray(kind)) throw new Error(`Correction catalogue: ${where} must be an object.`);
    if (typeof kind.id !== 'string' || !slug.test(kind.id)) throw new Error(`Correction catalogue: ${where}.id must be a slug.`);
    if (seen.has(kind.id)) throw new Error(`Correction catalogue: kind ${kind.id} appears twice.`);
    seen.add(kind.id);
    if (typeof kind.label !== 'string' || kind.label.trim() === '') throw new Error(`Correction catalogue: ${kind.id} needs a label.`);
    // A string, not anything that converts to one: ["check"] would pass Object.hasOwn (Codex round 1).
    if (typeof kind.home !== 'string' || !Object.hasOwn(homes, kind.home)) {
      throw new Error(`Correction catalogue: ${kind.id} home must be check, agents, skill or rule.`);
    }
    const terms = stringList(kind.terms, `${kind.id}.terms`);
    return { id: kind.id, label: kind.label, home: kind.home, patterns: terms.map(term => anywhere(term)) };
  });
  return {
    signals: [...start.map(atStart), ...everywhere.map(phrase => anywhere(phrase, 'giu'))],
    exceptions: exceptions.map(phrase => anywhere(phrase, 'giu')),
    kinds,
  };
}

export async function loadCatalogue(url = catalogueUrl) {
  let text;
  try {
    text = await readFile(url, 'utf8');
  } catch {
    throw new Error('Cannot read the correction catalogue (rules/correction-kinds.json).');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Correction catalogue: rules/correction-kinds.json is not valid JSON.');
  }
  return checkCatalogue(parsed);
}

// True when some match of a signal starts within the first signalWindow code points.
function startsInWindow(text, pattern) {
  for (const match of text.matchAll(pattern)) {
    const at = match.index + (match.groups?.lead?.length ?? 0);
    if (codePoints(text.slice(0, at)) < signalWindow) return true;
  }
  return false;
}

/** The kind ID of a correction, null when it is not sorted, or undefined when the message is not a correction. */
export function classify(message, previous, catalogue) {
  if (message?.role !== 'user' || previous?.role !== 'assistant' || typeof message.text !== 'string') return undefined;
  // Both limits count code points of the message as stored; only the wrapper test trims (Codex round 1).
  if (message.text.trim().startsWith('<') || codePoints(message.text) > longestCorrection) return undefined;
  const plain = straightApostrophes(message.text);
  // Exceptions are blanked over the whole text, each by as many spaces as it had code points, so
  // no word is cut before it is matched and positions still count from the start (Codex round 1).
  const masked = catalogue.exceptions.reduce((text, pattern) => text.replace(pattern, found => ' '.repeat(codePoints(found))), plain);
  if (!catalogue.signals.some(pattern => startsInWindow(masked, pattern))) return undefined;
  const kind = catalogue.kinds.find(entry => entry.patterns.some(pattern => pattern.test(plain)));
  return kind ? kind.id : null;
}

const excerptOf = text => [...text.trim()].slice(0, excerptLength).join('');

/** Sessions newest first, each { id, messages }; returns the counts and every kind found. */
export function findCorrections(sessions, catalogue) {
  const found = new Map(catalogue.kinds.map(kind => [kind.id, { kind, citations: [], sessions: new Set() }]));
  let corrections = 0;
  let unsorted = 0;
  for (const session of sessions) {
    const messages = session.messages ?? [];
    messages.forEach((message, index) => {
      const kind = classify(message, messages[index - 1], catalogue);
      if (kind === undefined) return;
      corrections += 1;
      if (kind === null) {
        unsorted += 1;
        return;
      }
      const entry = found.get(kind);
      entry.sessions.add(session.id);
      entry.citations.push({ sessionId: session.id, key: message.key ?? null, line: message.line, excerpt: excerptOf(message.text) });
    });
  }
  const kinds = [...found.values()]
    .filter(entry => entry.citations.length > 0)
    .map(({ kind, citations, sessions: ids }) => ({
      id: kind.id, label: kind.label, home: kind.home, repeated: ids.size >= 2,
      corrections: citations.length, sessions: ids.size, citations,
    }))
    .sort((a, b) => b.sessions - a.sessions || b.corrections - a.corrections || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { sessions: sessions.length, corrections, unsorted, kinds };
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The terminal report: repeated kinds with their citations, every stored value escaped. */
export function correctionsReport(result) {
  if (result.sessions === 0) return 'corrections: no imported sessions';
  if (result.corrections === 0) return `corrections: none found in ${plural(result.sessions, 'session')}`;
  const lines = [`corrections: ${result.corrections} in ${plural(result.sessions, 'session')} (${result.unsorted} not sorted)`];
  const repeated = result.kinds.filter(kind => kind.repeated);
  if (repeated.length === 0) lines.push('No kind came back in a second session yet.');
  for (const kind of repeated) {
    lines.push('', `${kind.id}: ${terminalLine(kind.label)}. ${plural(kind.corrections, 'correction')} in ${plural(kind.sessions, 'session')}. Suggested home: ${homes[kind.home]}.`);
    for (const citation of kind.citations.slice(0, citationsShown)) {
      // Session IDs are hex on import, but a changed database could hold anything (Codex round 1, as in A1).
      lines.push(`  ${terminalLine(String(citation.sessionId).slice(0, 12))}  line ${citation.line}  ${terminalLine(citation.excerpt)}`);
    }
    if (kind.citations.length > citationsShown) lines.push(`  and ${kind.citations.length - citationsShown} more (use --json)`);
  }
  const once = result.kinds.length - repeated.length;
  lines.push('', `${plural(once, 'more kind')} seen in one session only`);
  return lines.join('\n');
}
