// X1 v2: regrade saved replies with the current grader (no model call), so a grader fix
// applies to every row. Usage: node evals/bridge/regrade2.mjs [rows file]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradeReply2 } from './grade2.mjs';
import { makeContext2 } from './items2.mjs';
import { DIR } from './run.mjs';
import { benchFile, insideBench, jsonLine, terminalJson, terminalLine } from './safe.mjs';

export function regrade(path) {
  const rows = readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  if (!rows.every(r => r && typeof r === 'object' && 'receiver' in r && 'arm' in r)) throw new Error('not an X1 rows file');
  let changed = 0;
  const out = rows.map(row => {
    if (row.infra || row.reply === undefined) return row;
    const g = gradeReply2(makeContext2(row.seed, row.tokens), row.reply);
    if (g.accuracy !== row.accuracy) changed += 1;
    return { ...row, accuracy: g.accuracy, byKind: g.byKind, fabricated: g.fabricated, failed: !g.parsed };
  });
  writeFileSync(path, out.map(jsonLine).join('\n') + '\n');
  return { rows: rows.length, changed };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // The CLI rewrites only a rows file inside the benchmark folder, links and junctions followed.
  try {
    console.log(terminalJson(regrade(insideBench(join(DIR, benchFile(process.argv[2] ?? 'bridge2-rows.jsonl')), DIR))));
  } catch (error) {
    console.error(terminalLine(String(error.message)));
    process.exitCode = 1;
  }
}
