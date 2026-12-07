// Card F3: one source for the project's skills. `skills/<name>/` holds SKILL.md and any
// scripts; Claude Code reads `.claude/skills/<name>/` and Codex reads `.agents/skills/<name>/`.
// `node scripts/skills.mjs` writes both copies; scripts/check.mjs runs skillFindings on the
// tracked files, so a copy that drifts from its source, or a bad name or description, fails.
import { lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalLabel } from '../src/text.mjs';
import { filesUnder, refuseLinkAt, refuseLinks, removeTracked, sameEntry, sourceFolders, stageAll, swapAll, trackedFiles } from './skills-files.mjs';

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
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// What a YAML 1.1 or 1.2 reader types as something other than text when it is written plain:
// null, a boolean, a number (sexagesimal 1:20 included), a date or time, or a merge key.
const nonText = [
  /^(?:null|~|<<|=)$/iu,
  /^(?:true|false|yes|no|on|off|y|n)$/iu,
  /^[-+]?(?:\.inf|\.nan)$/iu,
  /^[-+]?(?:0b[01_]+|0o?[0-7_]+|0x[0-9a-f_]+|[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?)$/iu,
  /^[-+]?(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9_]+)(?:e[-+]?[0-9]+)?$/iu,
  /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:(?:t|[ \t]+)[0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:z|[-+][0-9]{1,2}(?::?[0-9]{2})?))?)?$/iu,
];

// The characters YAML takes as the end of a line, besides the newline the text is split on.
const yamlBreak = new RegExp(`[\\r\\p{Zl}\\p{Zp}${String.fromCodePoint(0x85)}]`, 'u');
// What a YAML reader refuses to read at all, or reads as a line break: control characters other
// than the tab, U+2028, U+2029, the non-characters U+FFFE and U+FFFF, and lone surrogates (Codex
// rounds 7 and 9).
const yamlUnprintable = new RegExp(`(?!\\t)\\p{Cc}|[\\p{Zl}\\p{Zp}\\p{Cs}${String.fromCodePoint(0xfffe)}${String.fromCodePoint(0xffff)}]`, 'u');

// One line of front matter text, read only when a YAML reader would read the same string; any
// other value is refused with a message saying how to write it. This is an allow-list of the
// forms YAML reads as a plain string (Codex rounds 1 and 2, the code-reviewer round and Codex
// round 3 each found another form a deny-list missed).
function scalar(raw) {
  // A plain value starting with | or > is always a block to YAML, or an error (Codex round 7).
  if (/^[|>]/u.test(raw)) return { error: 'use a one-line value, not a | or > block' };
  // Single quotes: '' is a quote, and any other ' ends the value (Codex round 3).
  if (raw.startsWith("'")) {
    const quoted = raw.match(/^'((?:[^']|'')*)'$/u);
    return quoted ? { value: quoted[1].replace(/''/gu, "'") } : { error: "close the quote at the end of the value (write '' for a quote inside it), or leave it unquoted" };
  }
  // Double quotes: no backslash escapes, since "\t" would be read as a tab (Codex round 3).
  if (raw.startsWith('"')) {
    const quoted = raw.match(/^"([^"\\]*)"$/u);
    if (quoted) return { value: quoted[1] };
    return { error: /^"[^"]*"$/u.test(raw) ? 'no backslash escapes in quotes: write the text itself' : 'close the quote at the end of the value, or leave it unquoted' };
  }
  // A plain value may not start with a YAML indicator: a list, a map, an anchor, an alias, a tag,
  // a directive or a reserved character (Codex round 2), or "- ", "? " or ": ".
  if (/^(?:[[\]{},&*!%@`]|[-?:](?:\s|$))/u.test(raw)) return { error: 'use text in quotes: a value starting with this character is not plain text in YAML' };
  // YAML drops " # ..." from a plain value, so it would not be the text we read.
  if (/(?:^|\s)#/u.test(raw)) return { error: 'no trailing comments: remove the # part, or put the whole value in quotes' };
  // "a: b" in a plain value is a YAML error (Codex round 3).
  if (/:(?:\s|$)/u.test(raw)) return { error: 'use text in quotes: a colon followed by a space is not plain text in YAML' };
  if (nonText.some(rule => rule.test(raw))) return { error: 'use text in quotes: YAML reads this value as a number, a date, a boolean or null' };
  return { value: raw };
}

/** The front matter of a SKILL.md: { name, description, body }, or { error } naming what is wrong. */
export function parseSkill(text) {
  // Bytes that are not UTF-8 would be replaced by U+FFFD here and pass, while the copy keeps the
  // bytes and a YAML reader refuses them (Codex round 10).
  let decoded;
  try {
    decoded = typeof text === 'string' ? text : strictUtf8.decode(text);
  } catch {
    return { error: 'SKILL.md is not valid UTF-8' };
  }
  const lines = decoded.replace(/\r\n/gu, '\n').split('\n');
  if (lines[0] !== '---') return { error: 'SKILL.md must start with a --- front matter line' };
  // Trailing spaces after the closing --- are allowed, as YAML front matter readers allow them.
  const end = lines.findIndex((line, index) => index > 0 && /^---[ \t]*$/u.test(line));
  if (end === -1) return { error: 'SKILL.md front matter has no closing --- line' };
  // One fixed format, so the checker and a YAML reader can't read two different texts. That
  // mismatch caused findings in rounds 2 to 5. Every line is blank, a comment, or `key: value` on
  // one line with a plain key at column 0. Nested, continued and quoted-key lines are refused, and
  // so is a key that appears twice: YAML readers refuse that or keep the later one (Codex round 5).
  // Only the ASCII space and tab are white space here, as in YAML; any other space character is text
  // (Codex round 6).
  // First the shape of every line, then the values, so a nested or continued line is reported as
  // such even after an empty `key:` line (Codex round 7).
  const pairs = [];
  for (const [index, line] of lines.slice(1, end).entries()) {
    // YAML starts a new line at a bare CR, U+0085, U+2028 or U+2029, so a comment holding one could
    // hide a field from this checker. They are refused on every line, comments included (Codex round 8).
    if (yamlBreak.test(line)) return { error: `front matter line ${index + 2}: no line break characters other than a plain newline` };
    // A blank line, or a comment at column 0 or indented with spaces only: YAML refuses a tab
    // before a comment there (Codex rounds 5 and 6).
    if (/^ *$/u.test(line)) continue;
    // YAML refuses a tab on an otherwise blank line inside the mapping (Codex round 10).
    if (/^[ \t]*$/u.test(line)) return { error: `front matter line ${index + 2}: no tabs on a blank line` };
    if (/^ *#/u.test(line)) {
      // YAML refuses the whole file for one such character, comment or not (Codex round 9).
      if (yamlUnprintable.test(line)) return { error: `front matter line ${index + 2}: no control characters, even in a comment` };
      continue;
    }
    // [^\n] rather than ., which stops at U+2028 and U+2029, so those reach the value check below.
    // A space, not a tab, separates the key from its value: some YAML readers refuse the tab
    // (Codex round 11).
    const pair = line.match(/^([A-Za-z][A-Za-z0-9_-]*):(?: +([^\n]*?))? *$/u);
    if (!pair) return { error: `front matter line ${index + 2}: write each field as key: value on one line, with a plain key at the start of the line and a space after the colon (no indented, continued or quoted-key lines)` };
    // YAML refuses a plain key longer than 1,024 characters; a key this long is no real field
    // (Codex round 11).
    if (pair[1].length > 128) return { error: `front matter line ${index + 2}: a key is at most 128 characters` };
    // A | or > block is named as such, before its indented lines are reported as continued.
    if (/^[|>]/u.test(pair[2] ?? '')) return { error: `${pair[1]}: use a one-line value, not a | or > block` };
    pairs.push([pair[1], pair[2] ?? '']);
  }
  const fields = {};
  for (const [key, raw] of pairs) {
    // A key such as true, Yes or null is a boolean or null to YAML, so `true:` and `True:` would be
    // one key there and two here (Codex round 8).
    if (nonText.some(rule => rule.test(key))) return { error: `${key}: use a key YAML reads as text, not a boolean or null` };
    if (Object.hasOwn(fields, key)) return { error: `${key} appears twice` };
    // An empty value is null to a YAML reader, not text. An empty name or description is reported
    // by skillProblems as missing; any other field is refused here (Codex round 7).
    if (raw === '' && key !== 'name' && key !== 'description') return { error: `${key}: give it a value, or write '' for empty text` };
    // PyYAML's SafeLoader refuses a tab in a plain value, at its end included (Codex round 12).
    if (raw.includes('\t')) return { error: `${key}: no tabs in the value` };
    // A value that starts or ends with another space character (U+00A0 and the like) would be
    // checked trimmed, but YAML keeps it (Codex round 6).
    if (/^\p{White_Space}|\p{White_Space}$/u.test(raw)) return { error: `${key}: no space characters other than plain spaces at the start or end of the value` };
    // YAML reads U+0085, U+2028 and U+2029 as line breaks and refuses other control characters,
    // anywhere in the value (Codex round 7; the tab is refused above). The name has its own, stricter
    // slug rule, which already refuses these with a clearer message.
    if (key !== 'name' && yamlUnprintable.test(raw)) return { error: `${key}: no line break or control characters in the value` };
    // Every field is held to the same plain-text rules, so no field can make a YAML reader read
    // a list, a map or an error instead (Codex round 6).
    const parsed = scalar(raw);
    if (parsed.error) return { error: `${key}: ${parsed.error}` };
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

// "skills/review/SKILL.md" -> { root: 'skills', name: 'review', rest: 'SKILL.md' }; an entry
// directly under a root, such as "skills/README.md", has rest ''.
function placeOf(path) {
  for (const root of [sourceRoot, ...copyRoots]) {
    if (path.startsWith(`${root}/`)) {
      const [name, ...rest] = path.slice(root.length + 1).split('/');
      if (name) return { root, name, rest: rest.join('/') };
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
  const direct = [];
  for (const [path, value] of files) {
    const place = placeOf(path);
    if (!place) continue;
    if (place.rest === '') {
      direct.push(place);
      continue;
    }
    const tree = trees.get(place.root);
    if (!tree.has(place.name)) tree.set(place.name, new Map());
    tree.get(place.name).set(place.rest, value);
  }
  const sources = trees.get(sourceRoot);
  // The generator refuses a file or link directly under skills/, and a file where a copy folder
  // belongs blocks it, so the checker reports both (Codex round 3; the generator rule is R15).
  for (const { root, name } of direct) {
    const path = `${root}/${name}`;
    if (root === sourceRoot) add(path, 'skill', `each entry in ${sourceRoot} must be a skill folder, not a file or link; move it into a skill folder or remove it`);
    else {
      // Compared without case: on a case-insensitive checkout a file named Review blocks the
      // review copy just the same (Codex round 4; R23 is the generator's side).
      // When the copy folder itself is tracked too, the checkout keeps the two apart, so nothing is
      // blocked (Codex round 5).
      const blocked = [...sources.keys()].find(source => source.toLowerCase() === name.toLowerCase());
      if (blocked !== undefined && !trees.get(root).has(blocked)) add(path, 'skill-copy', `a file stands where the copy of ${shown(`${sourceRoot}/${blocked}`)} belongs (names that differ only in case are one entry on Windows and macOS); remove it, then ${regenerate}`);
    }
  }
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
// is not a copy folder. A folder that is a live copy on disk under another spelling (Review for
// review on a case-insensitive file system) is not stale: removing its files would remove the
// copy just written (Codex round 3).
function staleCopies(root, copyRoot, files, names) {
  const stale = new Map();
  const at = join(root, copyRoot);
  for (const path of files ?? []) {
    const [name, ...rest] = path.split('/');
    if (names.includes(name) || rest.length === 0 || !lstatSync(join(at, name), { throwIfNoEntry: false })) continue;
    if (names.some(live => sameEntry(join(at, name), join(at, live)))) continue;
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
 * swapped in one by one, skipping any copy already up to date; if a swap fails, the error says
 * what state that copy and the others are in. Stale copies are removed last. Only
 * `<copy root>/<name>/` folders and the staging folders are touched; nothing else under
 * .claude/ or .agents/ is changed. io replaces rename, remove or writeFile in tests.
 */
export function generateSkills(root, { rename = renameSync, remove = rmSync, writeFile = writeFileSync } = {}) {
  const io = { rename, remove, writeFile };
  refuseLinks(root, join(root, sourceRoot));
  const names = sourceFolders(root, sourceRoot);
  const plan = names.map(name => {
    const from = join(root, sourceRoot, name);
    const skillFile = `${sourceRoot}/${name}/SKILL.md`;
    // Checked before it is read: a link is not followed, and a FIFO, which would block the run,
    // is never opened (Codex round 3).
    const stat = lstatSync(join(from, 'SKILL.md'), { throwIfNoEntry: false });
    if (!stat) throw new Error(`skills: ${shown(`${sourceRoot}/${name}`)} has no readable SKILL.md; nothing was changed`);
    if (!stat.isFile()) throw new Error(`skills: ${shown(skillFile)} is not a plain file (a link, folder or device is refused); nothing was changed`);
    const paths = filesUnder(from);
    let text;
    try { text = readFileSync(join(from, 'SKILL.md')); } catch { throw new Error(`skills: ${shown(`${sourceRoot}/${name}`)} has no readable SKILL.md; nothing was changed`); }
    const problems = skillProblems(name, text);
    if (problems.length) throw new Error(`skills: ${shown(skillFile)}: ${problems.join('; ')}; nothing was changed`);
    return { name, files: paths.map(file => ({ rest: relative(from, file), bytes: readFileSync(file), mode: statSync(file).mode })) };
  });
  const tracked = new Map(copyRoots.map(copyRoot => [copyRoot, trackedFiles(root, copyRoot)]));
  const stale = new Map(copyRoots.map(copyRoot => [copyRoot, staleCopies(root, copyRoot, tracked.get(copyRoot).files, names)]));
  for (const copyRoot of copyRoots) {
    refuseLinks(root, join(root, copyRoot));
    for (const name of [...names, ...stale.get(copyRoot).keys()]) refuseLinkAt(root, join(root, copyRoot, name));
    for (const [name, rests] of stale.get(copyRoot)) {
      for (const rest of rests) refuseLinks(root, dirname(join(root, copyRoot, name, rest)));
    }
  }
  const { swapped, leftovers } = swapAll(stageAll(root, copyRoots, plan, io), io, regenerate);
  const removed = [];
  const kept = [];
  for (const copyRoot of copyRoots) {
    for (const [name, rests] of stale.get(copyRoot)) {
      (removeTracked(join(root, copyRoot, name), rests) ? removed : kept).push(`${copyRoot}/${name}`);
    }
  }
  const unlisted = new Map();
  for (const copyRoot of copyRoots) {
    const { problem } = tracked.get(copyRoot);
    if (problem) unlisted.set(problem, [...(unlisted.get(problem) ?? []), copyRoot]);
  }
  const warnings = [
    ...[...unlisted].map(([problem, where]) => `${problem} in ${where.join(' and ')}, so no stale copy was removed there`),
    ...kept.map(folder => `${folder} was kept with its tracked files removed, because it holds files git does not track`),
    ...leftovers,
  ];
  return { written: names, swapped, removed, kept, warning: warnings.length ? warnings.join('; ') : null };
}

/** The command line, for a root folder (default: this repository). Returns the exit code. */
export function runCli(rootArgument, { log = console.log, error = console.error, generate = generateSkills } = {}) {
  const root = resolve(rootArgument ?? join(fileURLToPath(new URL('.', import.meta.url)), '..'));
  try {
    if (!lstatSync(join(root, sourceRoot), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`skills: no ${sourceRoot} folder in ${shown(root)}`);
    const { written, swapped, removed, warning } = generate(root);
    // A skill whose copies were all up to date was skipped, so it is not counted as written (Codex round 5).
    const changed = Array.isArray(swapped) ? written.filter(name => swapped.some(label => label.endsWith(`/${name}`))) : written;
    const same = written.length - changed.length;
    // Name only the copy roots that were written to, when the swap list says (Codex round 7).
    const touched = Array.isArray(swapped) ? copyRoots.filter(copyRoot => swapped.some(label => label.startsWith(`${copyRoot}/`))) : changed.length ? copyRoots : [];
    // With nothing written, no root is named (Codex round 8).
    const where = touched.length ? ` to ${touched.join(' and ')}` : '';
    log(`skills: ${changed.length} written${where}${same ? `, ${same} already up to date` : ''}${removed.length ? `, ${removed.length} stale removed` : ''}`);
    if (warning) error(shown(`skills: ${warning}`));
    return 0;
  } catch (failure) {
    // A file system error can quote a stored path, so the whole message is escaped (Codex round 2).
    error(shown(failure.message));
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = runCli(process.argv[2]);
