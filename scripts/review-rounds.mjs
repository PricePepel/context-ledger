// Card H16: the quality guard. For each card section in docs/evals.md (a level-2 heading,
// first copy only), the highest review round it mentions; then the mean over the last N
// cards. H16 changes how reviews are run, and is reverted if this mean gets worse.
//   node scripts/review-rounds.mjs [count]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function reviewRounds(text) {
  const seen = new Set();
  const cards = [];
  for (const section of text.split(/\r?\n(?=## )/u)) {
    const heading = section.split(/\r?\n/u, 1)[0].trimEnd();
    if (!heading.startsWith('## ') || seen.has(heading)) continue;
    seen.add(heading);
    const rounds = [...section.matchAll(/\bround (\d+)\b/giu)].map(match => Number(match[1]));
    if (rounds.length) cards.push({ heading: heading.slice(3), rounds: Math.max(...rounds) });
  }
  return cards;
}

export function meanRounds(cards, count) {
  const last = cards.slice(-count);
  return last.length ? last.reduce((sum, card) => sum + card.rounds, 0) / last.length : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const count = Number(process.argv[2] ?? 25);
  const cards = reviewRounds(readFileSync(new URL('../docs/evals.md', import.meta.url), 'utf8'));
  console.log(`review rounds: mean ${meanRounds(cards, count).toFixed(2)} over the last ${Math.min(count, cards.length)} of ${cards.length} reviewed cards`);
}
