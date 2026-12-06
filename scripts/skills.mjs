// Card F3: one source for the project's skills. `skills/<name>/` holds SKILL.md and any
// scripts; Claude Code reads `.claude/skills/<name>/` and Codex reads `.agents/skills/<name>/`.
// `node scripts/skills.mjs` writes both copies; scripts/check.mjs runs checkSkills on the
// tracked files, so a copy that drifts from its source, or a bad name or description, fails.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sourceRoot = 'skills';
export const copyRoots = ['.claude/skills', '.agents/skills'];
const nameRule = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const longestName = 64;
const longestDescription = 1024;
const regenerate = 'run node scripts/skills.mjs';

// CRLF counts as LF, so a Windows checkout never reads as drift (eval clarification).
const sameText = text => text.replace(/\r\n/gu, '\n');

/** The front matter of a SKILL.md: { name, description, body }, or { error } naming what is wrong. */
export function parseSkill(text) {
  const lines = sameText(text).split('\n');
  if (lines[0] !== '---') return { error: 'SKILL.md must start with a --- front matter line' };
  const end = lines.indexOf('---', 1);
  if (end === -1) return { error: 'SKILL.md front matter has no closing --- line' };
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const colon = line.indexOf(':');
    if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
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
  else if (skill.name !== folder) problems.push(`name ${skill.name} must match its folder ${folder}`);
  if (typeof skill.description !== 'string' || skill.description === '') problems.push('description must not be empty');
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
 * Findings for the tracked files: a Map of path -> text. Each source skill must be valid and
 * each copy root must hold exactly the source's files with the same text.
 */
export function checkSkills(files) {
  const findings = [];
  const add = (path, rule, message) => findings.push({ path, line: 1, column: 1, rule, message });
  const trees = new Map([[sourceRoot, new Map()], ...copyRoots.map(root => [root, new Map()])]);
  for (const [path, text] of files) {
    const place = placeOf(path);
    if (!place) continue;
    const tree = trees.get(place.root);
    if (!tree.has(place.name)) tree.set(place.name, new Map());
    tree.get(place.name).set(place.rest, text);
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
      for (const [rest, text] of source) {
        const path = `${root}/${name}/${rest}`;
        if (!copy.has(rest)) add(path, 'skill-copy', `missing copy of ${sourceRoot}/${name}/${rest}; ${regenerate}`);
        else if (sameText(copy.get(rest)) !== sameText(text)) add(path, 'skill-copy', `differs from ${sourceRoot}/${name}/${rest}; ${regenerate}`);
      }
      for (const rest of copy.keys()) {
        if (!source.has(rest)) add(`${root}/${name}/${rest}`, 'skill-copy', `no such file in ${sourceRoot}/${name}; ${regenerate}`);
      }
    }
    for (const name of copies.keys()) {
      if (!sources.has(name)) add(`${root}/${name}`, 'skill-copy', `no source skill ${sourceRoot}/${name}; ${regenerate}`);
    }
  }
  return findings;
}

/** checkSkills over scripts/check.mjs's loaded [path, bytes] pairs, keeping only skill paths. */
export function skillFindings(loaded) {
  const roots = [sourceRoot, ...copyRoots].map(root => `${root}/`);
  const files = loaded.filter(([path]) => roots.some(root => path.startsWith(root)));
  return checkSkills(new Map(files.map(([path, bytes]) => [path, new TextDecoder('utf-8').decode(bytes)])));
}

function filesUnder(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else if (entry.isFile()) found.push(path);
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

/**
 * Writes every copy from the sources under root and removes copies with no source. Only
 * `<copy root>/<name>/` folders are touched; nothing else under .claude/ or .agents/ is
 * read or changed (eval clarification). Returns the names written and removed.
 */
export function generateSkills(root) {
  const names = folders(join(root, sourceRoot)).filter(name => nameRule.test(name));
  const removed = [];
  for (const copyRoot of copyRoots) {
    for (const name of folders(join(root, copyRoot))) {
      if (!names.includes(name) && nameRule.test(name)) {
        rmSync(join(root, copyRoot, name), { recursive: true, force: true });
        removed.push(`${copyRoot}/${name}`);
      }
    }
    for (const name of names) {
      const from = join(root, sourceRoot, name);
      const to = join(root, copyRoot, name);
      rmSync(to, { recursive: true, force: true });
      for (const file of filesUnder(from)) {
        const target = join(to, relative(from, file));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(file));
      }
    }
  }
  return { written: names, removed };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(fileURLToPath(new URL('.', import.meta.url)), '..'));
  if (!statSync(join(root, sourceRoot), { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`skills: no ${sourceRoot}${sep} folder in ${root}`);
    process.exitCode = 1;
  } else {
    const { written, removed } = generateSkills(root);
    console.log(`skills: ${written.length} written to ${copyRoots.join(' and ')}${removed.length ? `, ${removed.length} stale removed` : ''}`);
  }
}
