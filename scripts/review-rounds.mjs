// Card H16: a cost measure for reviews, not a quality gate. For each card section in
// docs/evals.md (a level-2 heading outside code fences, first copy only), the highest
// review round its review records name ("Codex round 3", "Codex review, round 2",
// "review round 4"); experiment rounds ("round 2 of the bench") are not counted.
//   node scripts/review-rounds.mjs [count]          the last count reviewed cards
//   node scripts/review-rounds.mjs --cards H17,C17  exactly these cards, or exit 1
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const reviewRound = /\b(?:codex|claude|review)\b[^\n.]{0,20}?\bround (\d+)\b/giu;
const fenceOpen = /^ {0,3}(`{3,}|~{3,})/u;
const bom = String.fromCodePoint(0xfeff);

export function sections(text) {
  const lines = (text.startsWith(bom) ? text.slice(1) : text).split(/\r?\n/u);
  const found = [];
  let fence = null;
  for (const line of lines) {
    const marker = fenceOpen.exec(line)?.[1];
    // Fenced lines are examples: they neither start a section nor count as a review record.
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (line.startsWith('## ')) {
      found.push({ heading: line.slice(3).trimEnd(), body: [] });
      continue;
    }
    found.at(-1)?.body.push(line);
  }
  return found;
}

export function reviewRounds(text) {
  const seen = new Set();
  const cards = [];
  for (const { heading, body } of sections(text)) {
    if (seen.has(heading)) continue;
    seen.add(heading);
    const rounds = [...body.join('\n').matchAll(reviewRound)].map(match => Number(match[1]));
    if (rounds.length) cards.push({ heading, rounds: Math.max(...rounds) });
  }
  return cards;
}

export function meanRounds(cards) {
  return cards.length ? cards.reduce((sum, card) => sum + card.rounds, 0) / cards.length : 0;
}

// The cards whose section heading starts with each ID ("H17 — ..." or "H17: ..."); a
// missing ID is reported, so an incomplete cohort cannot pass for a complete one.
export function cohort(cards, ids) {
  const picked = [];
  const missing = [];
  for (const id of ids) {
    const bare = id.replace(/[^\w]/gu, '');
    const card = bare && cards.find(({ heading }) => new RegExp(`^${bare}\\b`, 'u').test(heading));
    if (card) picked.push(card);
    else missing.push(id);
  }
  return { picked, missing };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cards = reviewRounds(readFileSync(new URL('../docs/evals.md', import.meta.url), 'utf8'));
  const flag = process.argv.indexOf('--cards');
  let picked;
  if (flag >= 0) {
    const result = cohort(cards, (process.argv[flag + 1] ?? '').split(',').filter(Boolean));
    if (result.missing.length) {
      console.log(`review rounds: no reviewed section for ${result.missing.join(', ')}`);
      process.exitCode = 1;
    }
    picked = result.picked;
  } else {
    picked = cards.slice(-Number(process.argv[2] ?? 25));
  }
  for (const card of picked) console.log(`${card.rounds}\t${card.heading}`);
  console.log(`review rounds: mean ${meanRounds(picked).toFixed(2)} over ${picked.length} cards`);
}
