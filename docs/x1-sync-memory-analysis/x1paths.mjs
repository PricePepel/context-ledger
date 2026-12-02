// Shared inputs of the X1 analysis scripts in this folder.
//
// X1_ROOT   a folder holding X1's `evals/bridge` code. Default: the X1 checkout on the machine the analysis
//           ran on. Prefer a snapshot of one commit (`git archive <commit> evals src package.json | tar -x`):
//           a checkout another session is editing may hold a generator that no longer matches the memories.
// X1_BENCH  the X1 benchmark folder: `memory/*.json` (the saved memories), `bridge2-test-rows.jsonl`,
//           `bridge-baseline.json`. These files hold model replies, so they are not in Git.
//
// The report's numbers are over 12 memories, pinned below. Other files in the memory folder (for example
// the later `fable-broad-v2-*` memories) are ignored, so a rerun reads the same 12.
import { existsSync } from 'node:fs';

const forward = p => String(p).split(String.fromCodePoint(92)).join('/');
export const X1_ROOT = forward(process.env.X1_ROOT ?? 'C:/Users/Asus/Desktop/context-ledger-x1');
export const BENCH = forward(process.env.X1_BENCH ?? 'C:/Users/Asus/Desktop/context-ledger-x1/.context-ledger/benchmarks');
export const MEMORY_DIR = `${BENCH}/memory`;
/** Import base for X1's own modules: `await import(BRIDGE + 'items2.mjs')`. */
export const BRIDGE = `file:///${X1_ROOT}/evals/bridge/`;

const PINNED = [
  ...[60000, 60001, 60002, 60003, 60004, 60005, 61000].map(seed => ['astra', seed]),
  ...[61000, 61001, 61002, 61003, 61004].map(seed => ['fable', seed]),
];

/** The 12 memories the report uses: [{ file, name, writer, seed, tokens }]. Throws when one is missing. */
export function memoryFiles() {
  return PINNED.map(([writer, seed]) => {
    const name = `${writer}-v2-${seed}-48000`;
    if (!existsSync(`${MEMORY_DIR}/${name}.json`)) throw new Error(`Missing memory ${name}.json in ${MEMORY_DIR}; set X1_BENCH.`);
    return { file: `${name}.json`, name, writer, seed, tokens: 48000 };
  });
}
