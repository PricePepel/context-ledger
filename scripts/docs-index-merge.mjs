#!/usr/bin/env node
// Card H28: a Git merge driver for docs/delivery-board.md, docs/evals.md and docs/handoff.md.
//   node scripts/docs-index-merge.mjs %O %A %B %P
// The generated part is settled first, as a three-way choice: the side that changed it since
// the base wins, and when both did, the other branch's (%B) does; a stale part is fine, since
// main rebuilds it. The hand-written text around it then merges as Git would merge it, with
// conflict markers if both sides changed the same lines. Set it up once per clone:
//   git config merge.docs-index.name "docs-index generated parts"
//   git config merge.docs-index.driver "node scripts/docs-index-merge.mjs %O %A %B %P"
// Without that, Git ignores the attribute and merges the files as plain text.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { partBody, withPart } from './docs-index.mjs';

const partNames = { 'docs/delivery-board.md': 'board', 'docs/evals.md': 'evals', 'docs/handoff.md': 'handoff' };

/** The three texts with one agreed generated part, or null when a side has no single marker pair. */
export function settle(base, ours, theirs, name) {
  const [b, o, t] = [base, ours, theirs].map(text => partBody(text, name));
  if (b === null || o === null || t === null) return null;
  const body = o === b ? t : t === b ? o : t;
  return [base, ours, theirs].map(text => withPart(text, name, body));
}

/** Merge three texts; returns { text, conflicts }. */
export function mergeTexts(base, ours, theirs, path) {
  const name = partNames[path.replace(/\\/gu, '/')];
  const settled = name ? settle(base, ours, theirs, name) : null;
  const [b, o, t] = settled ?? [base, ours, theirs];
  const dir = mkdtempSync(join(tmpdir(), 'docs-index-merge-'));
  try {
    const files = ['ours', 'base', 'theirs'].map(file => join(dir, file));
    [o, b, t].forEach((text, index) => writeFileSync(files[index], text));
    let conflicts = 0;
    try {
      execFileSync('git', ['merge-file', '-L', 'ours', '-L', 'base', '-L', 'theirs', ...files], { stdio: 'ignore' });
    } catch (error) {
      if (typeof error.status !== 'number' || error.status < 0 || error.status > 127) throw error;
      conflicts = error.status;
    }
    return { text: readFileSync(files[0], 'utf8'), conflicts };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [basePath, oursPath, theirsPath, path = ''] = process.argv.slice(2);
  const read = file => readFileSync(file, 'utf8');
  const { text, conflicts } = mergeTexts(read(basePath), read(oursPath), read(theirsPath), path);
  writeFileSync(oursPath, text);
  process.exitCode = conflicts ? 1 : 0;
}
