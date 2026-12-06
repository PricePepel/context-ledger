// Card F3: one skill source, two generated copies (docs/evals/F3.md).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { checkTree } from '../../scripts/check.mjs';
import { checkSkills, parseSkill, skillProblems } from '../../scripts/skills.mjs';

const execute = promisify(execFile);
const skill = (name, description = 'Use when testing.', body = '\n# Steps\n') => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
const tree = (entries) => new Map(Object.entries(entries));
const both = (name, rest, text) => ({ [`skills/${name}/${rest}`]: text, [`.claude/skills/${name}/${rest}`]: text, [`.agents/skills/${name}/${rest}`]: text });

test('E1: front matter gives the name, the description and the body', () => {
  assert.deepEqual(parseSkill(skill('review', 'Use when: a card is done.')), { name: 'review', description: 'Use when: a card is done.', body: '\n# Steps\n' });
  assert.match(parseSkill('# no front matter').error, /must start with/);
  assert.match(parseSkill('---\nname: x\n').error, /no closing/);
});

test('E2 and E3: names and descriptions follow the rules', () => {
  assert.deepEqual(skillProblems('review', skill('review')), []);
  assert.match(skillProblems('Review', skill('Review'))[0], /lowercase slug/);
  assert.match(skillProblems('a--b', skill('a--b'))[0], /lowercase slug/);
  assert.match(skillProblems('x', '---\ndescription: d\n---\n')[0], /lowercase slug/, 'no name');
  const long = 'a'.repeat(65);
  assert.match(skillProblems(long, skill(long))[0], /at most 64/);
  assert.deepEqual(skillProblems('a'.repeat(64), skill('a'.repeat(64))), [], '64 is allowed');
  assert.match(skillProblems('other', skill('review'))[0], /must match its folder other/);
  assert.match(skillProblems('review', skill('review', ''))[0], /must not be empty/);
  assert.match(skillProblems('review', '---\nname: review\n---\n')[0], /must not be empty/, 'no description');
  assert.match(skillProblems('review', skill('review', 'é'.repeat(1025)))[0], /at most 1024/);
  assert.deepEqual(skillProblems('review', skill('review', 'é'.repeat(1024))), [], '1,024 characters, counted as characters');
});

test('E4: matching copies pass, and CRLF in a copy is not drift', () => {
  const files = tree({ ...both('review', 'SKILL.md', skill('review')), ...both('review', 'scripts/run.mjs', 'console.log(1);\n') });
  files.set('.agents/skills/review/SKILL.md', skill('review').replace(/\n/gu, '\r\n'));
  assert.deepEqual(checkSkills(files), []);
});

test('E5: a missing, changed, extra or orphan copy is a finding that says how to fix it', () => {
  const files = tree({ ...both('review', 'SKILL.md', skill('review')), 'skills/review/scripts/run.mjs': 'one' });
  files.set('.claude/skills/review/scripts/run.mjs', 'one');
  files.set('.agents/skills/review/SKILL.md', skill('review', 'Changed.'));
  files.set('.agents/skills/review/notes.md', 'extra');
  files.set('.claude/skills/gone/SKILL.md', skill('gone'));
  const found = checkSkills(files).map(({ path, rule, message }) => `${rule} ${path} ${message}`);
  assert.deepEqual(found.sort(), [
    'skill-copy .agents/skills/review/SKILL.md differs from skills/review/SKILL.md; run node scripts/skills.mjs',
    'skill-copy .agents/skills/review/notes.md no such file in skills/review; run node scripts/skills.mjs',
    'skill-copy .agents/skills/review/scripts/run.mjs missing copy of skills/review/scripts/run.mjs; run node scripts/skills.mjs',
    'skill-copy .claude/skills/gone no source skill skills/gone; run node scripts/skills.mjs',
  ]);
  assert.deepEqual(checkSkills(tree({ 'skills/x/README.md': 'no skill file' })).filter(finding => finding.rule === 'skill').map(finding => finding.message), ['a skill folder needs a SKILL.md']);
});

test('E6: the generator writes both copies, removes stale ones and touches nothing else', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-f3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  write('skills/review/SKILL.md', skill('review'));
  write('skills/review/scripts/run.mjs', 'console.log(1);\n');
  write('.claude/skills/old/SKILL.md', skill('old'));
  write('.claude/skills/review/leftover.md', 'stale file in a live copy');
  write('.claude/settings.local.json', '{"keep":true}');
  write('.claude/worktrees/x/file.txt', 'keep');
  write('.agents/other.md', 'keep');
  const { stdout } = await execute(process.execPath, ['scripts/skills.mjs', root]);
  assert.match(stdout, /^skills: 1 written to \.claude\/skills and \.agents\/skills, 1 stale removed/);
  for (const copy of ['.claude/skills', '.agents/skills']) {
    assert.equal(readFileSync(join(root, copy, 'review/SKILL.md'), 'utf8'), skill('review'));
    assert.equal(readFileSync(join(root, copy, 'review/scripts/run.mjs'), 'utf8'), 'console.log(1);\n');
  }
  assert.ok(!existsSync(join(root, '.claude/skills/old')), 'a copy with no source is removed');
  assert.ok(!existsSync(join(root, '.claude/skills/review/leftover.md')), 'a file the source no longer has is removed');
  assert.equal(readFileSync(join(root, '.claude/settings.local.json'), 'utf8'), '{"keep":true}');
  assert.equal(readFileSync(join(root, '.claude/worktrees/x/file.txt'), 'utf8'), 'keep');
  assert.equal(readFileSync(join(root, '.agents/other.md'), 'utf8'), 'keep');
  await assert.rejects(execute(process.execPath, ['scripts/skills.mjs', join(root, 'none')]), /no skills/);
});

test('E7 and E8: the repository check runs the skill rules, and the three skills pass it', async () => {
  const { findings } = checkTree(process.cwd());
  assert.deepEqual(findings.filter(finding => finding.rule.startsWith('skill')), []);
  for (const name of ['codex-review', 'claim-card', 'dogfood-import']) {
    const text = readFileSync(`skills/${name}/SKILL.md`, 'utf8');
    assert.deepEqual(skillProblems(name, text), []);
    assert.match(parseSkill(text).description, /\bUse (when|before)\b/u, `${name} says when to use it`);
    assert.match(parseSkill(text).body, /^1\. /mu, `${name} has numbered steps`);
  }
  const { stdout } = await execute(process.execPath, ['skills/codex-review/scripts/review-prompt.mjs', 'F3', '2']);
  assert.match(stdout, /card F3/);
  assert.match(stdout, /review round 2\. Findings from earlier rounds/);
  assert.match(stdout, /Part 1, spec[\s\S]*Part 2, code/);
  await assert.rejects(execute(process.execPath, ['skills/codex-review/scripts/review-prompt.mjs', 'f3', '0']), /usage/);
});
