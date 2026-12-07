// Card F3: generator and front matter regressions from the code-reviewer round
// (docs/evals/F3.md, R14 to R20). The earlier evals are in skills.test.mjs.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { checkSkills, generateSkills, parseSkill, skillProblems } from '../../scripts/skills.mjs';

const execute = promisify(execFile);
const skill = (name, description = 'Use when testing.', body = '\n# Steps\n') => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
const copyRoots = ['.claude/skills', '.agents/skills'];
function scratch(t, { git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-f3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  if (git) execFileSync('git', ['init', '-q'], { cwd: root });
  return { root, write, stage: (...paths) => execFileSync('git', ['add', '--', ...paths], { cwd: root }) };
}
// Every file under a folder as relative path -> bytes, folders included as path/ -> null.
function snapshot(folder) {
  const found = new Map();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath ?? entry.path, entry.name);
    found.set(relative(folder, path).split('\\').join('/') + (entry.isDirectory() ? '/' : ''), entry.isDirectory() ? null : readFileSync(path));
  }
  return found;
}

test('R14 (Medium): a swap that fails on the second skill keeps the stale copies and says what was updated', async t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/alpha/SKILL.md', skill('alpha', 'New.'));
  write('skills/beta/SKILL.md', skill('beta', 'New.'));
  write('.claude/skills/alpha/SKILL.md', skill('alpha', 'Old.'));
  write('.claude/skills/beta/SKILL.md', skill('beta', 'Old.'));
  write('.claude/skills/old/SKILL.md', skill('old'));
  stage('.claude/skills');
  // Putting the new beta in place fails; moving folders aside and back still works.
  const rename = (from, to) => {
    if (basename(to) === 'beta' && basename(from).startsWith('.skills-new-') && !from.endsWith('.old')) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    return renameSync(from, to);
  };
  assert.throws(() => generateSkills(root, { rename }), error => {
    assert.match(error.message, /could not put \.claude\/skills\/beta in place \(busy\); its old copy was kept; \.claude\/skills\/alpha was already updated and no stale copy was removed; run node scripts\/skills\.mjs again to finish/u);
    return true;
  });
  assert.equal(readFileSync(join(root, '.claude/skills/alpha/SKILL.md'), 'utf8'), skill('alpha', 'New.'));
  assert.equal(readFileSync(join(root, '.claude/skills/beta/SKILL.md'), 'utf8'), skill('beta', 'Old.'));
  assert.ok(existsSync(join(root, '.claude/skills/old/SKILL.md')), 'the stale copy is still there');
  assert.deepEqual(readdirSync(join(root, '.claude/skills')).sort(), ['alpha', 'beta', 'old'], 'no staging folder is left');
  assert.deepEqual(readdirSync(join(root, '.agents/skills')), [], 'the other root\'s staged copies are removed too');
  // Running it again, as the message says, finishes the job.
  const { stdout } = await execute(process.execPath, ['scripts/skills.mjs', root]);
  assert.match(stdout, /^skills: 2 written to .*, 1 stale removed/u);
  assert.equal(readFileSync(join(root, '.claude/skills/beta/SKILL.md'), 'utf8'), skill('beta', 'New.'));
  assert.ok(!existsSync(join(root, '.claude/skills/old')));
});

test('R15 (Low): a link, a junction or a file directly under skills/ is refused, and its copies stay', async t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review'));
  write('outside/linked/SKILL.md', skill('linked'));
  write('.claude/skills/linked/SKILL.md', skill('linked'));
  stage('.claude/skills');
  symlinkSync(join(root, 'outside/linked'), join(root, 'skills/linked'), 'junction');
  assert.throws(() => generateSkills(root), /skills\/linked is not a plain folder .*; nothing was changed/u);
  assert.equal(readFileSync(join(root, '.claude/skills/linked/SKILL.md'), 'utf8'), skill('linked'));
  assert.ok(!existsSync(join(root, '.agents')), 'nothing was started');
  rmSync(join(root, 'skills/linked'));
  write('skills/README.md', 'notes');
  const failed = await execute(process.execPath, ['scripts/skills.mjs', root]).then(() => null, error => error);
  assert.match(failed.stderr, /skills\/README\.md is not a plain folder/u);
});

test('R16 (Low): a stale copy loses only its tracked files, and a folder holding untracked files stays', async t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review'));
  write('.claude/skills/old/SKILL.md', skill('old'));
  write('.claude/skills/old/sub/tracked.md', 'tracked');
  write('.agents/skills/gone/SKILL.md', skill('gone'));
  stage('.claude/skills', '.agents/skills');
  write('.claude/skills/old/notes.md', 'my own notes');
  const { stdout, stderr } = await execute(process.execPath, ['scripts/skills.mjs', root]);
  assert.match(stdout, /, 1 stale removed/u, 'only the folder that is gone counts');
  assert.match(stderr, /\.claude\/skills\/old was kept with its tracked files removed, because it holds files git does not track/u);
  assert.equal(readFileSync(join(root, '.claude/skills/old/notes.md'), 'utf8'), 'my own notes');
  assert.deepEqual(readdirSync(join(root, '.claude/skills/old')), ['notes.md'], 'tracked files and the emptied folder are gone');
  assert.ok(!existsSync(join(root, '.agents/skills/gone')));
});

test('R17 (Low): leftover staging folders are ignored by git', () => {
  for (const path of ['.claude/skills/.skills-new-abc', '.agents/skills/.skills-new-abc.old']) {
    assert.doesNotThrow(() => execFileSync('git', ['check-ignore', '-q', '--', path], { stdio: 'ignore' }), path);
  }
});

test('R18 (Low): half-quoted values and trailing comments are refused; a closing --- may have trailing spaces', () => {
  for (const value of ['"Use when done', '\'Use when done', '"Use" when done']) {
    assert.match(skillProblems('review', skill('review', value))[0], /description: close the quote/u, value);
  }
  for (const value of ['Use when done # a note', '# a note']) {
    assert.match(skillProblems('review', skill('review', value))[0], /description: no trailing comments/u, value);
  }
  // Since Codex round 12 the tab alone refuses this one (R51).
  assert.match(skillProblems('review', skill('review', 'Use when done\t# a note'))[0], /description: no tabs in the value/u);
  assert.deepEqual(skillProblems('review', skill('review', '"Use when # is typed"')), [], 'a # inside quotes is text');
  assert.deepEqual(skillProblems('review', skill('review', 'Use for C#')), [], 'a # with no space before it is text');
  assert.deepEqual(parseSkill('---\nname: review\ndescription: d\n---  \nbody'), { name: 'review', description: 'd', body: 'body' });
  assert.equal(parseSkill('---\nname: review\ndescription: d\n---\t\nbody').body, 'body');
});

test('R19 (Low): a copy keeps its source file\'s mode', { skip: process.platform === 'win32' && 'Windows has no execute bit' }, t => {
  const { root, write } = scratch(t);
  write('skills/review/SKILL.md', skill('review'));
  write('skills/review/scripts/run.sh', 'echo hi\n');
  chmodSync(join(root, 'skills/review/scripts/run.sh'), 0o755);
  generateSkills(root);
  for (const copyRoot of copyRoots) assert.equal(statSync(join(root, copyRoot, 'review/scripts/run.sh')).mode & 0o777, 0o755);
});

test('R20 (nits): Windows reserved names, CRLF only in text files, and a second run changes nothing', async t => {
  for (const name of ['con', 'prn', 'aux', 'nul', 'com1', 'lpt9']) assert.match(skillProblems(name, skill(name))[0], /Windows reserves/u, name);
  for (const name of ['com10', 'console', 'nullable']) assert.deepEqual(skillProblems(name, skill(name)), [], name);
  const files = new Map([['skills/review/SKILL.md', skill('review')], ['skills/review/data.bin', Buffer.from('a\r\nb')], ['skills/review/LICENSE', 'a\r\nb']]);
  for (const root of copyRoots) {
    files.set(`${root}/review/SKILL.md`, skill('review').replace(/\n/gu, '\r\n'));
    files.set(`${root}/review/data.bin`, Buffer.from('a\nb'));
    files.set(`${root}/review/LICENSE`, 'a\nb');
  }
  assert.deepEqual(checkSkills(files).map(finding => finding.path).sort(), ['.agents/skills/review/LICENSE', '.agents/skills/review/data.bin', '.claude/skills/review/LICENSE', '.claude/skills/review/data.bin']);
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review'));
  write('skills/review/scripts/run.mjs', 'console.log(1);\r\n');
  generateSkills(root);
  stage('.');
  const first = copyRoots.map(copyRoot => snapshot(join(root, copyRoot)));
  const again = generateSkills(root);
  assert.deepEqual(again.removed, []);
  assert.deepEqual(copyRoots.map(copyRoot => snapshot(join(root, copyRoot))), first, 'the same bytes, and no .old or staging folder');
  for (const copyRoot of copyRoots) assert.deepEqual(readdirSync(join(root, copyRoot)), ['review']);
});
