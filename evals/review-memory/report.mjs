// Card CR1, eval 3: totals per arm from the report-<arm>-<label>.json files run.mjs writes.
//   node evals/review-memory/report.mjs <dir>
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('Usage: node evals/review-memory/report.mjs <dir>');
const rows = [];
for (const name of readdirSync(dir).filter(file => /^report-.+\.json$/u.test(file)).sort()) {
  const report = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const sum = key => report.rounds.reduce((total, round) => total + round.usage[key], 0);
  const planted = new Set();
  for (const round of report.rounds) for (const finding of round.findings) if (finding.defect) planted.add(finding.defect);
  // Earlier findings this run's findings raise again: by repeats, or (newer reports) by title.
  const again = report.rounds.flatMap(round => round.findings.filter(finding => finding.repeats || finding.reRaises?.id)
    .map(finding => `${finding.id}->${finding.repeats ?? finding.reRaises.id}`));
  rows.push({
    arm: report.lean ? `${report.arm} (lean)` : report.arm, label: report.label, rounds: report.rounds.length,
    toolsEveryRound: report.rounds.every(round => round.toolCalls.includes('code_review_brief') && round.toolCalls.includes('code_review_record')),
    promptCharacters: report.rounds.map(round => round.promptCharacters).join('/'),
    inputTokens: sum('input'), uncachedInput: sum('input') - sum('cachedInput'), outputTokens: sum('output'),
    findings: report.rounds.map(round => round.findings.length).join('/'), plantedFound: [...planted].sort().join(','),
    raisedAgain: again.join(' '), seconds: report.rounds.reduce((total, round) => total + round.seconds, 0),
  });
}
console.table(rows);
console.log(JSON.stringify(rows, null, 2));
