// Card F2: `ledger corrections --draft <kind> --out <new folder>` (docs/evals/F2.md).
// Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { draftFiles, writeDraft } from '../../src/corrections-draft.mjs';
import { cp, ledgerWith, run } from './corrections-fixtures.mjs';

const execute = promisify(execFile);
const marker = 'SECRET-EXCERPT-TEXT';
const kindOf = (id, home, extra = {}) => ({
  id, label: 'Unsafe text output', home, repeated: true, corrections: 3, sessions: 2,
  citations: [
    { sessionId: 'abcdef0123456789', key: 'k1', line: 4, excerpt: `${marker} one` },
    { sessionId: 'fedcba9876543210', key: 'k2', line: 9, excerpt: `${marker} two` },
    { sessionId: `bad${cp(0x1b)}id;rm`, key: 'k3', line: 2, excerpt: `${marker} three` },
  ],
  ...extra,
});
const terms = ['innerhtml', 'escape'];
// A nested node --test reports to the parent runner unless this is cleared.
const { NODE_TEST_CONTEXT: _parent, ...childEnv } = process.env;
// Card F3's SKILL.md rules (scripts/skills.mjs on its branch): a slug name matching the folder,
// at most 64 characters, and a one-line description of 1 to 1,024 characters.
function skillProblems(folder, text) {
  const [, front] = text.match(/^---\n([\s\S]*?)\n---\n/u) ?? [];
  if (!front) return ['no front matter'];
  const field = key => front.match(new RegExp(`^${key}: (.*)$`, 'mu'))?.[1];
  const problems = [];
  if (field('name') !== `"${folder}"` ||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(folder) || folder.length > 64) problems.push('name');
  // Valid YAML too (Codex round 1): a double-quoted value with no quote or backslash inside,
  // since a plain value holding ": " is not YAML.
  const quoted = /^"([^"\\]*)"$/u.exec(field('description') ?? '');
  if (!quoted) return [...problems, 'description must be a double-quoted YAML value'];
  const description = quoted[1];
  if (!description.trim() || [...description].length > 1024) problems.push('description');
  return problems;
}
const scratch = t => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-f2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const writeAll = (root, files) => {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

test('E1: a check kind drafts a rule stub and a test that runs and passes', async t => {
  const files = draftFiles(kindOf('unsafe-output', 'check'), terms);
  assert.deepEqual([...files.keys()].sort(), ['README.md', 'scripts/check-rules/unsafe-output.mjs', 'tests/scripts/check-rules/unsafe-output.test.mjs']);
  const root = scratch(t);
  writeAll(root, files);
  const { stdout } = await execute(process.execPath, ['--test', '--test-reporter=tap', 'tests/scripts/check-rules/unsafe-output.test.mjs'], { cwd: root, env: childEnv });
  assert.match(stdout, /# pass [1-9]/);
  assert.match(stdout, /# fail 0/);
});

test('E2: an agents kind drafts one AGENTS.md line and names its section', () => {
  const files = draftFiles(kindOf('git-workflow', 'agents'), ['commit']);
  assert.deepEqual([...files.keys()].sort(), ['AGENTS.addition.md', 'README.md']);
  const text = files.get('AGENTS.addition.md');
  assert.match(text, /^Section: 3. Branches and pull requests$/mu);
  assert.match(text, /^- Never commit or push on main/mu, "a proposed rule, not a TODO");
  assert.doesNotMatch(text, /TODO/u);
  assert.match(draftFiles(kindOf("my-kind", "agents"), ["foo"]).get("AGENTS.addition.md"), /^- Unsafe text output: before handing work back, check it for `foo`/mu, "a kind the person added gets a rule from its label and terms");
  assert.equal(text.split('\n').filter(line => line.startsWith('- ')).length, 1, 'one proposed line');
});

test('E3: a skill kind drafts a SKILL.md that passes card F3\'s rules', () => {
  const files = draftFiles(kindOf('verify-before-claiming', 'skill'), ['verify', 'screenshot']);
  assert.deepEqual([...files.keys()].sort(), ['README.md', 'skills/verify-before-claiming/SKILL.md']);
  assert.deepEqual(skillProblems('verify-before-claiming', files.get('skills/verify-before-claiming/SKILL.md')), []);
  assert.match(files.get('skills/verify-before-claiming/SKILL.md'), /^1\. /mu, 'numbered steps');
  const long = draftFiles(kindOf('verify-before-claiming', 'skill'), Array.from({ length: 200 }, (_, index) => `term number ${index}`));
  assert.deepEqual(skillProblems('verify-before-claiming', long.get('skills/verify-before-claiming/SKILL.md')), [], 'a long term list still fits the description limit');
});

test('E4: a rule kind drafts one always-on rule line', () => {
  const files = draftFiles(kindOf('plain-language', 'rule'), ['jargon']);
  assert.deepEqual([...files.keys()].sort(), ['README.md', 'rules.addition.md']);
  assert.doesNotMatch(files.get("rules.addition.md"), /TODO/u);
  assert.equal(files.get("rules.addition.md").split('\n').filter(line => line.startsWith('- ')).length, 1);
});

test('E5: drafts hold counts, terms and citations, never excerpt text, and stored values are made plain', () => {
  const hostile = kindOf('unsafe-output', 'check', { label: `Bad${cp(0x202e)}label\nSecond line` });
  for (const home of ['check', 'agents', 'skill', 'rule']) {
    const files = draftFiles({ ...hostile, home }, [`inner${cp(0x2028)}html`, 'a"b\\c']);
    const all = [...files.values()].join('\n');
    assert.doesNotMatch(all, new RegExp(marker, 'u'), `${home}: no transcript text`);
    assert.doesNotMatch(all, /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, `${home}: no raw control or format characters`);
    const readme = files.get('README.md');
    assert.match(readme, /3 corrections in 2 sessions/u);
    assert.match(readme, /abcdef012345 line 4/u);
    assert.match(readme, /fedcba987654 line 9/u);
    assert.doesNotMatch(readme, /bad|;rm/u, `${home}: a session ID with other characters is left out`);
    assert.match(readme, /1 citation left out/u);
    assert.match(readme, /Nothing outside this folder was changed/u);
    for (const [path, text] of files) if (!path.endsWith(".test.mjs")) assert.match(text, /inner html/u, `${home}: ${path} names the terms`);
  }
  const stub = draftFiles(hostile, ['a"b\\c']).get('scripts/check-rules/unsafe-output.mjs');
  assert.match(stub, /\["a\\"b\\\\c"\]/u, 'terms are written as JSON');
});

test('E6: the command writes the drafts to a new folder and nothing else', async t => {
  const { dir, path } = ledgerWith([
    { turns: [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']] },
    { turns: [['user', 'Show names.'], ['assistant', 'Done.'], ['user', 'You forgot to escape it again.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'draft');
  const before = readdirSync(dir).sort();
  const ledgerBytes = readFileSync(path);
  const { stdout } = await run(path, ['--draft', 'unsafe-output', '--out', out]);
  assert.deepEqual(stdout.trimEnd().split(/\r?\n/u), [
    `corrections: drafted unsafe-output (2 corrections in 2 sessions) in ${out}`,
    '  README.md', '  scripts/check-rules/unsafe-output.mjs', '  tests/scripts/check-rules/unsafe-output.test.mjs',
  ], 'the destination and every file are printed');
  assert.deepEqual(readdirSync(dir).sort(), [...before, 'draft'].sort(), 'only the new folder appears');
  assert.ok(readFileSync(path).equals(ledgerBytes), 'the ledger is unchanged');
  assert.ok(existsSync(join(out, 'tests/scripts/check-rules/unsafe-output.test.mjs')));
  const all = readdirSync(out, { recursive: true }).filter(name => name.endsWith('.md') || name.endsWith('.mjs')).map(name => readFileSync(join(out, name), 'utf8')).join('\n');
  assert.doesNotMatch(all, /escape the label first|You forgot/u, 'no transcript text');
});

test('E7: an unknown, missing or once-only kind is refused and nothing is written', async t => {
  const { dir, path } = ledgerWith([
    { turns: [['user', 'Make the list.'], ['assistant', 'Done.'], ['user', 'No, escape the label first.']] },
    { turns: [['user', 'Make it.'], ['assistant', 'Done.'], ['user', 'Wrong, add a test.']] },
    { turns: [['user', 'Again.'], ['assistant', 'Done.'], ['user', 'You forgot the test again.']] },
  ]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'draft');
  await assert.rejects(run(path, ['--draft', 'no-such-kind', '--out', out]), error => /No kind no-such-kind in the correction catalogue\./u.test(error.stderr));
  await assert.rejects(run(path, ['--draft', 'Bad Kind', '--out', out]), error => /No kind Bad Kind in the correction catalogue\./u.test(error.stderr));
  await assert.rejects(run(path, ['--draft', 'scope', '--out', out]), error => /No correction of kind scope was found\./u.test(error.stderr));
  await assert.rejects(run(path, ['--draft', 'unsafe-output', '--out', out]), error => /unsafe-output was seen in 1 session only; only a kind seen in two or more can be drafted\./u.test(error.stderr));
  assert.ok(!existsSync(out));
  await run(path, ['--draft', 'tests-and-evals', '--out', out]);
  assert.ok(existsSync(join(out, 'AGENTS.addition.md')), 'a repeated kind drafts');
});

test('E8: --out must be new with an existing parent, and --draft needs --out and no --json', async t => {
  const dir = scratch(t);
  const missing = join(dir, 'none.sqlite');
  const exists = join(dir, 'exists');
  mkdirSync(exists);
  writeFileSync(join(exists, 'keep.txt'), 'keep');
  await assert.rejects(run(missing, ['--draft', 'scope', '--out', exists]), error => /already exists; choose a new folder/u.test(error.stderr));
  assert.deepEqual(readdirSync(exists), ['keep.txt']);
  await assert.rejects(run(missing, ['--draft', 'scope', '--out', join(dir, 'no', 'such')]), error => /parent folder does not exist/u.test(error.stderr));
  await assert.rejects(run(missing, ['--draft', 'scope']), error => /Usage:/u.test(error.stderr));
  await assert.rejects(run(missing, ['--out', join(dir, 'x')]), error => /Usage:/u.test(error.stderr));
  await assert.rejects(run(missing, ['--draft', 'scope', '--out', join(dir, 'x'), '--json']), error => /Usage:/u.test(error.stderr));
  assert.ok(!existsSync(join(dir, 'x')) && !existsSync(join(dir, 'no')));
});

// Codex round 1 regressions.
test('R1: the generated check test passes whatever the first term is', async t => {
  for (const first of ['line', 'e', 'mentions']) {
    const root = scratch(t);
    writeAll(root, draftFiles(kindOf('unsafe-output', 'check'), [first, 'first']));
    const { stdout } = await execute(process.execPath, ['--test', '--test-reporter=tap', 'tests/scripts/check-rules/unsafe-output.test.mjs'], { cwd: root, env: childEnv });
    assert.match(stdout, /# fail 0/u, first);
  }
});

test('R2: a failed write leaves nothing at --out, and the same folder can be used again', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  const files = draftFiles(kindOf('unsafe-output', 'check'), terms);
  let writes = 0;
  const failing = (...args) => {
    writes += 1;
    if (writes === 2) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    return writeFileSync(...args);
  };
  assert.throws(() => writeDraft(out, files, failing), /no space/u);
  assert.deepEqual(readdirSync(dir), [], 'no folder and no partial folder is left');
  writeDraft(out, files);
  assert.deepEqual(readdirSync(out, { recursive: true }).filter(name => name.endsWith('.md') || name.endsWith('.mjs')).sort(), [...files.keys()].map(path => path.split('/').join(sep)).sort());
});

// Codex round 2 regressions.
test('R3: a kind whose terms have no visible character is refused', () => {
  assert.throws(() => draftFiles(kindOf('unsafe-output', 'check'), [cp(0x200b), ' ']), /Kind unsafe-output has no term with a visible character; add one to rules\/correction-kinds\.json\./u);
});

test('R4: an ID that is an Object property gets the rule built from its label, in both homes', () => {
  for (const home of ['agents', 'rule']) {
    const files = draftFiles(kindOf('constructor', home), ['foo']);
    const text = files.get(home === 'agents' ? 'AGENTS.addition.md' : 'rules.addition.md');
    assert.match(text, /^- Unsafe text output: before handing work back, check it for `foo`, the words these corrections used, and fix what they point at\.$/mu, home);
  }
});

test('R5: E4 proposes the catalogue rule word for word', () => {
  assert.match(draftFiles(kindOf('plain-language', 'rule'), ['jargon']).get('rules.addition.md'), /^- Write short, plain sentences: no jargon, no filler, and no bold or dashes for emphasis\.$/mu);
});

test('R6: the skill name is quoted, so a slug such as true stays text', () => {
  const text = draftFiles(kindOf('true', 'skill'), ['verify']).get('skills/true/SKILL.md');
  assert.match(text, /^name: "true"$/mu);
  assert.deepEqual(skillProblems('true', text), []);
  assert.throws(() => draftFiles(kindOf('a'.repeat(65), 'skill'), ['x']), /longer than 64 characters/u, 'a skill name over 64 characters is refused, as the eval says');
});

test('R7: a folder that appears at --out after the command checked is left alone', t => {
  const dir = scratch(t);
  const out = join(dir, 'draft');
  mkdirSync(out);
  writeFileSync(join(out, 'theirs.txt'), 'theirs');
  let writes = 0;
  assert.throws(() => writeDraft(out, draftFiles(kindOf('unsafe-output', 'check'), terms), (...args) => { writes += 1; return writeFileSync(...args); }), /The output folder appeared while the draft was written/u);
  assert.equal(writes, 0, 'nothing is written');
  assert.deepEqual(readdirSync(dir), ['draft']);
  assert.deepEqual(readdirSync(out), ['theirs.txt']);
});

// Claude code-reviewer round regressions (commit 8dd0072).
test('C1: files are written straight inside --out, so the parent never holds a staging folder', t => {
  const dir = scratch(t);
  const out = join(dir, 'x'.repeat(200));
  const files = draftFiles(kindOf('unsafe-output', 'check'), terms);
  const seen = [];
  writeDraft(out, files, (path, ...rest) => {
    assert.deepEqual(readdirSync(dir), [basename(out)], 'only --out is in the parent while writing');
    seen.push(path);
    return writeFileSync(path, ...rest);
  });
  assert.deepEqual(seen.sort(), [...files.keys()].map(path => join(out, path)).sort());
});

test('C1: a failed write or folder removes --out entirely and leaves the parent as it was', t => {
  const files = draftFiles(kindOf('unsafe-output', 'check'), terms);
  for (const failAt of [1, 2, files.size]) {
    const dir = scratch(t);
    writeFileSync(join(dir, 'keep.txt'), 'keep');
    let writes = 0;
    const failing = (...args) => {
      writes += 1;
      if (writes === failAt) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      return writeFileSync(...args);
    };
    assert.throws(() => writeDraft(join(dir, 'draft'), files, failing), /no space/u);
    assert.deepEqual(readdirSync(dir), ['keep.txt'], `write ${failAt}`);
  }
  // A failure that is not the writer's: a folder cannot be made where a file was just written.
  const dir = scratch(t);
  assert.throws(() => writeDraft(join(dir, 'draft'), new Map([['a', 'x'], ['a/b', 'y']])), error => ['EEXIST', 'ENOTDIR'].includes(error.code));
  assert.deepEqual(readdirSync(dir), []);
});

test('C2: the generated stub reads bytes, matches whole words and counts columns on the original line', async t => {
  const root = scratch(t);
  writeAll(root, draftFiles(kindOf('unsafe-output', 'check'), ['line', 'innerhtml']));
  const { findings } = await import(pathToFileURL(join(root, 'scripts/check-rules/unsafe-output.mjs')).href);
  const found = findings('a.mjs', Buffer.from(`a deadline\nthe line\n${cp(0x130)} line\nInnerHTML`));
  assert.deepEqual(found.map(({ line, column }) => [line, column]), [[2, 5], [3, 3], [4, 1]], '"deadline" is not a finding; the dotted capital I does not shift the column');
  assert.equal(findings('a.mjs', new Uint8Array(Buffer.from('line'))).length, 1);
  const { stdout } = await execute(process.execPath, ['--test', '--test-reporter=tap', 'tests/scripts/check-rules/unsafe-output.test.mjs'], { cwd: root, env: childEnv });
  assert.match(stdout, /# pass 3/u);
  assert.match(stdout, /# fail 0/u);
});

test('C3: terms are code spans and labels are escaped in every Markdown file', () => {
  const label = '# Heading [x](http://e) <b>';
  for (const home of ['check', 'agents', 'skill', 'rule']) {
    const files = draftFiles(kindOf('my-kind', home, { label }), ['[x](http://e)', '<img src=x>', 'a`b']);
    for (const [path, text] of files) {
      if (!path.endsWith('.md')) continue;
      const body = text.replace(/^---\n[\s\S]*?\n---\n/u, '');
      assert.match(body, /`\[x\]\(http:\/\/e\)`, `<img src=x>`, `a'b`/u, `${home} ${path}: terms in code spans`);
      const outside = body.replace(/`[^`\n]*`/gu, '');
      assert.doesNotMatch(outside, /<img|<b>|(?<!\\)\[x|\]\(/u, `${home} ${path}: no link or tag outside code`);
      assert.doesNotMatch(outside, /^(?:#+|-) +#/mu, `${home} ${path}: a label starting with # is not a heading`);
      assert.match(body, /\\# Heading \\\[x\\\]\\\(http:\/\/e\\\) \\<b\\>/u, `${home} ${path}: the label is escaped`);
    }
  }
});

test('C4: a kind ID Windows reserves is refused where it would name a file', () => {
  for (const id of ['con', 'NUL', 'com1', 'Lpt9', 'aux', 'prn']) {
    for (const home of ['check', 'skill']) {
      assert.throws(() => draftFiles(kindOf(id, home), ['x']), /reserves for a device.*rules\/correction-kinds\.json/u, `${id} ${home}`);
    }
  }
  for (const id of ['com0', 'console', 'nul-check']) assert.ok(draftFiles(kindOf(id, 'check'), ['x']).size === 3, id);
});

test('C5: --out under a file is refused with its own message, and nothing is written', async t => {
  const dir = scratch(t);
  const file = join(dir, 'file.txt');
  writeFileSync(file, 'keep');
  const missing = join(dir, 'none.sqlite');
  await assert.rejects(run(missing, ['--draft', 'scope', '--out', join(file, 'x')]), error => /The parent of the output folder is not a folder: .*file\.txt/u.test(error.stderr));
  await assert.rejects(run(missing, ['--draft', 'scope', '--out', join(file, 'a', 'b')]), error => /parent folder does not exist|parent of the output folder is not a folder/u.test(error.stderr));
  assert.deepEqual(readdirSync(dir), ['file.txt']);
  assert.equal(readFileSync(file, 'utf8'), 'keep');
});

test('C6: the README says which command runs the generated test', () => {
  assert.match(draftFiles(kindOf('unsafe-output', 'check'), terms).get('README.md'), /`node --test "tests\/\*\*\/\*\.test\.mjs"`/u);
});

test('C7: a link at --out whose target is missing is refused, nothing is written and the link is left alone', async t => {
  const dir = scratch(t);
  const target = join(dir, 'missing');
  const out = join(dir, 'link');
  let made = false;
  for (const type of process.platform === 'win32' ? ['dir', 'junction'] : [undefined]) {
    try {
      symlinkSync(target, out, type);
      made = true;
      break;
    } catch { /* try the next kind of link */ }
  }
  if (!made) return t.skip('neither a symbolic link nor a junction can be created here');
  const link = readlinkSync(out);
  await assert.rejects(run(join(dir, 'none.sqlite'), ['--draft', 'scope', '--out', out]), error => /already exists; choose a new folder/u.test(error.stderr));
  assert.ok(lstatSync(out).isSymbolicLink(), 'the link is still there');
  assert.equal(readlinkSync(out), link);
  assert.ok(!existsSync(target), 'nothing was written through the link');
  assert.deepEqual(readdirSync(dir).sort(), ['link']);
});
