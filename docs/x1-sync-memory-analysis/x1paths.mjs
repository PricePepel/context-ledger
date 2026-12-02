// Shared inputs of the X1 analysis scripts in this folder.
//
// X1_ROOT   a folder holding X1's `evals/bridge` code. Default: this repository, which has it since X1 was
//           merged. The unnamed facts need X1 PR #160 (commit cd40b70) or later; until that is merged, point
//           X1_ROOT at a snapshot of it (`git archive <commit> evals src package.json | tar -x`).
// X1_BENCH  the X1 benchmark folder: `memory/*.json` (the saved memories), `bridge2-test-rows.jsonl`,
//           `bridge-baseline.json`. Default: `.context-ledger/benchmarks` under X1_ROOT. These files hold
//           model replies, so they are not in Git; the analysis read them from the X1 session's checkout.
//
// The report's numbers are over 12 memories, pinned below. Other files in the memory folder (for example
// the later `fable-broad-v2-*` memories) are ignored, so a rerun reads the same 12.
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const forward = p => String(p).split(String.fromCodePoint(92)).join('/');
const strip = p => (p.endsWith('/') ? p.slice(0, -1) : p);
export const X1_ROOT = strip(forward(process.env.X1_ROOT ?? fileURLToPath(new URL('../..', import.meta.url))));
export const BENCH = strip(forward(process.env.X1_BENCH ?? `${X1_ROOT}/.context-ledger/benchmarks`));
export const MEMORY_DIR = `${BENCH}/memory`;
/** Import base for X1's own modules: `await import(BRIDGE + 'items2.mjs')`. */
export const BRIDGE = pathToFileURL(`${X1_ROOT}/evals/bridge/`).href;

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
