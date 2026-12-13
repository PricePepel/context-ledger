// Card F3: the file system steps of scripts/skills.mjs's generator, kept apart so that file
// stays under the H18 size budget. Nothing here knows about front matter.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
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

// The files git tracks under a copy root, relative to it, as { files, problem }. When git cannot
// list them (not a repository, or git refuses it), files is null: nothing is removed and the
// caller says why (Codex round 2). So it is when a name is not UTF-8: decoding it could give the
// name of an untracked file, which would then be removed (Codex round 3; scripts/check.mjs makes
// the same byte round trip for its utf8 rule).
export function trackedFiles(root, copyRoot) {
  let listed;
  try {
    listed = execFileSync('git', ['ls-files', '-z', '--', copyRoot], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return { files: null, problem: 'git could not list the tracked copies' };
  }
  const files = [];
  for (let start = 0; start < listed.length;) {
    const end = listed.indexOf(0, start) === -1 ? listed.length : listed.indexOf(0, start);
    const raw = listed.subarray(start, end);
    start = end + 1;
    if (raw.length === 0) continue;
    const path = raw.toString('utf8');
    if (!Buffer.from(path, 'utf8').equals(raw)) return { files: null, problem: 'a tracked file name is not UTF-8' };
    files.push(path.slice(copyRoot.length + 1));
  }
  return { files, problem: null };
}

// True when two paths are one folder on disk: on a case-insensitive file system Review and
// review are (Codex round 3).
export function sameEntry(a, b) {
  const one = lstatSync(a, { bigint: true, throwIfNoEntry: false });
  const two = lstatSync(b, { bigint: true, throwIfNoEntry: false });
  return Boolean(one && two && one.dev === two.dev && one.ino === two.ino);
}

/**
 * True when folder, spelled exactly so in its parent, holds exactly these files with the same
 * bytes and permission bits and no other entry, so a second run leaves it alone (Codex round 3).
 */
export function upToDate(folder, files) {
  const want = new Map(files.map(file => [file.rest, file]));
  let seen = 0;
  const walk = dir => {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (entries.length === 0 && dir !== folder) return false;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!walk(path)) return false;
        continue;
      }
      const file = want.get(relative(folder, path));
      if (!entry.isFile() || !file) return false;
      if ((lstatSync(path).mode & 0o777) !== (file.mode & 0o777) || !readFileSync(path).equals(file.bytes)) return false;
      seen += 1;
    }
    return true;
  };
  try {
    if (!lstatSync(folder).isDirectory() || !readdirSync(dirname(folder)).includes(basename(folder))) return false;
    return walk(folder) && seen === want.size;
  } catch {
    return false;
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
 * Builds every copy that is not already up to date in a new staging folder of its own, for
 * each copy root and each skill, before any copy is touched. On failure every staging folder
 * (and any copy root it created) is removed, so nothing was changed. io.writeFile is
 * replaceable so a test can fail a write part way (Codex round 3).
 */
export function stageAll(root, copyRoots, plan, io) {
  const staged = [];
  const made = [];
  try {
    for (const copyRoot of copyRoots) {
      const at = join(root, copyRoot);
      const first = mkdirSync(at, { recursive: true });
      if (first) made.push({ at, first });
      for (const { name, files } of plan) {
        if (upToDate(join(at, name), files)) continue;
        // A new folder of its own: an existing folder with any name is never reused or removed.
        const building = mkdtempSync(join(at, '.skills-new-'));
        staged.push({ root, label: `${copyRoot}/${name}`, building, to: join(at, name) });
        for (const { rest, bytes, mode } of files) {
          const path = join(building, rest);
          mkdirSync(dirname(path), { recursive: true });
          io.writeFile(path, bytes);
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

const shownPath = (root, path) => shown(relative(root, path).split(sep).join('/'));

// Puts the built folder at to. The old copy is moved aside first and moved back if the new one
// cannot be put in place, so a failed rename never leaves the skill missing unless the move
// back fails too, which error.oldAt then records (Codex rounds 2 and 3). Returns the old copy's
// path when the new one is in place but the old one could not be removed, else null.
function swapIn(building, to, io) {
  const aside = `${building}.old`;
  const hadOld = lstatSync(to, { throwIfNoEntry: false }) !== undefined;
  if (hadOld) io.rename(to, aside);
  try {
    io.rename(building, to);
  } catch (error) {
    if (hadOld) {
      try { io.rename(aside, to); } catch { error.oldAt = aside; }
    } else {
      // There was no old copy to keep (Codex round 4).
      error.noOld = true;
    }
    throw error;
  }
  if (!hadOld) return null;
  try {
    io.remove(aside, { recursive: true, force: true });
    return null;
  } catch {
    return aside;
  }
}

/**
 * Swaps each staged copy in, in order, and returns the labels swapped in and any old copy left
 * behind. The error and the leftovers are worded from what happened at each step, not from what
 * should have (Codex round 3): if a swap fails, the staging folders not yet used are removed and
 * the error says whether that copy still has its old version or where the old version is, which
 * copies were already updated, and to run the generator again (code-reviewer round, Medium).
 */
export function swapAll(staged, io, regenerate) {
  const done = [];
  const leftovers = [];
  for (const [index, { root, label, building, to }] of staged.entries()) {
    try {
      const left = swapIn(building, to, io);
      if (left) leftovers.push(`the old copy of ${label} could not be removed and is at ${shownPath(root, left)}; delete it`);
    } catch (error) {
      for (const unused of staged.slice(index)) {
        try { rmSync(unused.building, { recursive: true, force: true }); } catch { /* a leftover staging folder is ignored by git (R17) */ }
      }
      let old = 'its old copy was kept';
      if (error.oldAt) old = `its old copy could not be put back and is at ${shownPath(root, error.oldAt)}, so ${label} is missing until the generator runs again`;
      else if (error.noOld) old = `it had no old copy, so ${label} is missing until the generator runs again`;
      const others = done.length ? `${done.join(', ')} ${done.length === 1 ? 'was' : 'were'} already updated` : 'no other copy was changed';
      const extra = leftovers.length ? `; ${leftovers.join('; ')}` : '';
      throw new Error(`skills: could not put ${label} in place (${shown(error.message)}); ${old}; ${others} and no stale copy was removed; ${regenerate} again to finish${extra}`);
    }
    done.push(label);
  }
  return { swapped: done, leftovers };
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
