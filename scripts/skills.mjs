// Card F3: one source for the project's skills. `skills/<name>/` holds SKILL.md and any
// scripts; Claude Code reads `.claude/skills/<name>/` and Codex reads `.agents/skills/<name>/`.
// `node scripts/skills.mjs` writes both copies; scripts/check.mjs runs skillFindings on the
// tracked files, so a copy that drifts from its source, or a bad name or description, fails.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
function scalar(raw) {
  if (/^[|>][+-]?$/u.test(raw)) return { error: 'use a one-line value, not a | or > block' };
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
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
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
function trackedCopies(root, copyRoot) {
  try {
    const listed = execFileSync('git', ['ls-files', '-z', '--', copyRoot], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return new Set(listed.split('\0').filter(Boolean).map(path => path.slice(copyRoot.length + 1).split('/')[0]));
  } catch {
    return new Set();
  }
}

/**
 * Writes every copy from the sources under root and removes tracked copies with no source.
 * Every source is checked first, and each copy is built beside its old one and swapped in,
 * so a bad source changes nothing (Codex round 1). Only `<copy root>/<name>/` folders are
 * touched; nothing else under .claude/ or .agents/ is read or changed.
 */
export function generateSkills(root) {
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
  const removed = [];
  for (const copyRoot of copyRoots) refuseLinks(root, join(root, copyRoot));
  for (const copyRoot of copyRoots) {
    const tracked = trackedCopies(root, copyRoot);
    for (const name of folders(join(root, copyRoot))) {
      if (!names.includes(name) && tracked.has(name)) {
        rmSync(join(root, copyRoot, name), { recursive: true, force: true });
        removed.push(`${copyRoot}/${name}`);
      }
    }
    for (const { name, files } of plan) {
      const to = join(root, copyRoot, name);
      const building = join(root, copyRoot, `.${name}.building`);
      rmSync(building, { recursive: true, force: true });
      try {
        for (const [rest, bytes] of files) {
          mkdirSync(dirname(join(building, rest)), { recursive: true });
          writeFileSync(join(building, rest), bytes);
        }
        rmSync(to, { recursive: true, force: true });
        renameSync(building, to);
      } finally {
        rmSync(building, { recursive: true, force: true });
      }
    }
  }
  return { written: names, removed };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(fileURLToPath(new URL('.', import.meta.url)), '..'));
  try {
    if (!lstatSync(join(root, sourceRoot), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`skills: no ${sourceRoot} folder in ${shown(root)}`);
    const { written, removed } = generateSkills(root);
    console.log(`skills: ${written.length} written to ${copyRoots.join(' and ')}${removed.length ? `, ${removed.length} stale removed` : ''}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
