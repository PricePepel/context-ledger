// Card F2: `ledger corrections --draft <kind> --out <new folder>` (docs/evals/F2.md).
// Synthetic sessions only (AGENTS.md section 5).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { draftFiles } from '../../src/corrections-draft.mjs';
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
  if (field('name') !== folder || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(folder) || folder.length > 64) problems.push('name');
  const description = field('description') ?? '';
  if (!description.trim() || [...description].length > 1024 || /^[|>]/u.test(description)) problems.push('description');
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
  assert.match(text, /^Section: /mu);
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
  assert.equal(files.get('rules.addition.md').split('\n').filter(line => line.startsWith('- ')).length, 1);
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
    assert.match(readme, /Nothing in the repository was changed/u);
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
  const { stdout } = await run(path, ['--draft', 'unsafe-output', '--out', out]);
  assert.match(stdout, /^corrections: drafted unsafe-output \(2 corrections in 2 sessions\) in /u);
  assert.match(stdout, /scripts\/check-rules\/unsafe-output\.mjs/u);
  assert.deepEqual(readdirSync(dir).sort(), [...before, 'draft'].sort(), 'only the new folder appears');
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
