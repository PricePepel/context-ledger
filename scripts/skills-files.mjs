// Card F3: the file system steps of scripts/skills.mjs's generator, kept apart so that file
// stays under the H18 size budget. Nothing here knows about front matter.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { terminalLabel } from '../src/text.mjs';

const shown = text => terminalLabel(String(text));
const notPlain = (root, path) => new Error(`skills: ${shown(relative(root, path))} is not a plain folder; nothing was changed`);

/** Every file under folder; a link or anything that is not a file or folder is refused. */
export function filesUnder(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else if (entry.isFile()) found.push(path);
    else throw new Error(`skills: ${shown(path)} is not a file or folder`);
  }
  return found;
}

// The skill folders under the source root. A link, a junction or a plain file there is refused:
// skipping it would make its copies look stale and remove them (code-reviewer round, Low).
export function sourceFolders(root, sourceRoot) {
  let entries;
  try {
    entries = readdirSync(join(root, sourceRoot), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) throw new Error(`skills: ${shown(`${sourceRoot}/${entry.name}`)} is not a plain folder (each entry in ${sourceRoot} must be a skill folder, not a link or a file); nothing was changed`);
  }
  return entries.map(entry => entry.name).sort();
}

// Every folder from root down to path must be a real folder or absent: a link or junction
// could lead the generator outside the folders it may change (Codex round 1, High).
export function refuseLinks(root, path) {
  let at = root;
  for (const part of relative(root, path).split(/[\\/]/u).filter(Boolean)) {
    at = join(at, part);
    let stat;
    try { stat = lstatSync(at); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw notPlain(root, at);
  }
}

// A copy folder itself must not be a link either (Codex round 2: R1 covered only its parents).
export function refuseLinkAt(root, path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw notPlain(root, path);
}

// The files git tracks under a copy root, relative to it. When git cannot list them (not a
// repository, or git refuses it), null: nothing is removed and the caller says so (Codex round 2).
export function trackedFiles(root, copyRoot) {
  try {
    const listed = execFileSync('git', ['ls-files', '-z', '--', copyRoot], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return listed.split('\0').filter(Boolean).map(path => path.slice(copyRoot.length + 1));
  } catch {
    return null;
  }
}

// Removes empty folders from at up to and including first, the folder mkdirSync created.
function removeEmptyUp(at, first) {
  for (let dir = at; ; dir = dirname(dir)) {
    try { rmdirSync(dir); } catch { return; }
    if (resolve(dir) === resolve(first)) return;
  }
}

/**
 * Builds every copy in a new staging folder of its own, for each copy root and each skill,
 * before any copy is touched. On failure every staging folder (and any copy root it created)
 * is removed, so nothing was changed.
 */
export function stageAll(root, copyRoots, plan) {
  const staged = [];
  const made = [];
  try {
    for (const copyRoot of copyRoots) {
      const at = join(root, copyRoot);
      const first = mkdirSync(at, { recursive: true });
      if (first) made.push({ at, first });
      for (const { name, files } of plan) {
        // A new folder of its own: an existing folder with any name is never reused or removed.
        const building = mkdtempSync(join(at, '.skills-new-'));
        staged.push({ label: `${copyRoot}/${name}`, building, to: join(at, name) });
        for (const { rest, bytes, mode } of files) {
          const path = join(building, rest);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, bytes);
          // The source's permission bits, so a script stays executable (code-reviewer round).
          chmodSync(path, mode & 0o777);
        }
      }
    }
    return staged;
  } catch (error) {
    for (const { building } of staged) rmSync(building, { recursive: true, force: true });
    for (const { at, first } of made.reverse()) removeEmptyUp(at, first);
    throw new Error(`skills: could not build the new copies (${error.message}); nothing was changed`);
  }
}

// Puts the built folder at to. The old copy is moved aside first and moved back if the new one
// cannot be put in place, so a failed rename never leaves the skill missing (Codex round 2).
function swapIn(building, to, rename) {
  const aside = `${building}.old`;
  const hadOld = lstatSync(to, { throwIfNoEntry: false }) !== undefined;
  if (hadOld) rename(to, aside);
  try {
    rename(building, to);
  } catch (error) {
    if (hadOld) {
      try { rename(aside, to); } catch { error.oldAt = aside; }
    }
    throw error;
  }
  if (hadOld) rmSync(aside, { recursive: true, force: true });
}

/**
 * Swaps each staged copy in, in order. If one fails, the staging folders not yet used are
 * removed and the error says which copies were already updated and that the generator can
 * be run again (code-reviewer round, Medium).
 */
export function swapAll(staged, rename, regenerate) {
  const done = [];
  for (const [index, { label, building, to }] of staged.entries()) {
    try {
      swapIn(building, to, rename);
    } catch (error) {
      for (const left of staged.slice(index)) rmSync(left.building, { recursive: true, force: true });
      const old = error.oldAt ? `its old copy could not be put back and is at ${error.oldAt}` : 'its old copy was kept';
      const state = done.length
        ? `${done.join(', ')} ${done.length === 1 ? 'was' : 'were'} already updated and no stale copy was removed; ${regenerate} again to finish`
        : 'no other copy was changed';
      throw new Error(`skills: could not put ${label} in place (${error.message}); ${old}; ${state}`);
    }
    done.push(label);
  }
}

/**
 * Removes the tracked files of a stale copy folder, then each folder left empty. Untracked
 * files stay, and so do the folders holding them (code-reviewer round, Low). True when the
 * whole folder is gone.
 */
export function removeTracked(folder, rests) {
  const dirs = new Set([folder]);
  for (const rest of rests) {
    rmSync(join(folder, rest), { force: true });
    for (let dir = dirname(join(folder, rest)); dir.length > folder.length; dir = dirname(dir)) dirs.add(dir);
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    try { rmdirSync(dir); } catch (error) { if (!['ENOTEMPTY', 'ENOENT', 'EEXIST'].includes(error.code)) throw error; }
  }
  return !existsSync(folder);
}
