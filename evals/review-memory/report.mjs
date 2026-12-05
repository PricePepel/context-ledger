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
  // Fixed or disputed findings raised again, by repeats or (newer reports) by title (r2.5:
  // open ones do not count). Raising the deliberately incomplete fix again is expected: the
  // finding is about a defect that was partial before its round.
  const resolution = new Map();
  const again = [];
  const expected = [];
  report.rounds.forEach((round, index) => {
    const before = index ? report.rounds[index - 1].defectsAfter : {};
    for (const finding of round.findings) {
      const earlier = finding.repeats ?? finding.reRaises?.id;
      if (!earlier || !['fixed', 'disputed'].includes(resolution.get(earlier))) continue;
      (finding.defect && before[finding.defect] === 'partial' ? expected : again).push(`${finding.id}->${earlier}`);
    }
    for (const finding of round.findings) if (finding.resolution) resolution.set(finding.id, finding.resolution);
  });
  rows.push({
    arm: report.lean ? `${report.arm} (lean)` : report.arm, label: report.label, rounds: report.rounds.length,
    toolsEveryRound: report.rounds.every(round => round.toolCalls.includes('code_review_brief') && round.toolCalls.includes('code_review_record')),
    promptCharacters: report.rounds.map(round => round.promptCharacters).join('/'),
    inputTokens: sum('input'), uncachedInput: sum('input') - sum('cachedInput'), outputTokens: sum('output'),
    findings: report.rounds.map(round => round.findings.length).join('/'), plantedFound: [...planted].sort().join(','),
    raisedAgain: again.length, raisedAgainIds: again.join(' '), partialFixRaised: expected.join(' '), seconds: report.rounds.reduce((total, round) => total + round.seconds, 0),
  });
}
console.table(rows);
console.log(JSON.stringify(rows, null, 2));
