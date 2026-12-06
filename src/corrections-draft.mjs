// Card F2: drafts for one repeated kind of correction, in the format of the home F1 suggested.
// The person names the kind (their approval to draft) and a new folder; the files are laid out
// at the paths they would take in the repository, so applying one is a copy and a reviewed
// commit. A draft holds counts, the kind's catalogue terms and citations as session ID and
// line only: no transcript text, so it can be committed as it is (AGENTS.md section 5).
import { lstatSync, mkdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homes, straightApostrophes } from './corrections.mjs';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// Catalogue labels are the person's own text, but a draft may be committed, so control,
// format and line-separator characters become spaces (AGENTS.md section 6).
const plain = text => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/gu, ' ').trim();
// Terms are kept exactly as F1 matched them: trimmed, curly apostrophes straightened, inner
// spacing untouched (Codex round 3), so a draft names and matches the same phrases.
const catalogueTerm = term => straightApostrophes(String(term).trim());
const invisible = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
// Where a term is shown as text, an invisible character is written as {U+XXXX}, so nothing raw
// reaches a committed file and the term can still be read exactly.
const shownTerm = term => term.replace(invisible, character => `{U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`);
// A visible character: a letter, number, punctuation or symbol that is not ignorable and not
// the blank braille pattern, which is a symbol that draws nothing (Codex round 3).
const visible = new RegExp(`[[\\p{L}\\p{N}\\p{P}\\p{S}]--[\\p{Default_Ignorable_Code_Point}${String.fromCodePoint(0x2800)}]]`, 'v');
// The common limit for one file or folder name, in UTF-16 units (Codex round 3).
const longestFileName = 255;
// A session ID as the ledger writes it (a hex digest), capped so a stored value cannot be huge; shared with F4.
export const sessionId = /^[A-Za-z0-9-]{1,200}$/u;
// In Markdown a term is a code span, with any backtick made a quote so the span cannot end
// early; a label has its Markdown punctuation escaped, and a leading list or heading marker
// too, so neither can become a link, an HTML tag, a heading or a list (code-reviewer round).
const code = term => `\`${shownTerm(term).replace(/`/gu, "'")}\``;
// Terms as a JavaScript array: JSON, with every invisible character JSON leaves raw (U+007F to
// U+009F, format and separator characters) written as a \u escape, so the strings are the same.
const termsSource = terms => JSON.stringify(terms).replace(invisible, character => character.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));
const codes = terms => terms.map(code).join(', ');
const markdownLabel = label => label
  .replace(/[\\`*_{}[\]()<>#+!|~&]/gu, '\\$&')
  .replace(/^-/u, '\\-')
  .replace(/^(\d+)([.)])/u, '$1\\$2');
const longestSkillName = 64;
const longestDescription = 1024;
// Names Windows will not create as a file or folder, whatever the extension (code-reviewer round).
const reservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;
function usableAsName(id) {
  if (reservedName.test(id)) throw new Error(`Kind ${id} is a name Windows reserves for a device, so it cannot name a file; rename its ID in rules/correction-kinds.json.`);
}

// For the catalogue's own kinds: the AGENTS.md section and a proposed rule to edit (Codex
// round 1: a draft proposes a rule, not a TODO). A kind the person added gets a rule built
// from its label and terms, in section 6.
const known = {
  'unsafe-output': ['6. Engineering invariants', 'Escape stored text before it reaches a terminal or a page: use textContent, never innerHTML, and the escaping helpers for terminal output.'],
  'secrets-and-data': ['5. Data and secrets', 'Never commit secrets, .env or .sqlite files, or real transcripts; tests and fixtures use synthetic data only.'],
  'git-workflow': ['3. Branches and pull requests', 'Never commit or push on main or in a shared checkout: branch first, in a worktree, and land changes through a reviewed pull request.'],
  'tests-and-evals': ['4. Definition of done for a feature', 'Write the eval and a failing test before the code, and run every suite before saying the work is done.'],
  'verify-before-claiming': ['4. Definition of done for a feature', 'Before saying something works, run it and show the evidence: the command and its output, or a screenshot.'],
  scope: ['2. Claim work on the delivery board', 'Change only what the card or request names; put anything else on the board as a new card.'],
  'ask-or-act': ['7. Working across agents', 'Act on clear, reversible steps without asking; ask first only before an outward-facing or hard-to-undo action.'],
  'plain-language': ['7. Working across agents','Write short, plain sentences: no jargon, no filler, and no bold or dashes for emphasis.'],
};
const proposal = (id, label, terms) => (Object.hasOwn(known, id) ? known[id] : null) ?? ['6. Engineering invariants',
  `${markdownLabel(label)}: before handing work back, check it for ${codes(terms.slice(0, 5))}, the words these corrections used, and fix what they point at.`];

function citationLines(kind) {
  const shown = kind.citations.filter(citation => sessionId.test(String(citation.sessionId)));
  const lines = shown.map(citation => `- ${String(citation.sessionId).slice(0, 12)} line ${Number.isInteger(citation.line) ? citation.line : '?'}`);
  const left = kind.citations.length - shown.length;
  if (left > 0) lines.push(`- ${plural(left, 'citation')} left out: the session ID holds characters other than letters, digits and hyphens.`);
  return lines;
}

// The generated code below is written with String.raw, so its backslashes are taken as they
// stand; it holds no backtick and no dollar-brace, so only the kind's ID is filled in.
function checkFiles(id, label, terms, why) {
  usableAsName(id);
  // The stub reads a file one line at a time, so a term that spans lines could never be found.
  if (terms.some(term => /[\r\n]/u.test(term))) throw new Error(`Kind ${id} has a term that holds a line break, which a check reading one line at a time cannot find; change it in rules/correction-kinds.json.`);
  const stub = `// Draft from \`ledger corrections --draft ${id}\` (card F2): ${label}.
// ${why} Replace the term match below with the real rule, then call it from
// scripts/check.mjs (checkFile passes the file's bytes) and keep the test next to the other check tests.
export const rule = '${id}';
export const terms = ${termsSource(terms)};
${String.raw`
// Whole words, as ledger corrections matches them (src/corrections.mjs): a term is neither
// preceded nor followed by a letter, mark, decimal digit or underscore, so "line" does not
// fire on "deadline". Curly apostrophes count as straight ones there too, one for one, so
// "don't" fires on the word typed with a curly apostrophe and the column is unchanged. Matched on the line itself, so the
// column is right in any case.
const word = '[\\p{L}\\p{M}\\p{Nd}_]';
const escapeRegExp = text => text.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&');
const curly = new RegExp('[' + String.fromCodePoint(0x2018, 0x2019) + ']', 'gu');
const straight = text => text.replace(curly, "'");
const patterns = terms.map(term => [term, new RegExp('(?<!' + word + ')' + escapeRegExp(straight(term)) + '(?!' + word + ')', 'iu')]);

/**
 * Findings for one file: each line that mentions a term. The content may be text or the bytes
 * scripts/check.mjs passes (a Buffer or Uint8Array, read as UTF-8). A starting point, not the rule.
 */
export function findings(path, content) {
  const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
  const found = [];
  text.split(/\r?\n/u).forEach((line, index) => {
    for (const [term, pattern] of patterns) {
      const match = pattern.exec(straight(line));
      if (!match) continue;
      // Counted in code points of the original line, as an editor counts columns.
      found.push({ path, line: index + 1, column: [...line.slice(0, match.index)].length + 1, rule, message: 'mentions ' + JSON.stringify(term) + '; replace this with the real rule' });
      break;
    }
  });
  return found;
}
`}`;
  const test = `// Draft from \`ledger corrections --draft ${id}\` (card F2): the test for the rule stub.
// Run it with: node --test "tests/**/*.test.mjs"
${String.raw`import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findings, terms } from '../../../scripts/check-rules/${id}.mjs';

const first = 'mentions ' + JSON.stringify(terms[0]) + ';';

test('${id}: a line that mentions a term is found, an empty file has no finding', () => {
  // Line 1 is empty, so no other term can match there (Codex round 1).
  const found = findings('sample.mjs', '\n' + terms[0] + '\n');
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 2);
  assert.deepEqual(findings('sample.mjs', '\n'), []);
});

test('${id}: the bytes scripts/check.mjs passes are read as text', () => {
  const found = findings('sample.mjs', new TextEncoder().encode('\n' + terms[0] + '\n'));
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 2);
});

test('${id}: a term inside a longer word is not found', () => {
  // The first term is tried first, so a finding for it would come before any other.
  assert.ok(findings('sample.mjs', 'x' + terms[0] + 'x').every(finding => !finding.message.startsWith(first)));
});
`}`;
  return [
    [`scripts/check-rules/${id}.mjs`, stub, 'a rule stub for scripts/check.mjs'],
    [`tests/scripts/check-rules/${id}.test.mjs`, test, 'its test; run it with `node --test "tests/**/*.test.mjs"`'],
  ];
}

function agentsFile(id, label, terms, why) {
  const [section, rule] = proposal(id, label, terms);
  return [['AGENTS.addition.md', `# Proposed AGENTS.md line: ${markdownLabel(label)}

Section: ${section}

${why} The terms that marked them: ${codes(terms)}. Check the line below says what you want, edit it, then add it to that section.

- ${rule}
`, 'one line for AGENTS.md']];
}

function skillFile(id, label, terms, why) {
  usableAsName(id);
  if (id.length > longestSkillName) throw new Error(`Kind ${id} is longer than ${longestSkillName} characters, the limit for a skill name; shorten its ID in rules/correction-kinds.json.`);
  const start = `Use when work touches ${label.toLowerCase()}`;
  const end = '. Draft from repeated corrections; edit before use.';
  // As many terms as fit in card F3's description limit.
  let listed = [];
  for (const term of terms.map(shownTerm)) {
    if ([...`${start}: ${[...listed, term].join(', ')}${end}`].length > longestDescription) break;
    listed = [...listed, term];
  }
  const description = listed.length ? `${start}: ${listed.join(', ')}${end}` : `${start}${end}`;
  return [[`skills/${id}/SKILL.md`, `---
name: "${id}"
description: "${[...description.replace(/["\\]/gu, "'")].slice(0, longestDescription).join('')}"
---

# ${markdownLabel(label)}

Draft from \`ledger corrections --draft ${id}\` (card F2). ${why} Replace these steps with the procedure that would have avoided the corrections, then run \`node scripts/skills.mjs\` to write the copies.

1. Before starting, check whether the task involves any of: ${codes(terms)}.
2. Follow the project's rule for it (AGENTS.md, scripts/check.mjs).
3. Before saying the work is done, show the evidence that the rule was followed.
`, 'a skill in card F3\'s format']];
}

function ruleFile(id, label, terms, why) {
  return [['rules.addition.md', `# Proposed always-on rule: ${markdownLabel(label)}

${why} The terms that marked them: ${codes(terms)}. Check the line below says what you want, edit it, then add it to the rules file your agents always load (CLAUDE.md, AGENTS.md or your agent's own).

- ${proposal(id, label, terms)[1]}
`, 'one always-on rule line']];
}

const builders = { check: checkFiles, agents: agentsFile, skill: skillFile, rule: ruleFile };

/** The draft for one kind from F1's result ({ id, label, home, corrections, sessions, citations }): a Map of path -> text. */
export function draftFiles(kind, catalogueTerms) {
  const label = plain(kind.label) || kind.id;
  const terms = catalogueTerms.map(catalogueTerm);
  // Every term F1 matched is in the draft, so a term that draws nothing is refused rather than
  // dropped (Codex rounds 2 and 3).
  if (terms.length === 0 || !terms.every(term => visible.test(term))) throw new Error(`Kind ${kind.id} has a term with no visible character; change it in rules/correction-kinds.json.`);
  const why = `${plural(kind.corrections, 'correction')} in ${plural(kind.sessions, 'session')} were sorted into this kind.`;
  const drafted = builders[kind.home](kind.id, label, terms, why);
  // Refused before anything is written: a name the file system cannot create (Codex round 3).
  for (const [path] of drafted) {
    if (path.split('/').some(name => name.length > longestFileName)) throw new Error(`Kind ${kind.id} would name a file longer than ${longestFileName} characters, which file systems refuse; shorten its ID in rules/correction-kinds.json.`);
  }
  const readme = `# Draft: ${markdownLabel(label)} (${kind.id})

Written by \`ledger corrections --draft ${kind.id}\` (card F2). Nothing outside this folder was changed. Review each file, edit it, and copy it to the path it has here, on a branch of your own; it lands only through a reviewed pull request.

${why} Suggested home: ${homes[kind.home]}.

Terms that sorted them (rules/correction-kinds.json): ${codes(terms)}.${terms.some(term => new RegExp(invisible.source, 'u').test(term)) ? ' A character that does not print is shown as {U+} and its code.' : ''}

Citations, as the first 12 characters of the session ID and the line (no transcript text is copied; \`ledger corrections --json\` shows the excerpts in your own terminal):

${citationLines(kind).join('\n')}

Files:

${drafted.map(([path, , what]) => `- \`${path}\`: ${what}`).join('\n')}
`;
  return new Map([['README.md', readme], ...drafted.map(([path, text]) => [path, text])]);
}

// Written first and removed last, so a folder that a killed process leaves behind says it is
// unfinished (Codex round 3). The command names it when it refuses such a folder.
export const unfinished = 'DRAFT-NOT-FINISHED.txt';
const unfinishedText = 'ledger corrections --draft stopped before this draft was finished. Delete this folder and run the command again.\n';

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
const stillAt = (path, identity) => {
  const now = identityAt(path);
  return now !== undefined && now.dev === identity.dev && now.ino === identity.ino && now.directory === identity.directory;
};

/**
 * Writes the files under out, which must not exist. out is created exclusively first, which
 * fails if anything is there (a folder, a file or a link, even one made since the command
 * checked), so a folder someone else made is never written into (Codex round 2). The files are
 * written straight inside it, each created, never overwritten.
 *
 * What a run leaves (Codex round 3): when it returns, out holds exactly the files. When a step
 * throws, what this call created is removed and out with it, so the same command can be run
 * again. A process killed part way can leave out behind; it then holds DRAFT-NOT-FINISHED.txt,
 * written before any other file and removed after the last, or nothing if it was killed before
 * that first write.
 *
 * out's identity is kept from when it was created and checked before each folder or file is
 * made and before anything is removed. If out has been replaced (renamed away and another folder
 * put there), nothing more is written and nothing is removed. Removal is one entry at a time,
 * only entries this call created and that are still the same entries, and folders only when
 * empty; nothing is removed recursively, so a file another process put inside out stays.
 */
export function writeDraft(out, files, write = writeFileSync) {
  try {
    mkdirSync(out);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('The output folder appeared while the draft was written; choose a new folder.');
    throw error;
  }
  const mine = identityAt(out);
  if (!mine?.directory) throw new Error('The output folder was replaced while the draft was written; nothing was written to it.');
  // Everything this call created inside out, in order: [path, identity].
  const made = [];
  const folders = new Set();
  const replaced = () => new Error('The output folder was replaced while the draft was written; nothing more was written to it and nothing in it was removed.');
  const guard = () => {
    if (!stillAt(out, mine)) throw replaced();
  };
  const create = (relative, text) => {
    const names = relative.split('/');
    let at = out;
    for (const name of names.slice(0, -1)) {
      at = join(at, name);
      if (folders.has(at)) continue;
      guard();
      mkdirSync(at);
      folders.add(at);
      made.push([at, identityAt(at)]);
    }
    const path = join(at, names.at(-1));
    guard();
    write(path, text, { flag: 'wx' });
    made.push([path, identityAt(path)]);
  };
  try {
    create(unfinished, unfinishedText);
    for (const [path, text] of files) create(path, text);
    const [marker, identity] = made[0];
    guard();
    if (!identity || !stillAt(marker, identity)) throw new Error(`${unfinished} was changed while the draft was written.`);
    unlinkSync(marker);
    made.shift();
  } catch (error) {
    if (!stillAt(out, mine)) throw replaced();
    for (const [path, identity] of made.reverse()) {
      if (!identity || !stillAt(path, identity)) continue;
      try {
        if (identity.directory) rmdirSync(path);
        else unlinkSync(path);
      } catch { /* left in place: not empty, or already gone */ }
    }
    if (stillAt(out, mine)) {
      try {
        rmdirSync(out);
      } catch { /* left in place: something this call did not create is inside */ }
    }
    throw error;
  }
}
