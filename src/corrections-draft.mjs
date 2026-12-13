// Card F2: drafts for one repeated kind of correction, in the format of the home F1 suggested.
// The person names the kind (their approval to draft) and a new folder; the files are laid out
// at the paths they would take in the repository, so applying one is a copy and a reviewed
// commit. A draft holds counts, the kind's catalogue terms and citations as session ID and
// line only: no transcript text, so it can be committed as it is (AGENTS.md section 5).
import { join } from 'node:path';
import { homes, straightApostrophes } from './corrections.mjs';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// Catalogue labels are the person's own text, but a draft may be committed, so control,
// format and line-separator characters become spaces (AGENTS.md section 6).
const plain = text => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/gu, ' ').trim();
// Terms are kept exactly as F1 matched them: trimmed, curly apostrophes straightened, inner
// spacing untouched (Codex round 3), so a draft names and matches the same phrases.
const catalogueTerm = term => straightApostrophes(String(term).trim());
// Control, format, separator and default-ignorable characters (such as U+034F COMBINING
// GRAPHEME JOINER): none draws anything, so none is written raw (Codex round 4).
const invisible = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
const codeOf = character => `{U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`;
// Where a term is shown as text, an invisible character is written as {U+XXXX}, so nothing raw
// reaches a committed file and the term can still be read exactly.
const shownTerm = term => term.replace(invisible, codeOf);
// A visible character: a letter, number, punctuation or symbol that is not ignorable and not
// the blank braille pattern, which is a symbol that draws nothing (Codex round 3).
const visible = new RegExp(`[[\\p{L}\\p{N}\\p{P}\\p{S}]--[\\p{Default_Ignorable_Code_Point}${String.fromCodePoint(0x2800)}]]`, 'v');
// The common limit for one file or folder name, in UTF-16 units (Codex round 3).
const longestFileName = 255;
// A session ID as the ledger writes it (a hex digest), capped so a stored value cannot be huge; shared with F4.
export const sessionId = /^[A-Za-z0-9-]{1,200}$/u;
// In Markdown a term is a code span, with any backtick written {U+0060} so the span cannot end
// early and the term is not changed (Codex round 4); a label has its Markdown punctuation
// escaped, and a leading list or heading marker too, so neither can become a link, an HTML
// tag, a heading or a list (code-reviewer round).
const code = term => `\`${shownTerm(term).replace(/`/gu, codeOf)}\``;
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
// "don't" fires on the word typed with a curly apostrophe and the column is unchanged.
// Matched on the line itself, so the column is right in any case.
const word = '[\\p{L}\\p{M}\\p{Nd}_]';
const escapeRegExp = text => text.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&');
const curly = new RegExp('[' + String.fromCodePoint(0x2018, 0x2019) + ']', 'gu');
const straight = text => text.replace(curly, "'");
const patterns = terms.map(term => [term, new RegExp('(?<!' + word + ')' + escapeRegExp(straight(term)) + '(?!' + word + ')', 'iu')]);
// A term as JSON with every control, format, separator and default-ignorable character written
// as a \u escape (JSON leaves bidi controls raw), so a finding cannot drive a terminal.
export const quoted = term => JSON.stringify(term).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, character => character.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''));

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
      found.push({ path, line: index + 1, column: [...line.slice(0, match.index)].length + 1, rule, message: 'mentions ' + quoted(term) + '; replace this with the real rule' });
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
import { findings, quoted, terms } from '../../../scripts/check-rules/${id}.mjs';

const first = 'mentions ' + quoted(terms[0]) + ';';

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
  // A quote, backslash or backtick in a term is written by its code, so the term stays exact in
  // YAML and the description matches the body (Codex rounds 4 and 5).
  for (const term of terms.map(entry => shownTerm(entry).replace(/["\\`]/gu, codeOf))) {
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
  // A lone surrogate is not text: written to a file it becomes U+FFFD, so the draft could not
  // match what F1 matched (Codex round 10).
  if (terms.some(term => /\p{Cs}/u.test(term))) throw new Error(`Kind ${kind.id} has a term with half of a surrogate pair, which is not valid text; change it in rules/correction-kinds.json.`);
  const why = `${plural(kind.corrections, 'correction')} in ${plural(kind.sessions, 'session')} were sorted into this kind.`;
  const drafted = builders[kind.home](kind.id, label, terms, why);
  // Refused before anything is written: a name the file system cannot create (Codex round 3).
  for (const [path] of drafted) {
    if (path.split('/').some(name => name.length > longestFileName)) throw new Error(`Kind ${kind.id} would name a file longer than ${longestFileName} characters, which file systems refuse; shorten its ID in rules/correction-kinds.json.`);
  }
  const readme = `# Draft: ${markdownLabel(label)} (${kind.id})

Written by \`ledger corrections --draft ${kind.id}\` (card F2). Nothing outside this folder was changed. Review each file, edit it, and copy it to the path it has here, on a branch of your own; it lands only through a reviewed pull request.

${why} Suggested home: ${homes[kind.home]}.

Terms that sorted them (rules/correction-kinds.json): ${codes(terms)}.${terms.some(term => new RegExp(invisible.source, 'u').test(term) || term.includes('`')) ? ' A character that does not print, or a backtick, is shown as {U+} and its code.' : ''}

Citations, as the first 12 characters of the session ID and the line (no transcript text is copied; \`ledger corrections --json\` shows the excerpts in your own terminal):

${citationLines(kind).join('\n')}

Files:

${drafted.map(([path, , what]) => `- \`${path}\`: ${what}`).join('\n')}
`;
  return new Map([['README.md', readme], ...drafted.map(([path, text]) => [path, text])]);
}

// Writing a draft safely lives in its own module (file-size budget, Codex round 6).
export { markerIn, unfinished, writeDraft } from './corrections-draft-write.mjs';
