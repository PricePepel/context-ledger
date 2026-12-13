// Card F3: one skill source, two generated copies (docs/evals/F3.md).
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { checkTree } from '../../scripts/check.mjs';
import { checkSkills, generateSkills, parseSkill, skillProblems } from '../../scripts/skills.mjs';

const execute = promisify(execFile);
const skill = (name, description = 'Use when testing.', body = '\n# Steps\n') => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
const tree = (entries) => new Map(Object.entries(entries));
const both = (name, rest, text) => ({ [`skills/${name}/${rest}`]: text, [`.claude/skills/${name}/${rest}`]: text, [`.agents/skills/${name}/${rest}`]: text });
// A temporary folder with a writer; git: true makes it a repository with nothing staged yet.
function scratch(t, { git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-f3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  if (git) execFileSync('git', ['init', '-q'], { cwd: root });
  return { root, write, stage: (...paths) => execFileSync('git', ['add', '--', ...paths], { cwd: root }) };
}

test('E1: front matter gives the name, the description and the body', () => {
  // A colon and a space need quotes in YAML (Codex round 3: this fixture was unquoted).
  assert.deepEqual(parseSkill(skill('review', '"Use when: a card is done."')), { name: 'review', description: 'Use when: a card is done.', body: '\n# Steps\n' });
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

test('E6: the generator writes both copies, removes stale tracked ones and touches nothing else', async t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review'));
  write('skills/review/scripts/run.mjs', 'console.log(1);\n');
  write('.claude/skills/old/SKILL.md', skill('old'));
  write('.agents/skills/Old Notes/README.md', 'a tracked copy with a name that is not a slug');
  stage('.claude/skills/old', '.agents/skills/Old Notes');
  write('.claude/skills/mine/SKILL.md', skill('mine'));
  write('.claude/skills/review/leftover.md', 'stale file in a live copy');
  write('.claude/settings.local.json', '{"keep":true}');
  write('.claude/worktrees/x/file.txt', 'keep');
  write('.agents/other.md', 'keep');
  const { stdout } = await execute(process.execPath, ['scripts/skills.mjs', root]);
  assert.match(stdout, /^skills: 1 written to \.claude\/skills and \.agents\/skills, 2 stale removed/);
  for (const copy of ['.claude/skills', '.agents/skills']) {
    assert.equal(readFileSync(join(root, copy, 'review/SKILL.md'), 'utf8'), skill('review'));
    assert.equal(readFileSync(join(root, copy, 'review/scripts/run.mjs'), 'utf8'), 'console.log(1);\n');
    assert.ok(!existsSync(join(root, copy, '.review.building')), 'no build folder is left behind');
  }
  assert.ok(!existsSync(join(root, '.claude/skills/old')), 'a tracked copy with no source is removed');
  assert.ok(!existsSync(join(root, '.agents/skills/Old Notes')), 'whatever its name');
  assert.equal(readFileSync(join(root, '.claude/skills/mine/SKILL.md'), 'utf8'), skill('mine'), 'an untracked folder is someone\'s own and stays');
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

test('E7: scripts/check.mjs fails on a repository whose copy drifted', async t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review'));
  write('.claude/skills/review/SKILL.md', skill('review'));
  write('.agents/skills/review/SKILL.md', skill('review', 'Edited by hand.'));
  stage('.');
  const failed = await execute(process.execPath, ['scripts/check.mjs', root]).then(() => null, error => error);
  assert.ok(failed, 'check exits nonzero');
  assert.match(failed.stdout, /\.agents\/skills\/review\/SKILL\.md:1:1 {2}skill-copy {2}differs from skills\/review\/SKILL\.md; run node scripts\/skills\.mjs/u);
  assert.doesNotMatch(failed.stdout, /\.claude\/skills\/review/u);
});

// Codex round 1 regressions.
test('R1 (High): a link or junction on the way to a copy folder is refused and nothing changes', async t => {
  const { root, write } = scratch(t);
  write('skills/review/SKILL.md', skill('review'));
  write('outside/old/SKILL.md', 'not ours');
  mkdirSync(join(root, '.claude'));
  symlinkSync(join(root, 'outside'), join(root, '.claude/skills'), 'junction');
  const failed = await execute(process.execPath, ['scripts/skills.mjs', root]).then(() => null, error => error);
  assert.ok(failed, 'the generator exits nonzero');
  assert.match(failed.stderr, /\.claude[\\/]skills is not a plain folder; nothing was changed/u);
  assert.equal(readFileSync(join(root, 'outside/old/SKILL.md'), 'utf8'), 'not ours');
  assert.ok(!existsSync(join(root, 'outside/review')), 'nothing was written through the junction');
  assert.ok(!existsSync(join(root, '.agents')), 'the other copy root was not started either');
});

test('R2: copies compare as bytes with only CRLF read as LF', () => {
  const text = skill('review');
  const files = tree(both('review', 'SKILL.md', Buffer.from(text)));
  assert.deepEqual(checkSkills(files), [], 'Buffers compare');
  files.set('.claude/skills/review/SKILL.md', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]));
  files.set('.agents/skills/review/SKILL.md', Buffer.from(text.replace('Use', 'Use\r')));
  assert.deepEqual(checkSkills(files).map(finding => finding.path).sort(), ['.agents/skills/review/SKILL.md', '.claude/skills/review/SKILL.md'], 'a BOM or a lone CR is drift');
});

test('R3: names and paths in messages are escaped for the terminal', () => {
  const escape = String.fromCodePoint(0x1b);
  const bidi = String.fromCodePoint(0x202e);
  const name = `a${escape}[31m${bidi}b`;
  const messages = [
    ...checkSkills(tree({ [`skills/${name}/SKILL.md`]: skill(name) })),
    ...checkSkills(tree({ [`.claude/skills/${name}/SKILL.md`]: 'x' })),
  ].map(finding => finding.message);
  assert.ok(messages.length >= 3);
  for (const message of messages) assert.doesNotMatch(message, /[\p{Cc}\p{Cf}]/u, message);
  assert.match(skillProblems('review', skill(`r${escape}x`))[0], /lowercase slug/);
  assert.doesNotMatch(skillProblems('other', skill('review'))[0], /[\p{Cc}\p{Cf}]/u);
});

test('R4: one bad source stops the generator before any copy changes', async t => {
  const { root, write } = scratch(t);
  write('skills/alpha/SKILL.md', skill('alpha', 'New text.'));
  write('skills/beta/SKILL.md', skill('Beta'));
  write('.claude/skills/alpha/SKILL.md', 'old copy');
  const failed = await execute(process.execPath, ['scripts/skills.mjs', root]).then(() => null, error => error);
  assert.ok(failed);
  assert.match(failed.stderr, /skills\/beta\/SKILL\.md: name must be a lowercase slug.*nothing was changed/u);
  assert.equal(readFileSync(join(root, '.claude/skills/alpha/SKILL.md'), 'utf8'), 'old copy');
  assert.ok(!existsSync(join(root, '.agents')));
  write('skills/beta/SKILL.md', skill('beta'));
  rmSync(join(root, 'skills/beta/SKILL.md'));
  const missing = await execute(process.execPath, ['scripts/skills.mjs', root]).then(() => null, error => error);
  assert.match(missing.stderr, /skills\/beta has no readable SKILL\.md; nothing was changed/u);
});

test('R5: quoted values are unquoted, an empty quoted description is empty, and block values are refused', () => {
  assert.deepEqual(skillProblems('review', '---\nname: "review"\ndescription: \'Use when done.\'\n---\n'), []);
  assert.equal(parseSkill('---\nname: \'review\'\ndescription: "Use: now"\n---\n').description, 'Use: now');
  assert.match(skillProblems('review', '---\nname: review\ndescription: ""\n---\n')[0], /must not be empty/);
  assert.match(skillProblems('review', '---\nname: review\ndescription: >\n  Use when done.\n---\n')[0], /description: use a one-line value/);
  assert.match(skillProblems('review', '---\nname: |\n  review\ndescription: d\n---\n')[0], /name: use a one-line value/);
});

test('R6: the review prompt accepts any card that has a card file', async () => {
  for (const card of ['X1v3', 'M2b-S', 'A1b']) {
    const { stdout } = await execute(process.execPath, ['skills/codex-review/scripts/review-prompt.mjs', card, '1']);
    assert.match(stdout, new RegExp(`card ${card} `, 'u'));
  }
  for (const card of ['Z99', '../AGENTS', 'F3/../F3']) {
    await assert.rejects(execute(process.execPath, ['skills/codex-review/scripts/review-prompt.mjs', card, '1']), /usage/, card);
  }
});

// Codex round 2 regressions.
test('R7: each skill\'s commands match the CLI, and the review skill carries section 4', () => {
  const usage = readFileSync('src/cli/usage.mjs', 'utf8');
  const dogfood = readFileSync('skills/dogfood-import/SKILL.md', 'utf8');
  assert.match(usage, /import --provider claude\|codex <file\.jsonl>/u, 'the CLI asks for --provider');
  assert.match(dogfood, /npm run ledger -- import --provider claude <file\.jsonl>/u);
  // Code-reviewer round: the database to avoid is the one the source opens when
  // CONTEXT_LEDGER_DB is unset, read from the source rather than written here.
  const defaults = ['src/cli/commands/import.mjs', 'src/server.mjs', 'src/sign.mjs'].map(file => {
    const found = readFileSync(file, 'utf8').match(/CONTEXT_LEDGER_DB \?\? '([^']+)'/u);
    assert.ok(found, `${file} names a default database`);
    return found[1];
  });
  assert.equal(new Set(defaults).size, 1, 'the import, the server and signing share one default');
  assert.ok(dogfood.includes(`\`${defaults[0]}\` under the current folder`), `the skill names ${defaults[0]} as the default to avoid`);
  assert.match(dogfood, /Before the first command, set `CONTEXT_LEDGER_DB`[^\n]*`echo \$CONTEXT_LEDGER_DB`/u);
  assert.doesNotMatch(dogfood, /~\/\.context-ledger/u, 'not a home-folder path the code never uses');
  const review = readFileSync('skills/codex-review/SKILL.md', 'utf8');
  for (const rule of [/A High or Medium finding outside the card's files still blocks/u, /Check each finding for a repeat/u, /add a `scripts\/check\.mjs` rule or change the API/u, /each Low finding from that last round goes to a Backlog card/u, /< \/dev\/null/u]) assert.match(review, rule);
});

test('R8: a folder that only looks like a staging folder is never touched', async t => {
  const { root, write } = scratch(t);
  write('skills/review/SKILL.md', skill('review'));
  write('.claude/skills/.review.building/keep.txt', 'mine');
  write('.claude/skills/.skills-new-x/keep.txt', 'mine too');
  await execute(process.execPath, ['scripts/skills.mjs', root]);
  assert.equal(readFileSync(join(root, '.claude/skills/.review.building/keep.txt'), 'utf8'), 'mine');
  assert.equal(readFileSync(join(root, '.claude/skills/.skills-new-x/keep.txt'), 'utf8'), 'mine too');
  assert.deepEqual(readdirSync(join(root, '.claude/skills')).sort(), ['.review.building', '.skills-new-x', 'review'], 'no staging folder of its own is left');
});

test('R9: a failed rename puts the old copy back', t => {
  const { root, write } = scratch(t);
  write('skills/review/SKILL.md', skill('review', 'New.'));
  write('.claude/skills/review/SKILL.md', skill('review', 'Old.'));
  let calls = 0;
  const rename = (from, to) => {
    calls += 1;
    // The first call moves the old copy aside; the second, putting the new one in, fails.
    if (calls === 2) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    return renameSync(from, to);
  };
  assert.throws(() => generateSkills(root, { rename }), /busy/u);
  assert.equal(readFileSync(join(root, '.claude/skills/review/SKILL.md'), 'utf8'), skill('review', 'Old.'));
  assert.deepEqual(readdirSync(join(root, '.claude/skills')), ['review'], 'nothing staged is left behind');
});

test('R10: front matter must be top-level text', () => {
  for (const value of ['null', '~', '[]', '{}', '|2', '>-', '&anchor x', '*alias', '!tag x', 'true']) {
    assert.match(skillProblems('review', `---\nname: review\ndescription: ${value}\n---\n`)[0], /description: use/u, value);
  }
  // Round 5 narrowed the format: a nested value is refused outright, so it can't hide a description.
  assert.match(skillProblems('review', '---\nname: review\nmetadata:\n  description: nested\n---\n')[0], /^front matter line 4: write each field as key: value on one line/u, 'a nested value is refused');
  assert.match(skillProblems('review', '---\nname: review\ndescription: a\ndescription: b\n---\n')[0], /description appears twice/u);
});

test('R11: a destination copy that is a link is refused before anything changes', t => {
  const { root, write } = scratch(t);
  write('skills/review/SKILL.md', skill('review'));
  write('outside/SKILL.md', 'not ours');
  mkdirSync(join(root, '.claude/skills'), { recursive: true });
  symlinkSync(join(root, 'outside'), join(root, '.claude/skills/review'), 'junction');
  assert.throws(() => generateSkills(root), /\.claude[\\/]skills[\\/]review is not a plain folder; nothing was changed/u);
  assert.equal(readFileSync(join(root, 'outside/SKILL.md'), 'utf8'), 'not ours');
  assert.ok(!existsSync(join(root, '.agents')));
});

test('R12: when git cannot list tracked copies, nothing stale is removed and the generator says so', async t => {
  const { root, write } = scratch(t);
  write('skills/review/SKILL.md', skill('review'));
  write('.claude/skills/old/SKILL.md', skill('old'));
  const { stdout, stderr } = await execute(process.execPath, ['scripts/skills.mjs', root]);
  assert.match(stdout, /^skills: 1 written/u);
  assert.match(stderr, /git could not list the tracked copies in \.claude\/skills and \.agents\/skills, so no stale copy was removed there/u);
  assert.ok(existsSync(join(root, '.claude/skills/old/SKILL.md')));
});

test('R13: bytes that decode to the same replacement character still differ', () => {
  const files = tree({ ...both('review', 'SKILL.md', skill('review')), 'skills/review/data.bin': Buffer.from([0x80]), '.claude/skills/review/data.bin': Buffer.from([0x81]), '.agents/skills/review/data.bin': Buffer.from([0x80]) });
  assert.deepEqual(checkSkills(files).map(finding => finding.path), ['.claude/skills/review/data.bin']);
});
