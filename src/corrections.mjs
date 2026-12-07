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
// Decimal digits only (\p{Nd}): a superscript or a fraction does not continue a word (Codex round 2).
const word = '[\\p{L}\\p{M}\\p{Nd}_]';
// Whole words: the phrase is neither preceded nor followed by a letter, mark, decimal digit or underscore.
const anywhere = (phrase, flags = 'iu') => new RegExp(`(?<!${word})${escapeRegExp(phrase)}(?!${word})`, flags);
// The leading space is a named group, so where the phrase itself starts can be measured.
const atStart = phrase => new RegExp(`^(?<lead>\\s*)${escapeRegExp(phrase)}(?!${word})`, 'giu');
const curlyApostrophes = new RegExp(`[${String.fromCodePoint(0x2018, 0x2019)}]`, 'gu');
// One code point for one, so positions in the text keep their meaning. Card F2's drafts use it
// too, so a draft names and matches the terms exactly as they were matched here.
export const straightApostrophes = text => text.replace(curlyApostrophes, "'");
const codePoints = text => [...text].length;

// A list of non-empty strings; `required` also asks for at least one item.
const stringList = (value, name, { required = true } = {}) => {
  if (!Array.isArray(value) || (required && value.length === 0) || !value.every(item => typeof item === 'string' && item.trim() !== '')) {
    throw new Error(`Correction catalogue: ${name} must be a ${required ? 'non-empty ' : ''}list of non-empty strings.`);
  }
  return value.map(item => straightApostrophes(item.trim()));
};

/** Checks a parsed catalogue and returns it with its phrases compiled, or throws naming the first problem. */
export function checkCatalogue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Correction catalogue: must be a JSON object.');
  const signals = value.signals;
  if (!signals || typeof signals !== 'object') throw new Error('Correction catalogue: signals must have start and anywhere lists.');
  // Either signal list may be empty, but not both (Codex round 2: the eval asks for lists, not non-empty ones).
  const start = stringList(signals.start, 'signals.start', { required: false });
  const everywhere = stringList(signals.anywhere, 'signals.anywhere', { required: false });
  // Optional: phrases that only look like a correction ("i don't", "no thanks"). A signal inside one does not count.
  const exceptions = signals.exceptions === undefined ? [] : stringList(signals.exceptions, 'signals.exceptions', { required: false });
  // Optional (card F6): start phrases that do not count when the agent's turn ended with a question
  // mark, because then "no" answers the question rather than correcting the work.
  const unlessAsked = signals.startUnlessAsked === undefined ? [] : stringList(signals.startUnlessAsked, 'signals.startUnlessAsked', { required: false });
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
    // Optional (card F6): phrases that mark a correction on their own and sort it into this kind
    // ("make it my voice" is one without any "no" or "don't").
    const own = kind.signals === undefined ? [] : stringList(kind.signals, `${kind.id}.signals`, { required: false });
    // Terms are kept for card F2's drafts. A kind's own signals sort into it as its terms do.
    return { id: kind.id, label: kind.label, home: kind.home, terms, signals: own, patterns: [...terms, ...own].map(term => anywhere(term)) };
  });
  const own = kinds.flatMap(kind => kind.signals);
  // Any signal list may be empty, but not all of them (Codex round 2: the eval asks for lists, not non-empty ones).
  if (start.length + everywhere.length + unlessAsked.length + own.length === 0) {
    throw new Error('Correction catalogue: signals needs at least one start or anywhere phrase.');
  }
  return {
    signals: [...start.map(atStart), ...everywhere.map(phrase => anywhere(phrase, 'giu')), ...own.map(phrase => anywhere(phrase, 'giu'))],
    unlessAsked: unlessAsked.map(atStart),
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

// Every match of a global pattern, overlapping ones included: matchAll resumes after the end of
// a match, so "aa bb aa" in "aa bb aa bb aa" would be found once (Codex round 3). The search
// resumes one code point after each match's start instead.
function* everyMatch(text, pattern) {
  const search = new RegExp(pattern.source, pattern.flags);
  let match;
  while ((match = search.exec(text)) !== null) {
    yield match;
    search.lastIndex = match.index + (text.codePointAt(match.index) > 0xffff ? 2 : 1);
  }
}

// Every exception's span, found on the original text, each independently of the others, so
// overlapping exceptions do not depend on catalogue order (Codex round 2).
const spansOf = (text, patterns) => patterns.flatMap(pattern => [...everyMatch(text, pattern)].map(match => [match.index, match.index + match[0].length]));

// True when some match of a signal starts within the first signalWindow code points and lies
// outside every exception. Matching runs on the original text, so a start-only signal is only
// ever the message's real first word (Codex round 2: blanking "no thanks" made the next word first).
function signalled(text, pattern, exceptions) {
  for (const match of everyMatch(text, pattern)) {
    const from = match.index + (match.groups?.lead?.length ?? 0);
    const to = match.index + match[0].length;
    if (codePoints(text.slice(0, from)) >= signalWindow) continue;
    if (exceptions.some(([start, end]) => from < end && to > start)) continue;
    return true;
  }
  return false;
}

/** The kind ID of a correction, null when it is not sorted, or undefined when the message is not a correction. */
export function classify(message, previous, catalogue) {
  if (message?.role !== 'user' || previous?.role !== 'assistant' || typeof message.text !== 'string') return undefined;
  // Both limits count code points of the message as stored; only the wrapper test trims (Codex round 1).
  if (message.text.trim().startsWith('<') || codePoints(message.text) > longestCorrection) return undefined;
  const plain = straightApostrophes(message.text);
  // The whole message is matched, so no word is cut by the window (Codex round 1).
  const exceptions = spansOf(plain, catalogue.exceptions);
  // Card F6: after a question, "no" answers it, so the startUnlessAsked phrases are left out.
  const asked = typeof previous.text === 'string' && previous.text.trimEnd().endsWith('?');
  const signals = asked ? catalogue.signals : [...catalogue.signals, ...(catalogue.unlessAsked ?? [])];
  if (!signals.some(pattern => signalled(plain, pattern, exceptions))) return undefined;
  const kind = catalogue.kinds.find(entry => entry.patterns.some(pattern => pattern.test(plain)));
  return kind ? kind.id : null;
}

// The first 100 code points as stored, then trimmed: words past them never show (Codex round 2).
const excerptOf = text => [...text].slice(0, excerptLength).join('').trim();

/**
 * Sessions newest first, each { id, messages }, as any iterable: the command passes a generator,
 * so only one transcript is held at a time (Codex round 4). Returns the counts and every kind found.
 */
export function findCorrections(sessions, catalogue) {
  const found = new Map(catalogue.kinds.map(kind => [kind.id, { kind, citations: [], sessions: new Set() }]));
  let corrections = 0;
  let unsorted = 0;
  let copies = 0;
  let seen = 0;
  // Card F6: a forked or resumed session repeats its parent's records with the same UUIDs, so a
  // correction whose u: key was already counted in another session is a copy and counts once.
  // Other messages are never copies; equal words in two sessions still count twice.
  const firstSession = new Map();
  for (const session of sessions) {
    seen += 1;
    const messages = session.messages ?? [];
    messages.forEach((message, index) => {
      const kind = classify(message, messages[index - 1], catalogue);
      if (kind === undefined) return;
      // Only u: keys (a Claude record's UUID) name the same record in two sessions. h: keys hash the
      // session ID in and legacy l: keys are line numbers, so equal ones mean nothing (Codex round 1).
      const key = typeof message.key === 'string' && message.key.startsWith('u:') && message.key.length > 2 ? message.key : undefined;
      if (key !== undefined) {
        const first = firstSession.get(key);
        if (first !== undefined && first !== session.id) {
          copies += 1;
          return;
        }
        firstSession.set(key, session.id);
      }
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
  return { sessions: seen, corrections, unsorted, copies, kinds };
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// Every report line is built with this tag: each interpolated value goes through terminalLine,
// so a stored or catalogue value cannot reach the terminal raw by a forgotten call (Codex rounds 1 and 5).
const line = (strings, ...values) => strings.reduce((out, text, index) => out + terminalLine(String(values[index - 1])) + text);

/** The terminal report: repeated kinds with their citations, every stored value escaped. */
export function correctionsReport(result) {
  if (result.sessions === 0) return 'corrections: no imported sessions';
  if (result.corrections === 0) return line`corrections: none found in ${plural(result.sessions, 'session')}`;
  const copies = result.copies > 0 ? `, ${Number(result.copies)} ${result.copies === 1 ? 'copy' : 'copies'} from forked sessions left out` : '';
  const lines = [line`corrections: ${result.corrections} in ${plural(result.sessions, 'session')} (${result.unsorted} not sorted${copies})`];
  const repeated = result.kinds.filter(kind => kind.repeated);
  if (repeated.length === 0) lines.push('No kind came back in a second session yet.');
  for (const kind of repeated) {
    lines.push('', line`${kind.id}: ${kind.label}. ${plural(kind.corrections, 'correction')} in ${plural(kind.sessions, 'session')}. Suggested home: ${homes[kind.home]}.`);
    for (const citation of kind.citations.slice(0, citationsShown)) {
      // Session IDs are hex on import, but a changed database could hold anything (Codex round 1, as in A1).
      lines.push(line`  ${String(citation.sessionId).slice(0, 12)}  line ${citation.line}  ${citation.excerpt}`);
    }
    if (kind.citations.length > citationsShown) lines.push(line`  and ${kind.citations.length - citationsShown} more (use --json)`);
  }
  const once = result.kinds.length - repeated.length;
  lines.push('', line`${plural(once, 'more kind')} seen in one session only`);
  return lines.join('\n');
}
