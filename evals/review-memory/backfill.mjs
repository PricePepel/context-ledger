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
// A finding bullet that names its severity: "- (medium) ...", "- **High:** ...", "- Medium: ...".
const findingLine = /^\s*[-*]\s+(?:\((?<s1>high|medium|low)\)|\*\*(?<s2>high|medium|low)\b[^*]*\*\*:?|(?<s3>high|medium|low):)\s*(?<text>.+)$/iu;
const countWords = { no: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const countPattern = /\b(no|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\s+(high|medium|low)s?\b/giu;

const reviewerOf = text => (/codex/iu.test(text) ? 'codex' : /sonnet/iu.test(text) ? 'claude-sonnet' : /opus/iu.test(text) ? 'claude-opus'
  : /claude|subagent/iu.test(text) ? 'claude' : /human|ruslan/iu.test(text) ? 'human' : 'unknown');
const firstSentence = text => {
  const plain = text.replace(/[`*_]/gu, '').replace(/\s+/gu, ' ').trim();
  const cut = plain.search(/[.;:](?:\s|$)/u);
  const sentence = (cut > 20 ? plain.slice(0, cut) : plain).trim();
  return [...sentence].length > 200 ? [...sentence].slice(0, 197).join('') + '...' : sentence;
};
const clip = (text, max) => ([...text].length > max ? [...text].slice(0, max - 3).join('') + '...' : text);
const clean = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, character => (character === '\n' || character === '\t' ? character : ' '));

// A round counts only in review context: its own text or its section heading names a review
// or a reviewer (Codex CR1 round 3, r3.1: D4's experiment "Round 1" sections were counted).
const reviewWords = /review|codex|claude|subagent|opus|sonnet/iu;
const cells = row => row.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map(cell => cell.trim());

/**
 * The rounds of one evals file: { round, reviewer, commit, findings: [{severity, text}], counts, counted }.
 * Rounds come from headings, bold lead-ins and, in a review section, table rows with a Round
 * column and High, Medium and Low columns (A0's review table, r3.1).
 */
export function parseRounds(markdown) {
  const rounds = [];
  let current = null;
  let section = '';
  let table = null;
  for (const raw of markdown.replace(/\r\n/gu, '\n').split('\n')) {
    const heading = /^#{2,4}\s+(.*)$/u.exec(raw);
    const start = roundStart.exec(raw);
    if (start && !findingLine.test(raw)) {
      const head = start.groups.heading ?? `${start.groups.bold}${start.groups.rest ?? ''}`;
      if (reviewWords.test(head) || reviewWords.test(section)) {
        current = { round: Number(start.groups.n1 ?? start.groups.n2), reviewer: reviewerOf(reviewWords.test(head) ? head : section),
          commit: /\b([a-f0-9]{7,40})\b/u.exec(head)?.[1] ?? null, findings: [], counts: { high: 0, medium: 0, low: 0 }, counted: false };
        rounds.push(current);
        table = null;
        // A bold lead-in often carries the counts on the same line.
        if (start.groups.rest) countInto(current, start.groups.rest);
        continue;
      }
      if (!heading) continue;
    }
    if (heading) {
      section = heading[1];
      current = null;
      table = null;
      continue;
    }
    if (reviewWords.test(section) && /^\s*\|/u.test(raw)) {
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
    if (!current) continue;
    if (/^#\s/u.test(raw)) {
      current = null;
      continue;
    }
    const finding = findingLine.exec(raw);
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