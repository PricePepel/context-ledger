// O1: export X1 v2 contexts and their stored memories for the open-model arms
// (docs/evals.md, "O1 — Open models sharing project memory").
//
//   node evals/openbench/export.mjs --x1 <X1 worktree> [--out .context-ledger/benchmarks/openbench/inputs.json]
//
// X1's code and memories are read from the X1 worktree (branch claude/x1-bridge-pilot); nothing
// is copied into this repository. The output holds memory text, so it goes in the Git-ignored
// .context-ledger/ folder.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/** The contexts O1 runs: X1's six Astra-written and five Fable-written test memories, and the dev one. */
export const CONTEXTS = [
  ...[60000, 60001, 60002, 60003, 60004, 60005].map(seed => ({ writer: 'astra', seed })),
  ...[61000, 61001, 61002, 61003, 61004].map(seed => ({ writer: 'fable', seed })),
  { writer: 'astra', seed: 61000, dev: true },
];
export const TOKENS = 48000;

export async function loadX1(x1) {
  const at = file => import(pathToFileURL(join(resolve(x1), 'evals', 'bridge', file)).href);
  const [items2, memory, run, grade2] = await Promise.all(['items2.mjs', 'memory.mjs', 'run.mjs', 'grade2.mjs'].map(at));
  return { ...items2, ...memory, ...grade2, DIR: run.DIR };
}

/**
 * X1's HEAD, refused if its evals/bridge has uncommitted or untracked changes: the commit stamped
 * on the export must be the code that made it, since grading later checks out that commit.
 */
export function exportCommit(x1, run = execFileSync) {
  const dirty = run('git', ['-C', x1, 'status', '--porcelain', '--', 'evals/bridge'], { encoding: 'utf8' }).trim();
  if (dirty) throw new Error(`X1's evals/bridge in ${x1} has uncommitted changes; commit or discard them before exporting`);
  return run('git', ['-C', x1, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

export function exportContexts(x1mod, contexts = CONTEXTS) {
  return contexts.map(({ writer, seed, dev }) => {
    const context = x1mod.makeContext2(seed, TOKENS);
    const memory = x1mod.loadMemory(x1mod.DIR, writer, context.id);
    if (!memory) throw new Error(`no usable ${writer} memory for ${context.id}`);
    return {
      key: `${writer}-${context.id}`, context: context.id, seed, writer, dev: Boolean(dev),
      records: memory.records.map((r, i) => x1mod.renderRecord(r, i)),
      questions: context.questions.map(q => ({ id: q.id, kind: q.kind, format: q.format, question: q.question })),
    };
  });
}

async function main() {
  const { values } = parseArgs({ options: { x1: { type: 'string' }, out: { type: 'string', default: '.context-ledger/benchmarks/openbench/inputs.json' } } });
  if (!values.x1) throw new Error('--x1 <X1 worktree> is required');
  const commit = exportCommit(values.x1);
  const x1mod = await loadX1(values.x1);
  const contexts = exportContexts(x1mod);
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify({ x1Commit: commit, tokens: TOKENS, contexts }, null, 1));
  for (const c of contexts) console.log(`${c.key}${c.dev ? ' (dev)' : ''}: ${c.records.length} records, ${c.questions.length} questions`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
