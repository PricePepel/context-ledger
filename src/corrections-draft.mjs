// Card F2: drafts for one repeated kind of correction, in the format of the home F1 suggested.
// The person names the kind (their approval to draft) and a new folder; the files are laid out
// at the paths they would take in the repository, so applying one is a copy and a reviewed
// commit. A draft holds counts, the kind's catalogue terms and citations as session ID and
// line only: no transcript text, so it can be committed as it is (AGENTS.md section 5).
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homes } from './corrections.mjs';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// Catalogue labels and terms are the person's own text, but a draft may be committed, so
// control, format and line-separator characters become spaces (AGENTS.md section 6).
const plain = text => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/gu, ' ').trim();
// A session ID as the ledger writes it (a hex digest), capped so a stored value cannot be huge; shared with F4.
export const sessionId = /^[A-Za-z0-9-]{1,200}$/u;
const longestSkillName = 64;
const longestDescription = 1024;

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
  `${label}: before handing work back, check it for ${terms.slice(0, 5).join(', ')}, the words these corrections used, and fix what they point at.`];

function citationLines(kind) {
  const shown = kind.citations.filter(citation => sessionId.test(String(citation.sessionId)));
  const lines = shown.map(citation => `- ${String(citation.sessionId).slice(0, 12)} line ${Number.isInteger(citation.line) ? citation.line : '?'}`);
  const left = kind.citations.length - shown.length;
  if (left > 0) lines.push(`- ${plural(left, 'citation')} left out: the session ID holds characters other than letters, digits and hyphens.`);
  return lines;
}

function checkFiles(id, label, terms, why) {
  const stub = `// Draft from \`ledger corrections --draft ${id}\` (card F2): ${label}.
// ${why} Replace the term match below with the real rule, then call it from
// scripts/check.mjs (checkFile) and keep the test next to the other check tests.
export const rule = '${id}';
export const terms = ${JSON.stringify(terms)};

/** Findings for one file: each line that mentions a term. A starting point, not the rule. */
export function findings(path, text) {
  const found = [];
  text.split(/\\r?\\n/u).forEach((line, index) => {
    const lower = line.toLowerCase();
    const term = terms.find(candidate => lower.includes(candidate.toLowerCase()));
    if (term) found.push({ path, line: index + 1, column: lower.indexOf(term.toLowerCase()) + 1, rule, message: \`mentions \${JSON.stringify(term)}; replace this with the real rule\` });
  });
  return found;
}
`;
  const test = `// Draft from \`ledger corrections --draft ${id}\` (card F2): the test for the rule stub.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findings, terms } from '../../../scripts/check-rules/${id}.mjs';

test('${id}: a line that mentions a term is found, an empty file has no finding', () => {
  // Line 1 is empty, so no other term can match there (Codex round 1).
  const found = findings('sample.mjs', \`\\n\${terms[0]}\\n\`);
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 2);
  assert.deepEqual(findings('sample.mjs', '\\n'), []);
});
`;
  return [
    [`scripts/check-rules/${id}.mjs`, stub, 'a rule stub for scripts/check.mjs'],
    [`tests/scripts/check-rules/${id}.test.mjs`, test, 'its test (node --test runs it)'],
  ];
}

function agentsFile(id, label, terms, why) {
  const [section, rule] = proposal(id, label, terms);
  return [['AGENTS.addition.md', `# Proposed AGENTS.md line: ${label}

Section: ${section}

${why} The terms that marked them: ${terms.join(', ')}. Check the line below says what you want, edit it, then add it to that section.

- ${rule}
`, 'one line for AGENTS.md']];
}

function skillFile(id, label, terms, why) {
  if (id.length > longestSkillName) throw new Error(`Kind ${id} is longer than ${longestSkillName} characters, the limit for a skill name; shorten its ID in rules/correction-kinds.json.`);
  const start = `Use when work touches ${label.toLowerCase()}`;
  const end = '. Draft from repeated corrections; edit before use.';
  // As many terms as fit in card F3's description limit.
  let listed = [];
  for (const term of terms) {
    if ([...`${start}: ${[...listed, term].join(', ')}${end}`].length > longestDescription) break;
    listed = [...listed, term];
  }
  const description = listed.length ? `${start}: ${listed.join(', ')}${end}` : `${start}${end}`;
  return [[`skills/${id}/SKILL.md`, `---
name: "${id}"
description: "${[...description.replace(/["\\]/gu, "'")].slice(0, longestDescription).join('')}"
---

# ${label}

Draft from \`ledger corrections --draft ${id}\` (card F2). ${why} Replace these steps with the procedure that would have avoided the corrections, then run \`node scripts/skills.mjs\` to write the copies.

1. Before starting, check whether the task involves any of: ${terms.join(', ')}.
2. Follow the project's rule for it (AGENTS.md, scripts/check.mjs).
3. Before saying the work is done, show the evidence that the rule was followed.
`, 'a skill in card F3\'s format']];
}

function ruleFile(id, label, terms, why) {
  return [['rules.addition.md', `# Proposed always-on rule: ${label}

${why} The terms that marked them: ${terms.join(', ')}. Check the line below says what you want, edit it, then add it to the rules file your agents always load (CLAUDE.md, AGENTS.md or your agent's own).

- ${proposal(id, label, terms)[1]}
`, 'one always-on rule line']];
}

const builders = { check: checkFiles, agents: agentsFile, skill: skillFile, rule: ruleFile };

/** The draft for one kind from F1's result ({ id, label, home, corrections, sessions, citations }): a Map of path -> text. */
export function draftFiles(kind, catalogueTerms) {
  const label = plain(kind.label) || kind.id;
  // Terms with no visible character are dropped; a kind needs one left (Codex round 2).
  const terms = catalogueTerms.map(plain).filter(term => /[\p{L}\p{N}\p{P}\p{S}]/u.test(term));
  if (terms.length === 0) throw new Error(`Kind ${kind.id} has no term with a visible character; add one to rules/correction-kinds.json.`);
  const why = `${plural(kind.corrections, 'correction')} in ${plural(kind.sessions, 'session')} were sorted into this kind.`;
  const drafted = builders[kind.home](kind.id, label, terms, why);
  const readme = `# Draft: ${label} (${kind.id})

Written by \`ledger corrections --draft ${kind.id}\` (card F2). Nothing outside this folder was changed. Review each file, edit it, and copy it to the path it has here, on a branch of your own; it lands only through a reviewed pull request.

${why} Suggested home: ${homes[kind.home]}.

Terms that sorted them (rules/correction-kinds.json): ${terms.map(term => `\`${term.replace(/`/gu, "'")}\``).join(', ')}.

Citations, as the first 12 characters of the session ID and the line (no transcript text is copied; \`ledger corrections --json\` shows the excerpts in your own terminal):

${citationLines(kind).join('\n')}

Files:

${drafted.map(([path, , what]) => `- \`${path}\`: ${what}`).join('\n')}
`;
  return new Map([['README.md', readme], ...drafted.map(([path, text]) => [path, text])]);
}

/**
 * Writes the files under out, which must not exist. They are written into a new folder
 * beside it first (a short name, Codex round 2), so a failed write leaves nothing at out and
 * the same command can be run again (Codex round 1). Then out is created exclusively, which
 * fails if anything appeared there meanwhile, and the files are moved into it: a rename
 * never replaces a folder someone else made (Codex round 2). Each file is created, never
 * overwritten.
 */
export function writeDraft(out, files, write = writeFileSync) {
  const building = mkdtempSync(join(dirname(out), '.draft-'));
  let created = false;
  try {
    for (const [path, text] of files) {
      mkdirSync(dirname(join(building, path)), { recursive: true });
      write(join(building, path), text, { flag: 'wx' });
    }
    try {
      mkdirSync(out);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('The output folder appeared while the draft was written; choose a new folder.');
      throw error;
    }
    created = true;
    for (const entry of readdirSync(building)) renameSync(join(building, entry), join(out, entry));
  } catch (error) {
    // Only what this call made is removed: the staging folder, and out if this call created it.
    if (created) rmSync(out, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(building, { recursive: true, force: true });
  }
}
