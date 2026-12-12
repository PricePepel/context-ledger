// Card F3: regressions from Codex rounds 6 and 7, after the merge (docs/evals/F3.md, R38 to R44).
// Rounds 3 to 5 are in skills-round3.test.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { generateSkills, parseSkill, skillProblems } from '../../scripts/skills.mjs';

const skill = (name, description = 'Use when testing.', body = '\n# Steps\n') => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
function scratch(t, { git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-f3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  if (git) execFileSync('git', ['init', '-q'], { cwd: root });
  return { root, write, stage: (...paths) => execFileSync('git', ['add', '--', ...paths], { cwd: root }) };
}

// Codex round 6 regressions (R38 to R40; R34 and R36 above were changed in that round too).
test('R38 (Medium, round 6): a value may not start or end with a space character other than a plain space', () => {
  // U+0085 is a line break to YAML; since round 8 it is refused on any line (R45).
  for (const space of [0xa0, 0x2003, 0x3000]) {
    const edge = String.fromCodePoint(space);
    for (const value of [`${'x'.repeat(1024)}${edge}`, `${edge}Use when testing.`]) {
      assert.match(skillProblems('review', skill('review', value))[0] ?? '', /^description: no space characters/u, space.toString(16));
    }
  }
  assert.equal(parseSkill(skill('review', 'Use when testing.   ')).description, 'Use when testing.', 'plain trailing spaces are not part of the value');
  const inner = `Use${String.fromCodePoint(0xa0)}when testing.`;
  assert.equal(parseSkill(skill('review', inner)).description, inner, 'inside the value it is text');
});

test('R39 (Medium, round 6): every field follows the plain-text rules, not only name and description', () => {
  for (const value of ['[a, b]', '[', '{a: b}', '{', '"open', 'a: b', '- x', '*anchor', '&anchor x', '!tag x', '|', '>']) {
    const text = `---\nname: review\ndescription: d\nmetadata: ${value}\n---\n`;
    assert.match(skillProblems('review', text)[0] ?? '', /^metadata: /u, value);
  }
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription: d\nlicense: MIT\n---\n'), [], 'a plain value in another field is fine');
});

test('R40 (Low, rounds 6 and 11): only a plain space separates the key from its value', () => {
  const nbsp = String.fromCodePoint(0xa0);
  assert.match(skillProblems('review', `---\nname: review\ndescription:${nbsp}d\n---\n`)[0] ?? '', /^front matter line 3: /u);
  // PyYAML's SafeLoader refuses a tab here (Codex round 11).
  assert.match(skillProblems('review', '---\nname: review\ndescription:\td\n---\n')[0] ?? '', /^front matter line 3: .*a space after the colon/u);
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription:  d\n---\n'), []);
});

// Codex round 7 regressions (R41 to R44).
test('R41 (Medium, round 7): a value starting with | or > is refused, whatever follows', () => {
  for (const value of ['|oops', '> nope', '|-', '>+2', '|x y']) {
    assert.match(skillProblems('review', `---\nname: review\ndescription: d\nmetadata: ${value}\n---\n`)[0] ?? '', /^metadata: use a one-line value/u, value);
  }
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription: "| in quotes"\n---\n'), [], 'quoted, it is text');
});

test('R42 (Medium, round 7): an empty value is null to YAML, so it is refused; quoted empty text is allowed', () => {
  for (const line of ['metadata:', 'metadata:   ']) {
    assert.match(skillProblems('review', `---\nname: review\ndescription: d\n${line}\n---\n`)[0] ?? '', /^metadata: give it a value/u, JSON.stringify(line));
  }
  // Since round 12 a tab after the colon is refused as a line shape (R51).
  assert.match(skillProblems('review', '---\nname: review\ndescription: d\nmetadata:\t\n---\n')[0] ?? '', /^front matter line 4: /u);
  assert.deepEqual(skillProblems('review', "---\nname: review\ndescription: d\nmetadata: ''\n---\n"), []);
});

test('R43 (Medium, round 7): no line break or control character anywhere in a value', () => {
  for (const code of [0x85, 0x2028, 0x2029, 0x01, 0x7f, 0x9b]) {
    const value = `first${String.fromCodePoint(code)}second`;
    for (const written of [value, `'${value}'`, `"${value}"`]) {
      // Since round 8 the line breaks are refused for the whole line, before the value is read (R45).
      const message = code === 0x85 || code > 0x2000 ? /^front matter line 3: no line break characters/u : /^description: no line break or control characters/u;
      assert.match(skillProblems('review', skill('review', written))[0] ?? '', message, `${code.toString(16)} ${written[0]}`);
    }
  }
  // Since round 12 a tab in a value is refused too (R51).
  assert.match(skillProblems('review', skill('review', 'Use when\ttesting.'))[0] ?? '', /^description: no tabs in the value/u);
});

test('R44 (Low, round 7): the command line names only the copy roots it wrote to', async t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/alpha/SKILL.md', skill('alpha'));
  generateSkills(root);
  stage('.');
  mkdirSync(join(root, '.agents/skills/alpha/empty'));
  const { runCli } = await import('../../scripts/skills.mjs');
  const said = [];
  assert.equal(runCli(root, { log: line => said.push(line), error: () => {} }), 0);
  assert.deepEqual(said, ['skills: 1 written to .agents/skills']);
});

// Codex round 8 regressions (R45 and R46; R26's expected line changed in that round too).
test('R45 (Medium, round 8): a line break character YAML honours is refused on every line, comments included', () => {
  for (const code of [0x0d, 0x85, 0x2028, 0x2029]) {
    const hidden = `---\nname: review\ndescription: d\n# comment${String.fromCodePoint(code)}description: overwritten\n---\n`;
    assert.match(skillProblems('review', hidden)[0] ?? '', /^front matter line 4: no line break characters/u, code.toString(16));
  }
  assert.deepEqual(skillProblems('review', '---\r\nname: review\r\ndescription: d\r\n---\r\n'), [], 'CRLF line ends are still fine');
});

test('R46 (Medium, round 8): a key YAML reads as a boolean or null is refused', () => {
  for (const key of ['true', 'True', 'yes', 'No', 'on', 'OFF', 'y', 'n', 'null', 'Null']) {
    assert.match(skillProblems('review', `---\nname: review\ndescription: d\n${key}: one\n---\n`)[0] ?? '', new RegExp(`^${key}: use a key YAML reads as text`, 'u'), key);
  }
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription: d\nlicense: MIT\nnotes: x\n---\n'), []);
});

// Codex round 9 regression (R47).
test('R47 (Medium, round 9): characters a YAML reader refuses are refused in values and comments', () => {
  for (const code of [0xfffe, 0xffff, 0x01, 0x9b]) {
    const bad = String.fromCodePoint(code);
    assert.match(skillProblems('review', skill('review', `Use when${bad} testing.`))[0] ?? '', /^description: no line break or control characters/u, code.toString(16));
    assert.match(skillProblems('review', `---\nname: review\n# note${bad}\ndescription: d\n---\n`)[0] ?? '', /^front matter line 3: no control characters, even in a comment/u, code.toString(16));
  }
  assert.deepEqual(skillProblems('review', `---\nname: review\n# note\twith a tab and ${String.fromCodePoint(0x1f600)}\ndescription: d\n---\n`), [], 'a tab or an emoji in a comment is fine');
});

// Codex round 10 regressions (R48 and R49).
test('R48 (Medium, round 10): a blank line holding a tab is refused, as YAML does', () => {
  for (const blank of ['\t', '  \t', '\t  ']) {
    assert.match(skillProblems('review', `---\nname: review\ndescription: d\n${blank}\nnotes: x\n---\n`)[0] ?? '', /^front matter line 4: no tabs on a blank line/u, JSON.stringify(blank));
  }
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription: d\n   \nnotes: x\n---\n'), [], 'spaces alone are a blank line');
});

test('R49 (Low, round 10): bytes that are not UTF-8 are refused, not replaced', () => {
  const head = Buffer.from('---\nname: review\ndescription: Use when ');
  const tail = Buffer.from(' testing.\n---\n');
  for (const bad of [[0xed, 0xa0, 0x80], [0xff], [0xc3]]) {
    assert.deepEqual(skillProblems('review', Buffer.concat([head, Buffer.from(bad), tail])), ['SKILL.md is not valid UTF-8'], bad.join(' '));
  }
  assert.deepEqual(skillProblems('review', Buffer.concat([head, Buffer.from(`caf${String.fromCodePoint(0xe9)}`), tail])), [], 'real UTF-8 is fine');
});

// Codex round 11 regression (R50; R40 changed in that round too).
test('R50 (Medium, round 11): a key longer than 128 characters is refused', () => {
  const long = 'x'.repeat(1025);
  assert.match(skillProblems('review', `---\nname: review\ndescription: d\n${long}: v\n---\n`)[0] ?? '', /^front matter line 4: a key is at most 128 characters/u);
  assert.deepEqual(skillProblems('review', `---\nname: review\ndescription: d\n${'x'.repeat(128)}: v\n---\n`), []);
});

// Codex round 12 regression (R51; R43 changed in that round too).
test('R51 (Low, round 12): a tab inside or at the end of a value is refused, as PyYAML does', () => {
  for (const value of ['Use when\ttesting.', 'Use when testing.\t', "'Use when\ttesting.'", 'Use when testing. \t ']) {
    assert.match(skillProblems('review', skill('review', value))[0] ?? '', /^description: no tabs in the value/u, JSON.stringify(value));
  }
  assert.deepEqual(skillProblems('review', skill('review', 'Use when testing.   ')), [], 'trailing spaces are fine');
});
