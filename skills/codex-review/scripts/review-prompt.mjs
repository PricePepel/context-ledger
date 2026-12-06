// Card F3: prints the two-part review prompt for one card and round (skills/codex-review).
//   node skills/codex-review/scripts/review-prompt.mjs <card> <round>
import { existsSync } from 'node:fs';

const [card, round] = process.argv.slice(2);
// Card IDs such as F3, A1b, X1v3 or M2b-S; the card file must exist (Codex round 1).
const known = /^[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/u.test(card ?? '') && existsSync(`docs/cards/${card}.md`);
if (!known || !/^[1-9][0-9]*$/u.test(round ?? '')) {
  console.error('usage: review-prompt.mjs <card with a docs/cards/<card>.md, for example F3> <round, for example 1>');
  process.exitCode = 1;
} else {
  const earlier = Number(round) > 1 ? ` Findings from earlier rounds and their fixes are recorded at the end of docs/evals/${card}.md; check the fixes hold, and review the whole diff again from scratch.` : '';
  console.log(`You are the independent reviewer for card ${card} in this repository (context-ledger). Read AGENTS.md first, especially sections 4 to 6. Review read-only; do not edit files.

The spec is docs/evals/${card}.md. The change is \`git diff origin/main...HEAD\`. This is review round ${round}.${earlier} Your sandbox may refuse temporary folders (EPERM); say which tests you could not run rather than counting them as failures.

Give the review in two parts.
Part 1, spec: is anything in the eval missing from the code or tests, done differently, or added without being in the eval? Is every claim in the eval's results supported?
Part 2, code: correctness, error paths, terminal escaping of stored text (AGENTS.md section 6), and tests that would not fail if the code were wrong.

Label each finding High, Medium or Low (or Nit, Optional, FYI), with file and line, what is wrong, and a concrete failing input where you can. Report everything you find. End with a one-line verdict.`);
}
