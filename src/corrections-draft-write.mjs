// Card F2: writes drafted files into a new folder, so that a failed, raced or killed run never
// writes outside it and leaves either the whole draft or a folder marked unfinished. Split out
// of corrections-draft.mjs, which drafts the files (Codex round 6).
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

// Written first and removed last, so a folder that a killed process leaves behind says it is
// unfinished (Codex round 3). The command names it when it refuses such a folder.
export const unfinished = 'DRAFT-NOT-FINISHED.txt';
const unfinishedText = 'ledger corrections --draft stopped before this draft was finished. Move out any file of your own, then delete this folder and run the command again.\n';

/** Whether folder holds the unfinished marker: a regular file of that name, not a folder or a link (Codex rounds 7 and 8). */
export function markerIn(folder) {
  try {
    return lstatSync(join(folder, unfinished)).isFile();
  } catch {
    return false;
  }
}

// The file system's identity of what is at path (device and inode, or file index on Windows),
// or undefined when nothing is there.
function identityAt(path) {
  try {
    const entry = lstatSync(path, { bigint: true });
    return { dev: entry.dev, ino: entry.ino, directory: entry.isDirectory() };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}
// On Windows, lstat reports device 0 while fstat on an open file reports the volume, so a device
// of 0 on either side is not compared; the inode (file index) still is.
const stillAt = (path, identity) => {
  const now = identityAt(path);
  if (now === undefined || now.ino !== identity.ino || now.directory !== identity.directory) return false;
  return now.dev === identity.dev || now.dev === 0n || identity.dev === 0n;
};

/**
 * Writes the files under out, which must not exist. out is created exclusively first, which
 * fails if anything is there (a folder, a file or a link, even one made since the command
 * checked), so a folder someone else made is never written into (Codex round 2). The files are
 * written straight inside it, each created, never overwritten.
 *
 * What a run leaves (Codex round 3): when it returns, out holds exactly the files, which is
 * checked before the marker is removed (Codex rounds 5 and 6). When a step
 * throws, what this call created is removed and out with it, so the same command can be run
 * again; what cannot be removed is left with DRAFT-NOT-FINISHED.txt beside it. A process killed part way can leave out behind; it then holds DRAFT-NOT-FINISHED.txt,
 * written before any other file and removed after the last, or nothing if it was killed before
 * that first write.
 *
 * The identity of out and of every folder this call creates inside it is kept from when it was
 * made, and checked (lstat: the same device and inode, so not a link put in its place) before
 * each folder or file is made under it and before anything under it is removed (Codex rounds 3
 * and 4). If out has been replaced (renamed away and another folder put there), nothing more is
 * written and nothing is removed. If a folder inside it has been replaced, nothing more is
 * written and nothing under that folder is removed. A file counts as created as soon as its
 * exclusive open succeeds, so a write that fails part way is removed too (Codex round 4).
 * Removal is one entry at a time, only entries this call created that are still the same
 * entries, folders only when empty; nothing is removed recursively, so a file another process
 * put inside out stays. When the rollback cannot remove everything, DRAFT-NOT-FINISHED.txt stays,
 * or is written again if it was moved away, but only into the folder this call made; the error
 * says whether it is there (Codex round 6).
 *
 * Known limit: these are path-based calls, so a swap in the instant between a check and the
 * next mkdir, open or removal is not caught.
 *
 * write(fd, text, path) writes one file's text to the open file, between(path) runs after
 * each file is closed, and removeOut(out) removes out at the end of a rollback; tests pass their
 * own to inject failures and races.
 */
export function writeDraft(out, files, write = (fd, text) => writeFileSync(fd, text), between = () => {}, removeOut = rmdirSync) {
  try {
    mkdirSync(out);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('The output folder appeared while the draft was written; choose a new folder.');
    throw error;
  }
  const mine = identityAt(out);
  if (!mine?.directory) throw new Error('The output folder was replaced while the draft was written; nothing was written to it.');
  // Everything this call created inside out, in order: [path, identity]; and the folders among them.
  const made = [];
  const folders = new Map();
  const marker = join(out, unfinished);
  const replaced = () => new Error('The output folder was replaced while the draft was written; nothing more was written to it and nothing in it was removed.');
  // The folder this call created, between out and path, that is no longer the one it created.
  const changedFolder = path => [...folders].find(([folder, identity]) => path.startsWith(folder + sep) && !stillAt(folder, identity));
  const guard = path => {
    if (!stillAt(out, mine)) throw replaced();
    if (changedFolder(path)) throw new Error('A folder inside the output folder was replaced while the draft was written; nothing more was written.');
  };
  const create = (relative, text) => {
    const names = relative.split('/');
    let at = out;
    for (const name of names.slice(0, -1)) {
      at = join(at, name);
      if (folders.has(at)) continue;
      guard(at);
      mkdirSync(at);
      const identity = identityAt(at);
      folders.set(at, identity);
      made.push([at, identity]);
    }
    const path = join(at, names.at(-1));
    guard(path);
    const fd = openSync(path, 'wx');
    try {
      const entry = fstatSync(fd, { bigint: true });
      made.push([path, { dev: entry.dev, ino: entry.ino, directory: false }]);
      write(fd, text, path);
    } finally {
      closeSync(fd);
    }
    between(path);
  };
  try {
    create(unfinished, unfinishedText);
    for (const [path, text] of files) create(path, text);
    guard(marker);
    if (!stillAt(marker, made[0][1])) throw new Error(`${unfinished} was changed while the draft was written.`);
    // Every folder and file this call made must still be in place before the draft is called
    // complete: a folder renamed away after its last file would otherwise go unnoticed (Codex
    // round 5).
    for (const [path, identity] of made.slice(1)) {
      if (!stillAt(path, identity)) throw new Error('A file or folder inside the output folder was moved or replaced while the draft was written.');
    }
    // Each file must still hold the bytes written: a file changed in place keeps its inode (Codex
    // round 7). Bytes, not decoded text, so a lone surrogate written as U+FFFD still matches
    // (Codex round 8).
    // Each file's identity is checked again right before its read, so a file swapped for a pipe
    // or a link is not read (Codex round 11).
    const madeAt = new Map(made);
    for (const [relative, text] of files) {
      const path = join(out, ...relative.split('/'));
      if (!stillAt(path, madeAt.get(path))) throw new Error('A file or folder inside the output folder was moved or replaced while the draft was written.');
      if (!readFileSync(path).equals(Buffer.from(text, 'utf8'))) throw new Error('A file inside the output folder was changed while the draft was written.');
    }
    // ...and nothing else may be beside them: out holds exactly the draft when this returns
    // (Codex round 6).
    const madePaths = new Set(made.map(([path]) => path));
    for (const folder of [out, ...folders.keys()]) {
      for (const name of readdirSync(folder)) {
        if (!madePaths.has(join(folder, name))) throw new Error('A file or folder that is not part of the draft appeared in the output folder while the draft was written.');
      }
    }
    // Checked again right before the unlink, so a marker replaced during the scans above is not
    // removed (Codex round 9); only the documented check-to-use instant is left.
    guard(marker);
    if (!stillAt(marker, made[0][1])) throw new Error(`${unfinished} was changed while the draft was written.`);
    unlinkSync(marker);
  } catch (error) {
    const ours = () => {
      try {
        return stillAt(out, mine);
      } catch {
        return false;
      }
    };
    if (!ours()) throw replaced();
    let complete = true;
    // Any step of the cleanup that fails (a folder made unreadable, say) leaves that entry and
    // goes on, so the marker is still restored below (Codex round 7).
    for (const [path, identity] of [...made].reverse()) {
      if (path === marker) continue;
      // out is checked before each removal: once it is moved or replaced (a link left in its
      // place would lead into the moved folder), nothing more is removed (Codex round 12).
      if (!ours()) {
        complete = false;
        break;
      }
      try {
        if (identityAt(path) === undefined && !changedFolder(path)) continue;
        if (changedFolder(path) || !stillAt(path, identity)) {
          complete = false;
          continue;
        }
        if (identity.directory) rmdirSync(path);
        else unlinkSync(path);
      } catch {
        complete = false;
      }
    }
    // The marker goes, and out with it, only when nothing else is left inside, and only if the
    // marker is still the one this call wrote: another process's file at that path stays (Codex
    // round 5).
    const ownMarker = made[0]?.[0] === marker ? made[0][1] : null;
    try {
      // The marker is checked after the scan of out, right before the unlink (Codex round 10).
      const empty = complete && ours() && readdirSync(out).every(name => name === unfinished);
      const markerNow = empty ? identityAt(marker) : undefined;
      const markerOk = markerNow === undefined || (ownMarker !== null && stillAt(marker, ownMarker));
      if (empty && markerOk) {
        if (!ours()) throw replaced();
        if (markerNow) unlinkSync(marker);
        // out is checked again right before it is removed, so a folder put in its place during
        // the scan is not removed (Codex round 11).
        if (!ours()) throw replaced();
        removeOut(out);
      } else {
        complete = false;
      }
    } catch {
      complete = false;
    }
    if (!complete) {
      // Whatever is left says it is unfinished: the marker is written again if it is gone (it was
      // moved away, or removed before out could not be; Codex rounds 5 and 6), but only into the
      // folder this call made, never into one put in its place (Codex round 6).
      if (!ours()) throw new Error(`${error.message} The output folder was moved or replaced during the cleanup; nothing more in it was removed or written.`, { cause: error });
      // A marker this call writes again counts only once its text is fully written: an empty one
      // would explain nothing (Codex round 12).
      let restored = null;
      try {
        if (identityAt(marker) === undefined) {
          restored = false;
          const fd = openSync(marker, 'wx');
          try {
            writeFileSync(fd, unfinishedText);
            restored = true;
          } finally {
            closeSync(fd);
          }
        }
      } catch {}
      // Only a file counts: a folder or link put at the marker's path is not the marker (Codex
      // rounds 7 and 8).
      if (restored !== false && markerIn(out)) throw new Error(`${error.message} The partial draft could not be removed entirely, so the output folder keeps ${unfinished}; move out any file of your own, then delete the folder by hand.`, { cause: error });
      throw new Error(`${error.message} The partial draft could not be removed entirely, and ${unfinished} could not be written into the output folder; move out any file of your own, then delete the folder by hand.`, { cause: error });
    }
    throw error;
  }
}
