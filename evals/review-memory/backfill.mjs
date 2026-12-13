// Card CR1, eval 4a: load the review rounds already written in docs/evals/<card>.md into a
// scratch ledger and count how many findings have a similar finding on another card. The
// parser is a heuristic over prose; it reports what it could not read rather than guessing.
//   node evals/review-memory/backfill.mjs --out <dir>
// Only aggregate counts are printed for the eval; the sample file it writes stays local.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../src/store.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const project = 'context-ledger';
const unknownCommit = '0000000';
// A round starts at a heading or a bold lead-in that says "round N".
const roundStart = /^(?:#{2,4}\s+(?<heading>.*\bround\s+(?<n1>\d+)\b.*)|\s*[-*]?\s*\*\*(?<bold>[^*\n]*\bround\s+(?<n2>\d+)\b[^*\n]*)\*\*(?<rest>.*))$/iu;
// A finding bullet or numbered item that names its severity: "- (medium) ...", "- **High:** ...",
// "- Medium: ...", "1. *(high)* ...", "20. *(medium, round 7)* ..." (D4's reviews, r5.2).
const findingLine = /^\s*(?:[-*]|\d+\.)\s+(?:\*?\((?<s1>high|medium|low)\b[^)]*\)\*?|\*\*(?<s2>high|medium|low)\b[^*]*\*\*:?|(?<s3>high|medium|low):)\s*(?<text>.+)$/iu;
const countWords = { no: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const countPattern = /\b(no|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\s+(high|medium|low)s?\b/giu;

// Clauses that say a reviewer did not review ("Codex was at its usage limit") do not name it.
const reviewerOf = whole => {
  const kept = whole.split(/[.;,:]\s/u).filter(sentence => !/usage limit|could not|couldn't|unavailable/iu.test(sentence)).join(' ');
  return reviewerIn(kept || whole);
};
const reviewerIn = text => (/codex/iu.test(text) ? 'codex' : /sonnet/iu.test(text) ? 'claude-sonnet' : /opus/iu.test(text) ? 'claude-opus'
  : /claude|subagent/iu.test(text) ? 'claude' : /human|ruslan/iu.test(text) ? 'human' : 'unknown');
const firstSentence = text => {
  const plain = text.replace(/[`*_]/gu, '').replace(/\s+/gu, ' ').trim();
  const cut = plain.search(/[.;:](?:\s|$)/u);
  const sentence = (cut > 20 ? plain.slice(0, cut) : plain).trim();
  return [...sentence].length > 200 ? [...sentence].slice(0, 197).join('') + '...' : sentence;
};
const clip = (text, max) => ([...text].length > max ? [...text].slice(0, max - 3).join('') + '...' : text);
const clean = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, character => (character === '\n' || character === '\t' ? character : ' '));

const reviewWords = /review|codex|claude|subagent|opus|sonnet|fable/iu;
const cells = row => row.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map(cell => cell.trim());
// "after round 1", "of round 3", "from D4 review round 12": the round named is another one,
// referred to, not declared here.
const referenceBefore = /\b(?:after|before|from|since|until|during|following|of|in)\s+(?:the\s+)?(?:[\p{L}\p{N}-]+\s+){0,2}$/iu;
// Clauses that refer to a review rather than hold one: "after the Codex review and before running it".
const referenceClause = /\b(?:after|before|from|since|until|during|following)\b[^,;()]*/giu;
const namesReview = text => reviewWords.test(text.replace(referenceClause, ' '));
// A heading for a review that has no round number of its own ("Codex review of round 3", "Main
// merged and Codex review 4"). It counts as a round once a finding line follows it (r5.2).
// Inside such a review: "A second Codex round found ...", the series' next rounds in prose.
const ordinals = ['second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const ordinalRound = new RegExp(`^\\s*An?\\s+(${ordinals.join('|')})\\s+(?:[\\p{L}-]+\\s+){0,2}round\\b`, 'iu');
const reviewSection = text => /\breview\b/iu.test(text.replace(referenceClause, ' ')) && !/\breview pending\b/iu.test(text);

/**
 * The review round a heading or bold lead-in declares, or null. A review round is declared by
 * its own words ("H17 review, round 1", "Codex, round 2", "Round 3 (Sonnet, of abc1234)"), or
 * by a bare "Round N" under a review heading (context, the nearest one, or null). A round that
 * is only referred to ("Codex review of round 3", "after round 1") or that sits under an
 * experiment heading is not one (Codex CR1 round 4, r4.2).
 */
export function roundDeclaration(text, context) {
  for (const match of text.matchAll(/\bround\s+(\d+)\b/giu)) {
    const before = text.slice(0, match.index);
    if (referenceBefore.test(before)) continue;
    const ownReviewer = reviewerOf(text.split(';')[0]);
    if (namesReview(text)) return { round: Number(match[1]), reviewer: ownReviewer === 'unknown' && context ? reviewerOf(context) : ownReviewer };
    if (context && !before.replace(/[\s\-—–:]/gu, '')) return { round: Number(match[1]), reviewer: ownReviewer === 'unknown' ? reviewerOf(context) : ownReviewer };
    return null;
  }
  return null;
}

/**
 * The rounds of one evals file: { round, reviewer, commit, findings: [{severity, text}], counts, counted }.
 * Rounds come from headings, bold lead-ins and, under a review heading, table rows with a Round
 * column and High, Medium and Low columns (A0's review table, r3.1). Heading levels are kept, so
 * only a true parent heading (a lower level) gives a heading its review context (r4.2).
 */
export function parseRounds(markdown) {
  const rounds = [];
  let current = null;
  let table = null;
  // The latest line of the section that names a review, or the reviewer of its last declared
  // round: context for a bare "Round N" lead-in after a prose "Review." line or a series.
  let lead = null;
  // A review heading with no round number, waiting for its first finding line.
  let pending = null;
  const headings = [];
  const reviewContext = list => [...list].reverse().find(entry => namesReview(entry.text))?.text ?? null;
  for (const raw of markdown.replace(/\r\n/gu, '\n').split('\n')) {
    const heading = /^(#{1,6})\s+(.*)$/u.exec(raw);
    if (heading) {
      const level = heading[1].length;
      while (headings.length && headings.at(-1).level >= level) headings.pop();
      const start = level >= 2 && level <= 4 ? roundStart.exec(raw) : null;
      const declared = start ? roundDeclaration(start.groups.heading, reviewContext(headings)) : null;
      headings.push({ level, text: heading[2] });
      table = null;
      lead = null;
      current = declared ? { ...declared, commit: /\b([a-f0-9]{7,40})\b/u.exec(heading[2])?.[1] ?? null, findings: [],
        counts: { high: 0, medium: 0, low: 0 }, counted: false } : null;
      if (current) rounds.push(current);
      // Its number is the review's own ("review 4"), never the experiment round it reviews.
      pending = !declared && reviewSection(heading[2]) ? { number: Number(/\breview\s+(\d+)\b/iu.exec(heading[2])?.[1] ?? 0),
        reviewer: reviewerOf(heading[2]) === 'unknown' ? reviewerOf(reviewContext(headings.slice(0, -1)) ?? '') : reviewerOf(heading[2]),
        commit: /\b([a-f0-9]{7,40})\b/u.exec(heading[2])?.[1] ?? null } : null;
      continue;
    }
    const start = roundStart.exec(raw);
    if (start && !findingLine.test(raw)) {
      // A bold lead-in declares a round by its bold words and a parenthesis right after them.
      const aside = /^\s*(\([^)]*\))/u.exec(start.groups.rest ?? '')?.[1] ?? '';
      const declared = roundDeclaration(`${start.groups.bold} ${aside}`, lead ?? reviewContext(headings));
      if (declared) {
        pending = null;
        if (declared.reviewer !== 'unknown') lead = declared.reviewer;
        current = { ...declared, commit: /\b([a-f0-9]{7,40})\b/u.exec(`${start.groups.bold}${start.groups.rest ?? ''}`)?.[1] ?? null,
          findings: [], counts: { high: 0, medium: 0, low: 0 }, counted: false };
        rounds.push(current);
        table = null;
        // A bold lead-in often carries the counts on the same line.
        if (start.groups.rest) countInto(current, start.groups.rest);
        continue;
      }
    }
    const section = headings.at(-1)?.text ?? '';
    if (namesReview(section) && /^\s*\|/u.test(raw)) {
      const row = cells(raw);
      if (!table) {
        const names = row.map(cell => cell.toLowerCase());
        const at = name => names.findIndex(cell => cell.startsWith(name));
        table = { round: at('round'), high: at('high'), medium: at('medium'), low: at('low'), commit: names.findIndex(cell => cell.includes('commit')) };
        if (table.round < 0 || table.high < 0 || table.medium < 0 || table.low < 0) table = { skip: true };
        continue;
      }
      if (table.skip || row.every(cell => /^:?-+:?$/u.test(cell))) continue;
      const number = /\d+/u.exec(row[table.round] ?? '');
      if (!number) continue;
      const count = index => Number(/\d+/u.exec(row[index] ?? '')?.[0] ?? 0);
      rounds.push({ round: Number(number[0]), reviewer: reviewerOf(reviewWords.test(row[table.round]) ? row[table.round] : section),
        commit: table.commit >= 0 ? /\b([a-f0-9]{7,40})\b/u.exec(row[table.commit] ?? '')?.[1] ?? null : null,
        findings: [], counts: { high: count(table.high), medium: count(table.medium), low: count(table.low) }, counted: true });
      current = null;
      continue;
    }
    table = null;
    if (raw.trim() && !/^\s*(?:[-*]|\d+\.)\s/u.test(raw) && namesReview(raw)) lead = raw;
    const finding = findingLine.exec(raw);
    const ordinal = current?.series ? ordinalRound.exec(raw) : null;
    if (ordinal) {
      current = { round: current.series + ordinals.indexOf(ordinal[1].toLowerCase()) + 1, reviewer: current.reviewer, series: current.series,
        commit: /\b([a-f0-9]{7,40})\b/u.exec(raw)?.[1] ?? null, findings: [], counts: { high: 0, medium: 0, low: 0 }, counted: false };
      rounds.push(current);
      countInto(current, raw);
      continue;
    }
    if (!current && pending && finding) {
      const number = pending.number || rounds.length + 1;
      current = { round: number, reviewer: pending.reviewer, commit: pending.commit, series: number, findings: [],
        counts: { high: 0, medium: 0, low: 0 }, counted: false };
      rounds.push(current);
      pending = null;
    }
    if (!current) continue;
    // "20. *(medium, round 7)* ..." inside a review series names the series' round it belongs to (r6.2).
    const annotated = finding && current.series ? /^\s*\d+\.\s+\*?\([^)]*\bround\s+(\d+)\b/iu.exec(raw) : null;
    if (annotated && current.series + Number(annotated[1]) - 1 !== current.round) {
      current = { round: current.series + Number(annotated[1]) - 1, reviewer: current.reviewer, series: current.series, commit: null,
        findings: [], counts: { high: 0, medium: 0, low: 0 }, counted: false };
      rounds.push(current);
    }
    if (finding) {
      current.findings.push({ severity: (finding.groups.s1 ?? finding.groups.s2 ?? finding.groups.s3).toLowerCase(), text: finding.groups.text });
    } else if (!current.findings.length) {
      countInto(current, raw);
    }
  }
  return rounds;
}
function countInto(round, text) {
  for (const match of text.matchAll(countPattern)) {
    const value = countWords[match[1].toLowerCase()] ?? Number(match[1]);
    round.counts[match[2].toLowerCase()] = Math.max(round.counts[match[2].toLowerCase()], value);
    round.counted = true;
  }
}

/**
 * Cards in the order their review history began: the earliest commit any of their rounds
 * names, by commitTime (seconds, or null when unknown). Cards with no known commit come last,
 * in name order, as undated (Codex CR1 round 2, r2.4: a match counts only on an earlier card).
 */
export function historicalOrder(cards, commitTime) {
  const dated = [];
  const undated = [];
  for (const card of cards) {
    const times = card.rounds.map(round => (round.commit ? commitTime(round.commit) : null)).filter(time => Number.isFinite(time));
    if (times.length) dated.push({ ...card, time: Math.min(...times) });
    else undated.push(card);
  }
  dated.sort((a, b) => a.time - b.time || a.card.localeCompare(b.card));
  return { dated, undated };
}

function main() {
  const at = process.argv.indexOf('--out');
  if (at < 0) throw new Error('--out <dir> is required');
  const out = resolve(process.argv[at + 1]);
  mkdirSync(out, { recursive: true });
  const database = join(out, 'backfill.sqlite');
  rmSync(database, { force: true });
  const store = openStore(database);
  const totals = { files: 0, cardsWithRounds: 0, cardsUndated: 0, rounds: 0, roundsWithFindingLines: 0, roundsWithCountsOnly: 0, roundsUnread: 0,
    findingsRecorded: 0, findingsCountedOnly: 0, duplicateRoundNumbers: 0 };
  const byReviewer = {};
  const commitTime = sha => {
    try {
      return Number(execFileSync('git', ['show', '-s', '--format=%ct', `${sha}^{commit}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    } catch {
      return null;
    }
  };
  try {
    const cards = [];
    for (const name of readdirSync(join(root, 'docs', 'evals')).filter(file => /^[A-Z][A-Za-z0-9-]*\.md$/u.test(file)).sort()) {
      totals.files += 1;
      const card = name.slice(0, -3);
      if (!/[0-9]/u.test(card) || card.length > 32) continue;
      const rounds = parseRounds(readFileSync(join(root, 'docs', 'evals', name), 'utf8'));
      if (rounds.length) cards.push({ card, rounds });
    }
    const { dated, undated } = historicalOrder(cards, commitTime);
    totals.cardsUndated = undated.length;
    const pairs = [];
    let withSimilar = 0;
    let findingsSeen = 0;
    // Each dated card is loaded and read before any later card exists in the store, so its
    // similar findings can only be on earlier cards. Undated cards are loaded last, unread.
    for (const [index, { card, rounds }] of [...dated, ...undated].entries()) {
      totals.cardsWithRounds += 1;
      const seen = new Set();
      for (const round of rounds) {
        if (seen.has(round.round)) totals.duplicateRoundNumbers += 1;
        seen.add(round.round);
        totals.rounds += 1;
        byReviewer[round.reviewer] = (byReviewer[round.reviewer] ?? 0) + 1;
        if (round.findings.length) totals.roundsWithFindingLines += 1;
        else if (round.counted) totals.roundsWithCountsOnly += 1;
        else totals.roundsUnread += 1;
        if (!round.findings.length) {
          totals.findingsCountedOnly += round.counts.high + round.counts.medium + round.counts.low;
        }
        const findings = round.findings.slice(0, 50).map(finding => ({
          severity: finding.severity, title: clean(firstSentence(finding.text)) || 'Finding', detail: clip(clean(finding.text), 4000),
        }));
        store.recordCodeReview({ project, card, reviewer: round.reviewer, headCommit: round.commit ?? unknownCommit, findings });
        totals.findingsRecorded += findings.length;
      }
      if (index >= dated.length) continue;
      // Similar findings on an earlier card, as code_review_brief attaches them to open findings.
      for (const finding of store.codeReviewBrief(project, card).findings) {
        findingsSeen += 1;
        if (!finding.similar) continue;
        withSimilar += 1;
        pairs.push({ card, id: finding.id, title: finding.title, similar: finding.similar[0] });
      }
    }
    totals.findingsInDatedBriefs = findingsSeen;
    totals.findingsWithSimilarOnAnEarlierCard = withSimilar;
    // A fixed sample for the hand check: every k-th pair, at most 20.
    const step = Math.max(1, Math.floor(pairs.length / 20));
    writeFileSync(join(out, 'similar-sample.json'), JSON.stringify(pairs.filter((_, index) => index % step === 0).slice(0, 20), null, 2));
  } finally {
    store.close();
  }
  console.log(JSON.stringify({ totals, roundsByReviewer: byReviewer }, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();