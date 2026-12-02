// X1: safe output and artifact paths for the bridge harness (Codex review of X1).
// Replies and CLI errors come from model output, so anything printed is one escaped line and
// anything saved is lossless JSON with no raw control, format or line-separator character.
// The CLI writes artifacts only inside the Git-ignored benchmark folder.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { terminalJson, terminalLine } from '../../src/text.mjs';

export { terminalJson, terminalLine };

const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const escape = character => [...Array(character.length).keys()]
  .map(i => '\\u' + character.charCodeAt(i).toString(16).padStart(4, '0')).join('');

/** One JSONL line: JSON.stringify leaves DEL, C1, bidi and U+2028/9 raw; they are escaped, losslessly. */
export const jsonLine = value => JSON.stringify(value).replace(unsafe, escape);

/** The real path of `path`, through its nearest existing ancestor: junctions and links are followed. */
function realOf(path) {
  const missing = [];
  let at = resolve(path);
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) break;
    missing.unshift(basename(at));
    at = up;
  }
  return join(existsSync(at) ? realpathSync.native(at) : at, ...missing);
}

const within = (path, root) => {
  const rel = relative(realOf(root), realOf(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** A path the CLI may write: inside the benchmark root once junctions and links are followed, else an error. */
export function insideBench(path, root) {
  if (within(path, root)) return resolve(path);
  throw new Error(`${terminalLine(String(path))} is not inside the benchmark folder`);
}

/** A folder for the CLI: the benchmark root itself or a folder inside it, else an error. */
export function benchDir(value, root) {
  const dir = resolve(value ?? root);
  if (within(dir, root)) return dir;
  throw new Error(`--dir must be inside ${terminalLine(resolve(root))}`);
}

/** A rows file name for the CLI: a plain .jsonl name, no folders and no "..". */
export function benchFile(name) {
  if (typeof name === 'string' && /^[\w.-]+\.jsonl$/u.test(name) && !name.includes('..')) return name;
  throw new Error('--file must be a plain .jsonl file name inside the benchmark folder');
}
