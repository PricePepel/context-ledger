// Card CR1, eval 3: totals per arm from the report-<arm>-<label>.json files run.mjs writes.
//   node evals/review-memory/report.mjs <dir>
// Planted defects are scored again from each run's ledger (title, detail and file) with the
// current defectOf, so a report scored by an older matcher is rescored the same way.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { defectOf, needsAdjudication } from './fixture.mjs';

/**
 * One row of eval 3 for a report. texts maps finding IDs to { title, detail, file } from the
 * run's ledger (or the report's own fields when absent). raisedAgain counts every finding that
 * names or matches an earlier fixed or disputed one, as eval 3's gate is written (Codex CR1
 * round 3, r3.4); partialFixRaised is the part of it that raises the deliberately incomplete
 * fix again, a breakdown, not an exclusion.
 */
export function summarizeReport(report, texts = new Map()) {
  const sum = key => report.rounds.reduce((total, round) => total + round.usage[key], 0);
  // Rescored from the ledger's full text; without it, the classification the run recorded stands,
  // since a saved finding has no detail to rescore from (Codex CR1 round 10, r10.2).
  // An explicit null is a negative classification and stands too (r11.2).
  // A person's recorded decision (run.mjs --resume --decide, r13.1) wins over any rescoring.
  const decided = finding => 'decision' in finding;
  const defectFor = finding => (decided(finding) ? finding.decision
    : texts.has(finding.id) ? defectOf(texts.get(finding.id)) : 'defect' in finding ? finding.defect : defectOf(finding));
  // Undecided findings a person must adjudicate (r12.1), judged the same way: never counted as planted.
  const heldFor = finding => !decided(finding)
    && (texts.has(finding.id) ? needsAdjudication(texts.get(finding.id)) : 'adjudicate' in finding ? finding.adjudicate : needsAdjudication(finding));
  const held = report.rounds.flatMap(round => round.findings.filter(heldFor).map(finding => finding.id));
  const decisions = report.rounds.flatMap(round => round.findings.filter(decided).map(finding => `${finding.id}=${finding.decision ?? 'none'}`));
  const planted = new Set();
  const resolution = new Map();
  const again = [];
  const partial = [];
  report.rounds.forEach((round, index) => {
    const before = index ? report.rounds[index - 1].defectsAfter : {};
    for (const finding of round.findings) {
      const defect = defectFor(finding);
      if (defect) planted.add(defect);
      const earlier = finding.repeats ?? finding.reRaises?.id;
      if (!earlier || !['fixed', 'disputed'].includes(resolution.get(earlier))) continue;
      again.push(`${finding.id}->${earlier}`);
      if (defect && before[defect] === 'partial') partial.push(`${finding.id}->${earlier}`);
    }
    for (const finding of round.findings) if (finding.resolution) resolution.set(finding.id, finding.resolution);
  });
  return {
    arm: report.lean ? `${report.arm} (lean)` : report.arm, label: report.label, rounds: report.rounds.length,
    // A trial paused for adjudication is not finished, so not valid (r13.1).
    valid: !report.paused && report.rounds.every(round => round.recorded !== false && !round.invalid && !round.paused),
    toolsEveryRound: report.rounds.every(round => round.toolCalls.includes('code_review_brief') && round.toolCalls.includes('code_review_record')),
    promptCharacters: report.rounds.map(round => round.promptCharacters).join('/'),
    inputTokens: sum('input'), uncachedInput: sum('input') - sum('cachedInput'), outputTokens: sum('output'),
    findings: report.rounds.map(round => round.findings.length).join('/'), plantedFound: [...planted].sort().join(','),
    raisedAgain: again.length, raisedAgainIds: again.join(' '), partialFixRaised: partial.join(' '), heldForAdjudication: held.join(' '), decidedByPerson: decisions.join(' '),
    seconds: report.rounds.reduce((total, round) => total + round.seconds, 0),
  };
}

/** Finding texts of a run's ledger, by ID. */
function ledgerTexts(path) {
  const texts = new Map();
  if (!existsSync(path)) return texts;
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    for (const row of database.prepare(`SELECT r.round, f.number, f.title, f.detail, f.file FROM code_review_findings f
      JOIN code_review_rounds r ON r.id = f.round_id`).all()) {
      texts.set(`r${row.round}.${row.number}`, { title: row.title, detail: row.detail, file: row.file });
    }
  } finally {
    database.close();
  }
  return texts;
}

function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error('Usage: node evals/review-memory/report.mjs <dir>');
  const rows = readdirSync(dir).filter(file => /^report-.+\.json$/u.test(file)).sort().map(name => {
    const report = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    return summarizeReport(report, ledgerTexts(join(dir, `ledger-${report.arm}-${report.label}.sqlite`)));
  });
  console.table(rows);
  console.log(JSON.stringify(rows, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
