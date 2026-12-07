// Card F3: regressions from Codex round 3, after the merge (docs/evals/F3.md, R21 to R29).
// The earlier evals are in skills.test.mjs and skills-generate.test.mjs.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { trackedFiles } from '../../scripts/skills-files.mjs';
import { checkSkills, generateSkills, parseSkill, skillProblems } from '../../scripts/skills.mjs';

const execute = promisify(execFile);
const skill = (name, description = 'Use when testing.', body = '\n# Steps\n') => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
const both = (name, rest, text) => ({ [`skills/${name}/${rest}`]: text, [`.claude/skills/${name}/${rest}`]: text, [`.agents/skills/${name}/${rest}`]: text });
const copyRoots = ['.claude/skills', '.agents/skills'];
const unsafe = /[\p{Cc}\p{Cf}]/u;
function scratch(t, { git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-f3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  if (git) execFileSync('git', ['init', '-q'], { cwd: root });
  return { root, write, stage: (...paths) => execFileSync('git', ['add', '--', ...paths], { cwd: root }) };
}
const staging = root => copyRoots.flatMap(copyRoot => (existsSync(join(root, copyRoot)) ? readdirSync(join(root, copyRoot)) : []).filter(name => name.startsWith('.skills-new-')));

test('R21 (Medium): front matter a YAML reader would type as something else, or refuse, is refused', () => {
  const refused = [
    '123', '-7', '1_000', '1.5', '.5', '1e3', '0x1f', '0o17', '0b101', '1:20', '.inf', '-.Inf', '.NaN',
    '2026-12-05', '2026-12-05T10:00:00Z', '2026-12-05 10:00:00 +01:00',
    'yes', 'No', 'on', 'OFF', 'y', 'Null', 'NULL', '<<', '=',
    'Use when: done', 'Use when:', '"\\t"', '"a\\"b"', "'a'b'", '- x', '? x', ': x', '%x', '@x', '`x', ',x', ']', '}',
  ];
  for (const value of refused) {
    const [problem] = skillProblems('review', skill('review', value));
    assert.match(problem ?? '', /^description: /u, value);
  }
  assert.match(skillProblems('123', '---\nname: 123\ndescription: d\n---\n')[0], /^name: use text in quotes/u, 'a number is not a name');
  const read = value => parseSkill(skill('review', value)).description;
  assert.equal(read("'it''s done'"), "it's done", "'' is a quote inside single quotes");
  assert.equal(read('"Use when: done"'), 'Use when: done');
  assert.equal(read('"123"'), '123', 'a quoted number is text');
  for (const value of ['Use for C#', '1.2.3', '-x', 'Use when done.', 'Use after 10:30', 'a:b']) assert.equal(read(value), value, value);
  assert.match(skillProblems('review', skill('review', '"   "'))[0], /must not be empty/u, 'quoted whitespace is empty');
});

test('R22 (Medium): a failed swap reports the state each copy is actually in', async t => {
  // The new copy is in place but its old copy cannot be removed: success, with a warning.
  const first = scratch(t);
  first.write('skills/review/SKILL.md', skill('review', 'New.'));
  first.write('.claude/skills/review/SKILL.md', skill('review', 'Old.'));
  const remove = (path, options) => { if (path.endsWith('.old')) throw new Error('locked'); return rmSync(path, options); };
  const done = generateSkills(first.root, { remove });
  assert.equal(readFileSync(join(first.root, '.claude/skills/review/SKILL.md'), 'utf8'), skill('review', 'New.'));
  assert.deepEqual(done.swapped, ['.claude/skills/review', '.agents/skills/review'], 'the installed copy counts as updated');
  assert.match(done.warning ?? '', /the old copy of \.claude\/skills\/review could not be removed and is at \.claude\/skills\/\.skills-new-[^/;]+\.old; delete it/u);

  // The very first install fails: there was no old copy, and the message says so and says to
  // run the generator again (Codex round 4: this fixture expected "its old copy was kept").
  const second = scratch(t);
  second.write('skills/review/SKILL.md', skill('review'));
  const failing = () => { throw new Error('busy'); };
  assert.throws(() => generateSkills(second.root, { rename: failing }), error => {
    assert.match(error.message, /could not put \.claude\/skills\/review in place \(busy\); it had no old copy, so \.claude\/skills\/review is missing until the generator runs again; no other copy was changed and no stale copy was removed; run node scripts\/skills\.mjs again to finish/u);
    assert.doesNotMatch(error.message, /old copy was kept/u);
    return true;
  });
  // An old copy that cannot even be moved aside is still in place, and the message says that.
  second.write('.claude/skills/review/SKILL.md', skill('review', 'Old.'));
  assert.throws(() => generateSkills(second.root, { rename: failing }), /its old copy was kept/u);
  assert.equal(readFileSync(join(second.root, '.claude/skills/review/SKILL.md'), 'utf8'), skill('review', 'Old.'));

  // Putting the old copy back fails too: the message says the copy is missing and where the old one is.
  const third = scratch(t);
  third.write('skills/review/SKILL.md', skill('review', 'New.'));
  third.write('.claude/skills/review/SKILL.md', skill('review', 'Old.'));
  let calls = 0;
  const rename = (from, to) => {
    calls += 1;
    if (calls >= 2) throw new Error('busy');
    return renameSync(from, to);
  };
  assert.throws(() => generateSkills(third.root, { rename }), error => {
    assert.match(error.message, /its old copy could not be put back and is at \.claude\/skills\/\.skills-new-[^/;]+\.old, so \.claude\/skills\/review is missing until the generator runs again; no other copy was changed and no stale copy was removed; run node scripts\/skills\.mjs again to finish/u);
    return true;
  });
  assert.ok(!existsSync(join(third.root, '.claude/skills/review')));
  await execute(process.execPath, ['scripts/skills.mjs', third.root]);
  assert.equal(readFileSync(join(third.root, '.claude/skills/review/SKILL.md'), 'utf8'), skill('review', 'New.'), 'running it again restores the copy');
});

test('R23 (Medium): a tracked copy spelled in another case is not removed as stale after the swap', t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review', 'New.'));
  write('.claude/skills/Review/SKILL.md', skill('review', 'Old.'));
  stage('.claude/skills');
  const caseInsensitive = existsSync(join(root, '.claude/skills/REVIEW'));
  const result = generateSkills(root);
  assert.equal(readFileSync(join(root, '.claude/skills/review/SKILL.md'), 'utf8'), skill('review', 'New.'), 'the new copy is still there');
  assert.ok(readdirSync(join(root, '.claude/skills')).includes('review'), 'spelled as its source');
  if (caseInsensitive) assert.deepEqual(result.removed, [], 'Review was the live copy, not a stale one');
  else assert.deepEqual(result.removed, ['.claude/skills/Review'], 'on a case-sensitive file system it is a separate, stale folder');
});

test('R24 (Medium): a tracked name that is not UTF-8 stops stale removal instead of matching an untracked file', t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review'));
  write('.claude/skills/old/SKILL.md', skill('old'));
  stage('.claude/skills');
  // A tracked name holding the byte 0xff, which decodes to U+FFFD; only the index holds it.
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: 'tracked' }).toString('utf8').trim();
  const entry = Buffer.concat([Buffer.from(`100644 ${blob}\t.claude/skills/old/`), Buffer.from([0xff]), Buffer.from('.md'), Buffer.from([0])]);
  execFileSync('git', ['update-index', '-z', '--index-info'], { cwd: root, input: entry });
  const untracked = `.claude/skills/old/${String.fromCodePoint(0xfffd)}.md`;
  write(untracked, 'my own file');
  const result = generateSkills(root);
  assert.equal(readFileSync(join(root, untracked), 'utf8'), 'my own file', 'the untracked file stays');
  assert.ok(existsSync(join(root, '.claude/skills/old/SKILL.md')), 'nothing in that root is removed');
  assert.match(result.warning ?? '', /a tracked file name is not UTF-8 in \.claude\/skills, so no stale copy was removed there/u);
  assert.deepEqual(trackedFiles(root, '.claude/skills'), { files: null, problem: 'a tracked file name is not UTF-8' });
});

// R25 guards behaviour main already had, so neither half finds a bug there (Codex round 4).
// R25a fails on main only because runCli was not exported; it would fail if the CLI stopped
// escaping. R25b fails on main only because main had no writeFile hook; it would fail if a copy
// were installed before every staging write had succeeded.
test('R25a (Low): the CLI escapes any error or warning it prints', async t => {
  const { root, write } = scratch(t);
  write('skills/review/SKILL.md', skill('review'));
  const { runCli } = await import('../../scripts/skills.mjs');
  assert.equal(typeof runCli, 'function', 'the command line can be driven from a test');
  const raw = `${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x202e)}`;
  const printed = [];
  const sink = { log: line => printed.push(line), error: line => printed.push(line) };
  assert.equal(runCli(root, { ...sink, generate: () => { throw new Error(`EPERM: rename '${raw}x'`); } }), 1);
  assert.equal(runCli(root, { ...sink, generate: () => ({ written: [], removed: [], warning: `kept ${raw}y` }) }), 0);
  assert.equal(printed.length, 3);
  for (const line of printed) assert.doesNotMatch(line, unsafe, line);
  assert.match(printed[0], /EPERM: rename '\\u001b\[31m\\u202ex'/u);
  assert.match(printed[2], /kept \\u001b\[31m\\u202ey/u);
});

test('R25b (Low): a staging write that fails after other copies were staged installs nothing', t => {
  // The fourth and last write (the second root's second skill) fails: no copy is installed.
  const other = scratch(t);
  other.write('skills/alpha/SKILL.md', skill('alpha', 'New.'));
  other.write('skills/beta/SKILL.md', skill('beta', 'New.'));
  for (const copyRoot of copyRoots) other.write(`${copyRoot}/alpha/SKILL.md`, skill('alpha', 'Old.'));
  let writes = 0;
  const writeFile = (path, bytes) => {
    writes += 1;
    if (writes === 4) throw new Error('disk full');
    return writeFileSync(path, bytes);
  };
  assert.throws(() => generateSkills(other.root, { writeFile }), /could not build the new copies \(disk full\); nothing was changed/u);
  for (const copyRoot of copyRoots) {
    assert.equal(readFileSync(join(other.root, copyRoot, 'alpha/SKILL.md'), 'utf8'), skill('alpha', 'Old.'), copyRoot);
    assert.deepEqual(readdirSync(join(other.root, copyRoot)), ['alpha'], `${copyRoot}: no beta and no staging folder`);
  }
});

test('R26 (Low): a second run replaces no copy, and a changed source replaces only its copies', async t => {
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/alpha/SKILL.md', skill('alpha'));
  write('skills/beta/SKILL.md', skill('beta'));
  write('skills/beta/scripts/run.mjs', 'console.log(1);\n');
  generateSkills(root);
  stage('.');
  let renames = 0;
  const rename = (from, to) => { renames += 1; return renameSync(from, to); };
  const mtime = statSync(join(root, '.claude/skills/alpha/SKILL.md')).mtimeMs;
  const again = generateSkills(root, { rename });
  assert.equal(renames, 0, 'nothing is moved');
  assert.deepEqual(again.swapped, []);
  assert.equal(statSync(join(root, '.claude/skills/alpha/SKILL.md')).mtimeMs, mtime);
  // The command line counts only skills it wrote (Codex round 5: it said "2 written" here).
  const { runCli } = await import('../../scripts/skills.mjs');
  const said = [];
  assert.equal(runCli(root, { log: line => said.push(line), error: () => {} }), 0);
  assert.deepEqual(said, ['skills: 0 written to .claude/skills and .agents/skills, 2 already up to date']);
  write('skills/beta/scripts/run.mjs', 'console.log(2);\n');
  mkdirSync(join(root, '.agents/skills/alpha/empty'));
  assert.deepEqual(generateSkills(root, { rename }).swapped, ['.claude/skills/beta', '.agents/skills/alpha', '.agents/skills/beta'], 'a changed source, or a copy with an extra folder, is replaced');
  assert.deepEqual(staging(root), []);
});

test('R27 (Low): the checker reports a file directly under skills/, and a file where a copy folder belongs', async t => {
  const files = new Map(Object.entries({ ...both('review', 'SKILL.md', skill('review')), 'skills/README.md': 'notes', '.agents/skills/README.md': 'not a copy name' }));
  files.delete('.claude/skills/review/SKILL.md');
  files.set('.claude/skills/review', 'a file');
  const found = checkSkills(files).map(({ path, rule, message }) => `${rule} ${path} ${message}`);
  assert.ok(found.includes('skill skills/README.md each entry in skills must be a skill folder, not a file or link; move it into a skill folder or remove it'), found.join('\n'));
  assert.ok(found.includes('skill-copy .claude/skills/review a file stands where the copy of skills/review belongs (names that differ only in case are one entry on Windows and macOS); remove it, then run node scripts/skills.mjs'), found.join('\n'));
  assert.ok(!found.some(line => line.includes('.agents/skills/README.md')), 'another file under a copy root is not the generator\'s');
  const { root, write, stage } = scratch(t, { git: true });
  write('skills/review/SKILL.md', skill('review'));
  for (const copyRoot of copyRoots) write(`${copyRoot}/review/SKILL.md`, skill('review'));
  write('skills/README.md', 'notes');
  stage('.');
  const failed = await execute(process.execPath, ['scripts/check.mjs', root]).then(() => null, error => error);
  assert.ok(failed, 'check exits nonzero');
  assert.match(failed.stdout, /skills\/README\.md:1:1 {2}skill {2}each entry in skills must be a skill folder/u);
});

test('R28 (Low): a SKILL.md that is a folder or a link is refused before it is read', t => {
  const { root, write } = scratch(t);
  write('skills/review/notes.md', 'x');
  mkdirSync(join(root, 'skills/review/SKILL.md'));
  assert.throws(() => generateSkills(root), /skills: skills\/review\/SKILL\.md is not a plain file \(a link, folder or device is refused\); nothing was changed/u);
  rmSync(join(root, 'skills/review/SKILL.md'), { recursive: true });
  write('outside/SKILL.md', skill('review'));
  try {
    symlinkSync(join(root, 'outside/SKILL.md'), join(root, 'skills/review/SKILL.md'), 'file');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('this account cannot create file links');
    throw error;
  }
  assert.throws(() => generateSkills(root), /skills\/review\/SKILL\.md is not a plain file/u);
  assert.ok(!existsSync(join(root, '.claude')), 'nothing was started');
});

test('R28 (Low): a SKILL.md that is a FIFO does not block the run', { skip: process.platform === 'win32' && 'Windows has no FIFOs' }, async t => {
  const { root } = scratch(t);
  mkdirSync(join(root, 'skills/review'), { recursive: true });
  execFileSync('mkfifo', [join(root, 'skills/review/SKILL.md')]);
  const failed = await execute(process.execPath, ['scripts/skills.mjs', root], { timeout: 10_000 }).then(() => null, error => error);
  assert.ok(failed && !failed.killed, 'the generator exits by itself');
  assert.match(failed.stderr, /skills\/review\/SKILL\.md is not a plain file/u);
});

// The number of parse errors from a PowerShell run of parserScript, or null when the run gives
// no success marker: no PowerShell, or a parser it may not call, as in Constrained Language
// mode, where the call fails on stderr and the old helper read the bare "0" as success (Codex
// round 4). Errors stop the script, so the marker is printed only once ParseInput has returned.
const parserScript = "$ErrorActionPreference = 'Stop'; try { $t = $null; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$t, [ref]$e); 'parsed:' + @($e).Count } catch { 'unavailable' }";
function parserResult(run) {
  if (!run || run.error || run.status !== 0) return null;
  const marker = String(run.stdout ?? '').match(/^parsed:(\d+)\r?$/mu);
  return marker ? Number(marker[1]) : null;
}
function powershellErrors(text) {
  for (const shell of ['pwsh', 'powershell']) {
    const result = parserResult(spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', parserScript], { input: text, encoding: 'utf8' }));
    if (result !== null) return result;
  }
  return null;
}

test('R29b (Low): a parser run with no success marker counts as unavailable, not as a clean parse', () => {
  assert.equal(parserResult({ status: 0, stdout: '0\r\n', stderr: 'Cannot invoke method. Method invocation is supported only on core types in this language mode.' }), null, 'Constrained Language mode');
  assert.equal(parserResult({ status: 0, stdout: 'unavailable\r\n' }), null);
  assert.equal(parserResult({ error: new Error('ENOENT') }), null, 'no PowerShell');
  assert.equal(parserResult({ status: 1, stdout: 'parsed:0\n' }), null, 'a failed run');
  assert.equal(parserResult({ status: 0, stdout: 'parsed:0\r\n' }), 0);
  assert.equal(parserResult({ status: 0, stdout: 'parsed:2\n' }), 2);
});

test('R29 (Low): the review skill gives a stdin-closing launch for POSIX shells and one PowerShell parses', t => {
  const step = readFileSync('skills/codex-review/SKILL.md', 'utf8').split('\n').find(line => line.startsWith('3. '));
  const posix = step.match(/POSIX shell[^:]*: `([^`]+)`/u)?.[1];
  const powershell = step.match(/In PowerShell[^:]*: `([^`]+)`/u)?.[1];
  assert.equal(posix, 'codex exec --sandbox read-only --json -C . -- "$(cat prompt.txt)" < /dev/null > review.jsonl');
  assert.equal(powershell, 'cmd /c "codex exec --sandbox read-only --json -C . - < prompt.txt > review.jsonl"');
  const errors = powershellErrors(powershell);
  if (errors === null) return t.skip("no PowerShell whose parser this test may call (none installed, or Constrained Language mode)");
  assert.equal(errors, 0, 'the PowerShell form parses');
  assert.ok(powershellErrors(posix) > 0, 'the POSIX form does not, which is why both are given');
});

// Codex round 4 regressions (R30 to R34; R22, R25 and R29 above were changed in that round too).
test('R30 (Medium): a front matter value continued on the next line is refused', () => {
  const long = 'x'.repeat(1024);
  for (const text of [
    `---\nname: review\ndescription: first\n  ${long}\n---\n`,
    `---\nname: review\ndescription: first\n\n  ${long}\n---\n`,
    `---\nname: review\ndescription: first\n${long}\n---\n`,
    '---\nname: review\n  more\ndescription: d\n---\n',
  ]) {
    assert.match(skillProblems('review', text)[0] ?? '', /^front matter line \d+: write each field as key: value on one line/u, text.slice(0, 60));
  }
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription: d\n# a comment\nlicense: MIT\n---\n'), [], 'a comment and another one-line key are fine');
});

test('R32 (Medium): the F3 eval opts out of the User\'s view rule with a reason', async () => {
  const { usersViewProblem } = await import('../../scripts/users-view.mjs');
  assert.equal(usersViewProblem('F3.md', readFileSync('docs/evals/F3.md', 'utf8')) ?? null, null);
});

test('R33 (Low): a tracked file under a copy root that differs from a source name only in case is reported', () => {
  const files = new Map(Object.entries(both('review', 'SKILL.md', skill('review'))));
  files.delete('.claude/skills/review/SKILL.md');
  files.set('.claude/skills/Review', 'a file');
  const found = checkSkills(files).filter(finding => finding.path === '.claude/skills/Review').map(finding => finding.message);
  assert.deepEqual(found, ['a file stands where the copy of skills/review belongs (names that differ only in case are one entry on Windows and macOS); remove it, then run node scripts/skills.mjs']);
});

test('R34 (Low): the PowerShell form of step 2 writes the prompt as the script\'s own UTF-8 bytes', t => {
  const step = readFileSync('skills/codex-review/SKILL.md', 'utf8').split('\n').find(line => line.startsWith('2. '));
  const posix = step.match(/POSIX shell[^:]*: `([^`]+)`/u)?.[1];
  const powershell = step.match(/In PowerShell[^:]*: `([^`]+)`/u)?.[1];
  assert.equal(posix, 'node skills/codex-review/scripts/review-prompt.mjs <card> <round> > prompt.txt');
  assert.equal(powershell, 'cmd /c "node skills/codex-review/scripts/review-prompt.mjs <card> <round> > prompt.txt"');
  if (process.platform !== 'win32') return t.skip('cmd and Windows PowerShell are Windows-only');
  // The line runs as written, from the repository root, with only the file name changed to one no
  // other file has. It writes a relative path, so the test no longer depends on whether the
  // temporary folder's path holds a space (Codex rounds 5 and 6).
  const name = `.f3-r34-${process.pid}-${Date.now()}.txt`;
  const out = join(process.cwd(), name);
  t.after(() => rmSync(out, { force: true }));
  const command = powershell.replace('<card> <round>', 'F3 2').replace('> prompt.txt', `> ${name}`);
  const run = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', cwd: process.cwd() });
  // Skipped only when PowerShell itself can't start; a line that runs and fails is a failure (Codex round 5).
  if (run.error) return t.skip(`Windows PowerShell is not available (${run.error.message})`);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(existsSync(out), 'the prompt file was written');
  const written = readFileSync(out);
  const expected = execFileSync(process.execPath, ['skills/codex-review/scripts/review-prompt.mjs', 'F3', '2']);
  assert.ok(!written.includes(0), 'no NUL bytes, so not UTF-16');
  assert.notDeepEqual([...written.subarray(0, 2)], [0xff, 0xfe], 'no UTF-16 byte order mark');
  assert.ok(written.equals(expected), 'the same bytes the script prints');
});

test('R35 (Medium, round 5): one fixed front matter format; quoted keys, repeated keys and nested values are refused', () => {
  const long = 'x'.repeat(1025);
  for (const [text, message] of [
    [`---\nname: review\ndescription: first\n'description': ${long}\n---\n`, /^front matter line 4: /u],
    [`---\nname: review\ndescription: first\n"description": ${long}\n---\n`, /^front matter line 4: /u],
    ['---\nname: review\ndescription: d\nlicense: MIT\nlicense: BSD\n---\n', /^license appears twice$/u],
    ['---\nname: review\ndescription: d\nmetadata:\n  nested: x\n---\n', /^front matter line 5: /u],
    ['---\nname: review\ndescription: d\n- item\n---\n', /^front matter line 4: /u],
    ['---\nname: review\ndescription:d\n---\n', /^front matter line 3: /u],
  ]) assert.match(skillProblems('review', text)[0] ?? '', message, text.slice(0, 50));
});

test('R36 (Low, rounds 5 and 6): a space-indented comment is not a continued value; a tab-indented one is refused, as YAML does', () => {
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription: first\n  # a comment\n---\n'), []);
  assert.match(skillProblems('review', '---\nname: review\n\t# tab comment\ndescription: d\n---\n')[0] ?? '', /^front matter line 3: /u);
});

test('R37 (Low, round 5): a case-different file beside a tracked copy folder is no obstruction', () => {
  const bytes = skill('review');
  const files = new Map([
    ['skills/review/SKILL.md', bytes],
    ['.claude/skills/review/SKILL.md', bytes],
    ['.agents/skills/review/SKILL.md', bytes],
    ['.claude/skills/Review', 'unrelated'],
  ]);
  assert.deepEqual(checkSkills(files).filter(finding => finding.rule === 'skill-copy'), [], 'a case-sensitive checkout holds both');
  files.delete('.claude/skills/review/SKILL.md');
  assert.ok(checkSkills(files).some(finding => finding.rule === 'skill-copy' && finding.path === '.claude/skills/Review'), 'without the copy folder the file still blocks it');
});

// Codex round 6 regressions (R38 to R40; R34 and R36 above were changed in that round too).
test('R38 (Medium, round 6): a value may not start or end with a space character other than a plain space', () => {
  for (const space of [0xa0, 0x2003, 0x3000, 0x85]) {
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

test('R40 (Low, round 6): only a plain space or tab separates the key from its value', () => {
  const nbsp = String.fromCodePoint(0xa0);
  assert.match(skillProblems('review', `---\nname: review\ndescription:${nbsp}d\n---\n`)[0] ?? '', /^front matter line 3: /u);
  assert.deepEqual(skillProblems('review', '---\nname: review\ndescription:\td\n---\n'), []);
});
