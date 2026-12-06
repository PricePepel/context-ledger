// Card F3: one source for the project's skills. `skills/<name>/` holds SKILL.md and any
// scripts; Claude Code reads `.claude/skills/<name>/` and Codex reads `.agents/skills/<name>/`.
// `node scripts/skills.mjs` writes both copies; scripts/check.mjs runs skillFindings on the
// tracked files, so a copy that drifts from its source, or a bad name or description, fails.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalLabel } from '../src/text.mjs';

export const sourceRoot = 'skills';
export const copyRoots = ['.claude/skills', '.agents/skills'];
const nameRule = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const longestName = 64;
const longestDescription = 1024;
const regenerate = 'run node scripts/skills.mjs';
// Stored paths and names reach the terminal only through terminalLabel (Codex round 1).
const shown = text => terminalLabel(String(text));

// Bytes with CRLF read as LF, so a Windows checkout never reads as drift (eval clarification),
// and anything else, a BOM or bytes that are not UTF-8 included, still counts (Codex round 1).
function sameBytes(value) {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  const out = [];
  for (let index = 0; index < bytes.length; index += 1) {
    if (!(bytes[index] === 0x0d && bytes[index + 1] === 0x0a)) out.push(bytes[index]);
  }
  return Buffer.from(out);
}
const textOf = value => (typeof value === 'string' ? value : Buffer.from(value).toString('utf8'));

// A plain one-line value, or one in matching quotes. Block scalars (| or >) are refused, since
// only the marker would be read (Codex round 1).
// Anything else YAML would read as something other than text is refused too: null, ~, a list,
// a map, an anchor, an alias or a tag (Codex round 2).
function scalar(raw) {
  if (/^[|>][0-9+-]*$/u.test(raw)) return { error: 'use a one-line value, not a | or > block' };
  if (/^(?:null|~|true|false)$/iu.test(raw) || /^[[{&*!]/u.test(raw)) return { error: 'use plain text, or text in quotes' };
  const quoted = raw.match(/^(["'])(.*)\1$/u);
  return { value: quoted ? quoted[2] : raw };
}

/** The front matter of a SKILL.md: { name, description, body }, or { error } naming what is wrong. */
export function parseSkill(text) {
  const lines = textOf(text).replace(/\r\n/gu, '\n').split('\n');
  if (lines[0] !== '---') return { error: 'SKILL.md must start with a --- front matter line' };
  const end = lines.indexOf('---', 1);
  if (end === -1) return { error: 'SKILL.md front matter has no closing --- line' };
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const colon = line.indexOf(':');
    // Only top-level keys: an indented line belongs to a nested value (Codex round 2).
    if (colon <= 0 || /^\s/u.test(line)) continue;
    const key = line.slice(0, colon).trim();
    if (Object.hasOwn(fields, key) && (key === 'name' || key === 'description')) return { error: `${key} appears twice` };
    const parsed = scalar(line.slice(colon + 1).trim());
    if (parsed.error && (key === 'name' || key === 'description')) return { error: `${key}: ${parsed.error}` };
    fields[key] = parsed.value;
  }
  return { name: fields.name, description: fields.description, body: lines.slice(end + 1).join('\n') };
}

/** Problems with one skill's front matter, given the folder it sits in. */
export function skillProblems(folder, text) {
  const skill = parseSkill(text);
  if (skill.error) return [skill.error];
  const problems = [];
  if (typeof skill.name !== 'string' || !nameRule.test(skill.name)) problems.push('name must be a lowercase slug (letters, digits, single hyphens)');
  else if (skill.name.length > longestName) problems.push(`name must be at most ${longestName} characters`);
  else if (skill.name !== folder) problems.push(`name ${shown(skill.name)} must match its folder ${shown(folder)}`);
  if (typeof skill.description !== 'string' || skill.description.trim() === '') problems.push('description must not be empty');
  else if ([...skill.description].length > longestDescription) problems.push(`description must be at most ${longestDescription} characters`);
  return problems;
}

// "skills/review/SKILL.md" -> { root: 'skills', name: 'review', rest: 'SKILL.md' }.
function placeOf(path) {
  for (const root of [sourceRoot, ...copyRoots]) {
    if (path.startsWith(`${root}/`)) {
      const [name, ...rest] = path.slice(root.length + 1).split('/');
      if (name && rest.length > 0) return { root, name, rest: rest.join('/') };
    }
  }
  return null;
}

/**
 * Findings for the tracked files: a Map of path -> bytes or text. Each source skill must be
 * valid and each copy root must hold exactly the source's files with the same bytes.
 */
export function checkSkills(files) {
  const findings = [];
  const add = (path, rule, message) => findings.push({ path, line: 1, column: 1, rule, message });
  const trees = new Map([[sourceRoot, new Map()], ...copyRoots.map(root => [root, new Map()])]);
  for (const [path, value] of files) {
    const place = placeOf(path);
    if (!place) continue;
    const tree = trees.get(place.root);
    if (!tree.has(place.name)) tree.set(place.name, new Map());
    tree.get(place.name).set(place.rest, value);
  }
  const sources = trees.get(sourceRoot);
  for (const [name, source] of sources) {
    if (!source.has('SKILL.md')) {
      add(`${sourceRoot}/${name}`, 'skill', 'a skill folder needs a SKILL.md');
      continue;
    }
    for (const problem of skillProblems(name, source.get('SKILL.md'))) add(`${sourceRoot}/${name}/SKILL.md`, 'skill', problem);
  }
  for (const root of copyRoots) {
    const copies = trees.get(root);
    for (const [name, source] of sources) {
      const copy = copies.get(name) ?? new Map();
      for (const [rest, value] of source) {
        const from = shown(`${sourceRoot}/${name}/${rest}`);
        if (!copy.has(rest)) add(`${root}/${name}/${rest}`, 'skill-copy', `missing copy of ${from}; ${regenerate}`);
        else if (!sameBytes(copy.get(rest)).equals(sameBytes(value))) add(`${root}/${name}/${rest}`, 'skill-copy', `differs from ${from}; ${regenerate}`);
      }
      for (const rest of copy.keys()) {
        if (!source.has(rest)) add(`${root}/${name}/${rest}`, 'skill-copy', `no such file in ${shown(`${sourceRoot}/${name}`)}; ${regenerate}`);
      }
    }
    for (const name of copies.keys()) {
      if (!sources.has(name)) add(`${root}/${name}`, 'skill-copy', `no source skill ${shown(`${sourceRoot}/${name}`)}; ${regenerate}`);
    }
  }
  return findings;
}

/** checkSkills over scripts/check.mjs's loaded [path, bytes] pairs, keeping only skill paths. */
export function skillFindings(loaded) {
  const roots = [sourceRoot, ...copyRoots].map(root => `${root}/`);
  return checkSkills(new Map(loaded.filter(([path]) => roots.some(root => path.startsWith(root)))));
}

function filesUnder(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else if (entry.isFile()) found.push(path);
    else throw new Error(`skills: ${shown(path)} is not a file or folder`);
  }
  return found;
}

const folders = path => {
  try {
    return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

// Every folder from root down to path must be a real folder or absent: a link or junction
// could lead the generator outside the folders it may change (Codex round 1, High).
function refuseLinks(root, path) {
  let at = root;
  for (const part of relative(root, path).split(/[\\/]/u)) {
    at = join(at, part);
    let stat;
    try { stat = lstatSync(at); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`skills: ${shown(relative(root, at))} is not a plain folder; nothing was changed`);
  }
}

// Copy folders git tracks; an untracked folder under a copy root is someone's own and is kept.
// When git cannot list them (not a repository, or git refuses it), nothing is removed and the
// caller says so (Codex round 2: a silent empty list hid stale copies).
function trackedCopies(root, copyRoot) {
  try {
    const listed = execFileSync('git', ['ls-files', '-z', '--', copyRoot], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return new Set(listed.split('\0').filter(Boolean).map(path => path.slice(copyRoot.length + 1).split('/')[0]));
  } catch {
    return null;
  }
}

// A copy folder itself must not be a link either (Codex round 2: R1 covered only its parents).
function refuseLinkAt(root, path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new Error(`skills: ${shown(relative(root, path))} is not a plain folder; nothing was changed`);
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
    if (hadOld) rename(aside, to);
    throw error;
  }
  if (hadOld) rmSync(aside, { recursive: true, force: true });
}

/**
 * Writes every copy from the sources under root and removes tracked copies with no source.
 * Every source and every destination is checked first, so a bad source or a link changes
 * nothing (Codex rounds 1 and 2). Each copy is built in a new staging folder of its own and
 * swapped in. Only `<copy root>/<name>/` folders and the staging folders are touched;
 * nothing else under .claude/ or .agents/ is read or changed.
 */
export function generateSkills(root, { rename = renameSync } = {}) {
  refuseLinks(root, join(root, sourceRoot));
  const names = folders(join(root, sourceRoot));
  const plan = names.map(name => {
    const from = join(root, sourceRoot, name);
    let text;
    try { text = readFileSync(join(from, 'SKILL.md')); } catch { throw new Error(`skills: ${shown(`${sourceRoot}/${name}`)} has no readable SKILL.md; nothing was changed`); }
    const problems = skillProblems(name, text);
    if (problems.length) throw new Error(`skills: ${shown(`${sourceRoot}/${name}/SKILL.md`)}: ${problems.join('; ')}; nothing was changed`);
    return { name, files: filesUnder(from).map(file => [relative(from, file), readFileSync(file)]) };
  });
  const tracked = new Map(copyRoots.map(copyRoot => [copyRoot, trackedCopies(root, copyRoot)]));
  const stale = copyRoot => folders(join(root, copyRoot)).filter(name => !names.includes(name) && tracked.get(copyRoot)?.has(name));
  for (const copyRoot of copyRoots) {
    refuseLinks(root, join(root, copyRoot));
    for (const name of [...names, ...stale(copyRoot)]) refuseLinkAt(root, join(root, copyRoot, name));
  }
  const removed = [];
  for (const copyRoot of copyRoots) {
    for (const name of stale(copyRoot)) {
      rmSync(join(root, copyRoot, name), { recursive: true, force: true });
      removed.push(`${copyRoot}/${name}`);
    }
    mkdirSync(join(root, copyRoot), { recursive: true });
    for (const { name, files } of plan) {
      // A new folder of its own: an existing folder with any name is never reused or removed.
      const building = mkdtempSync(join(root, copyRoot, '.skills-new-'));
      try {
        for (const [rest, bytes] of files) {
          mkdirSync(dirname(join(building, rest)), { recursive: true });
          writeFileSync(join(building, rest), bytes);
        }
        swapIn(building, join(root, copyRoot, name), rename);
      } finally {
        rmSync(building, { recursive: true, force: true });
      }
    }
  }
  const unlisted = copyRoots.filter(copyRoot => tracked.get(copyRoot) === null);
  return { written: names, removed, warning: unlisted.length ? `git could not list the tracked copies in ${unlisted.join(' and ')}, so no stale copy was removed there` : null };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(fileURLToPath(new URL('.', import.meta.url)), '..'));
  try {
    if (!lstatSync(join(root, sourceRoot), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`skills: no ${sourceRoot} folder in ${shown(root)}`);
    const { written, removed, warning } = generateSkills(root);
    console.log(`skills: ${written.length} written to ${copyRoots.join(' and ')}${removed.length ? `, ${removed.length} stale removed` : ''}`);
    if (warning) console.error(`skills: ${warning}`);
  } catch (error) {
    // A file system error can quote a stored path, so the whole message is escaped (Codex round 2).
    console.error(shown(error.message));
    process.exitCode = 1;
  }
}
