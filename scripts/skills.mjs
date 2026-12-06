// Card F3: one source for the project's skills. `skills/<name>/` holds SKILL.md and any
// scripts; Claude Code reads `.claude/skills/<name>/` and Codex reads `.agents/skills/<name>/`.
// `node scripts/skills.mjs` writes both copies; scripts/check.mjs runs skillFindings on the
// tracked files, so a copy that drifts from its source, or a bad name or description, fails.
import { lstatSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalLabel } from '../src/text.mjs';
import { filesUnder, refuseLinkAt, refuseLinks, removeTracked, sourceFolders, stageAll, swapAll, trackedFiles } from './skills-files.mjs';

export const sourceRoot = 'skills';
export const copyRoots = ['.claude/skills', '.agents/skills'];
const nameRule = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
// A folder Windows cannot create or check out (code-reviewer round, nit).
const windowsReserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/u;
const longestName = 64;
const longestDescription = 1024;
const regenerate = 'run node scripts/skills.mjs';
// Stored paths and names reach the terminal only through terminalLabel (Codex round 1).
const shown = text => terminalLabel(String(text));
// Only these are text, so only these may differ by CRLF; any other file compares byte for
// byte (code-reviewer round, nit).
const textFile = /\.(?:md|mjs|js|json|txt|yml|yaml)$/iu;

// Bytes with CRLF read as LF, so a Windows checkout never reads as drift (eval clarification),
// and anything else, a BOM or bytes that are not UTF-8 included, still counts (Codex round 1).
function sameBytes(value, path) {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  if (!textFile.test(path)) return bytes;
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
  // A value that opens a quote must close it at the end; YAML refuses "abc (code-reviewer round).
  if (/^["']/u.test(raw)) {
    const quoted = raw.match(/^(["'])(.*)\1$/u);
    return quoted ? { value: quoted[2] } : { error: 'close the quote at the end of the value, or leave it unquoted' };
  }
  // YAML drops " # ..." from a plain value, so it would not be the text we read.
  if (/(?:^|\s)#/u.test(raw)) return { error: 'no trailing comments: remove the # part, or put the whole value in quotes' };
  return { value: raw };
}

/** The front matter of a SKILL.md: { name, description, body }, or { error } naming what is wrong. */
export function parseSkill(text) {
  const lines = textOf(text).replace(/\r\n/gu, '\n').split('\n');
  if (lines[0] !== '---') return { error: 'SKILL.md must start with a --- front matter line' };
  // Trailing spaces after the closing --- are allowed, as YAML front matter readers allow them.
  const end = lines.findIndex((line, index) => index > 0 && /^---[ \t]*$/u.test(line));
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
  else if (windowsReserved.test(skill.name)) problems.push('name must not be a name Windows reserves (con, prn, aux, nul, com1 to com9, lpt1 to lpt9)');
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
        else if (!sameBytes(copy.get(rest), rest).equals(sameBytes(value, rest))) add(`${root}/${name}/${rest}`, 'skill-copy', `differs from ${from}; ${regenerate}`);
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

// The tracked copy folders under one copy root with no source, as a Map of name -> the tracked
// files in it. Only folders that exist are listed; a tracked file directly under the copy root
// is not a copy folder.
function staleCopies(root, copyRoot, files, names) {
  const stale = new Map();
  for (const path of files ?? []) {
    const [name, ...rest] = path.split('/');
    if (names.includes(name) || rest.length === 0 || !lstatSync(join(root, copyRoot, name), { throwIfNoEntry: false })) continue;
    if (!stale.has(name)) stale.set(name, []);
    stale.get(name).push(rest.join('/'));
  }
  return stale;
}

/**
 * Writes every copy from the sources under root and removes tracked copies with no source.
 * Every source and every destination is checked first, and every copy is built in a staging
 * folder of its own before any copy is touched, so a bad source, a link or a failed build
 * changes nothing (Codex rounds 1 and 2, code-reviewer round). The staged copies are then
 * swapped in one by one; if a swap fails, that copy keeps its old version and the error names
 * the copies already updated. Stale copies are removed last. Only `<copy root>/<name>/` folders
 * and the staging folders are touched; nothing else under .claude/ or .agents/ is changed.
 */
export function generateSkills(root, { rename = renameSync } = {}) {
  refuseLinks(root, join(root, sourceRoot));
  const names = sourceFolders(root, sourceRoot);
  const plan = names.map(name => {
    const from = join(root, sourceRoot, name);
    let text;
    try { text = readFileSync(join(from, 'SKILL.md')); } catch { throw new Error(`skills: ${shown(`${sourceRoot}/${name}`)} has no readable SKILL.md; nothing was changed`); }
    const problems = skillProblems(name, text);
    if (problems.length) throw new Error(`skills: ${shown(`${sourceRoot}/${name}/SKILL.md`)}: ${problems.join('; ')}; nothing was changed`);
    return { name, files: filesUnder(from).map(file => ({ rest: relative(from, file), bytes: readFileSync(file), mode: statSync(file).mode })) };
  });
  const tracked = new Map(copyRoots.map(copyRoot => [copyRoot, trackedFiles(root, copyRoot)]));
  const stale = new Map(copyRoots.map(copyRoot => [copyRoot, staleCopies(root, copyRoot, tracked.get(copyRoot), names)]));
  for (const copyRoot of copyRoots) {
    refuseLinks(root, join(root, copyRoot));
    for (const name of [...names, ...stale.get(copyRoot).keys()]) refuseLinkAt(root, join(root, copyRoot, name));
    for (const [name, rests] of stale.get(copyRoot)) {
      for (const rest of rests) refuseLinks(root, dirname(join(root, copyRoot, name, rest)));
    }
  }
  swapAll(stageAll(root, copyRoots, plan), rename, regenerate);
  const removed = [];
  const kept = [];
  for (const copyRoot of copyRoots) {
    for (const [name, rests] of stale.get(copyRoot)) {
      (removeTracked(join(root, copyRoot, name), rests) ? removed : kept).push(`${copyRoot}/${name}`);
    }
  }
  const unlisted = copyRoots.filter(copyRoot => tracked.get(copyRoot) === null);
  const warnings = [
    ...(unlisted.length ? [`git could not list the tracked copies in ${unlisted.join(' and ')}, so no stale copy was removed there`] : []),
    ...kept.map(folder => `${folder} was kept with its tracked files removed, because it holds files git does not track`),
  ];
  return { written: names, removed, kept, warning: warnings.length ? warnings.join('; ') : null };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(fileURLToPath(new URL('.', import.meta.url)), '..'));
  try {
    if (!lstatSync(join(root, sourceRoot), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`skills: no ${sourceRoot} folder in ${shown(root)}`);
    const { written, removed, warning } = generateSkills(root);
    console.log(`skills: ${written.length} written to ${copyRoots.join(' and ')}${removed.length ? `, ${removed.length} stale removed` : ''}`);
    if (warning) console.error(shown(`skills: ${warning}`));
  } catch (error) {
    // A file system error can quote a stored path, so the whole message is escaped (Codex round 2).
    console.error(shown(error.message));
    process.exitCode = 1;
  }
}
