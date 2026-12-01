// X1: safe output and artifact paths for the bridge harness (Codex review of X1).
// Replies and CLI errors come from model output, so anything printed is one escaped line and
// anything saved is lossless JSON with no raw control, format or line-separator character.
// The CLI writes artifacts only inside the Git-ignored benchmark folder.
import { isAbsolute, relative, resolve } from 'node:path';
import { terminalJson, terminalLine } from '../../src/text.mjs';

export { terminalJson, terminalLine };

const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const escape = character => [...Array(character.length).keys()]
  .map(i => '\\u' + character.charCodeAt(i).toString(16).padStart(4, '0')).join('');

/** One JSONL line: JSON.stringify leaves DEL, C1, bidi and U+2028/9 raw; they are escaped, losslessly. */
export const jsonLine = value => JSON.stringify(value).replace(unsafe, escape);

/** A folder for the CLI: the benchmark root itself or a folder inside it, else an error. */
export function benchDir(value, root) {
  const base = resolve(root);
  const dir = resolve(value ?? base);
  const rel = relative(base, dir);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return dir;
  throw new Error(`--dir must be inside ${base}`);
}

/** A rows file name for the CLI: a plain .jsonl name, no folders and no "..". */
export function benchFile(name) {
  if (typeof name === 'string' && /^[\w.-]+\.jsonl$/u.test(name) && !name.includes('..')) return name;
  throw new Error('--file must be a plain .jsonl file name inside the benchmark folder');
}
