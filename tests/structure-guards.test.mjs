// Card H18: guards that keep code files small and src/lib/ a leaf, before any file moves.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFile } from '../scripts/check.mjs';
import { libBoundaryFindings, lineCount, sizeBudget, sizeFinding } from '../scripts/check-structure.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const utf8 = text => Buffer.from(text, 'utf8');
const rules = findings => findings.map(finding => finding.rule);
const linesOf = count => 'x\n'.repeat(count);

test('card H18: lines are counted without a final empty line, with LF or CRLF', () => {
  assert.equal(lineCount(''), 0);
  assert.equal(lineCount('a'), 1);
  assert.equal(lineCount('a\n'), 1);
  assert.equal(lineCount('a\nb'), 2);
  assert.equal(lineCount('a\r\nb\r\n'), 2);
  assert.equal(lineCount('a\n\n'), 2, 'one blank line still counts');
});

test('card H18: a new code file over the budget is a finding; at the budget it passes', () => {
  const none = new Map();
  assert.equal(sizeBudget, 400);
  assert.equal(sizeFinding('src/a.mjs', linesOf(400), none), null);
  assert.match(sizeFinding('src/a.mjs', linesOf(401), none), /401 lines, over the 400-line budget/u);
  for (const path of ['src/a.js', 'src/a.cjs', 'runtime/a.py', 'tests/a.test.mjs', 'public/app.js']) {
    assert.ok(sizeFinding(path, linesOf(401), none), path);
  }
  for (const path of ['docs/a.md', 'demo/a.json', 'public/a.css', 'node_modules/x/a.js', 'src/node_modules/a.mjs']) {
    assert.equal(sizeFinding(path, linesOf(5000), none), null, path);
  }
  assert.deepEqual(rules(checkFile('src/big.mjs', utf8(linesOf(401)))), ['file-size']);
  assert.equal(checkFile('src/big.mjs', utf8(linesOf(401)))[0].line, 1);
});

test('card H18: a listed file may shrink but not grow past its recorded length', () => {
  const allowed = new Map([['src/store.mjs', 954]]);
  assert.equal(sizeFinding('src/store.mjs', linesOf(954), allowed), null);
  assert.equal(sizeFinding('src/store.mjs', linesOf(500), allowed), null, 'shrinking is fine');
  assert.match(sizeFinding('src/store.mjs', linesOf(955), allowed), /955 lines, longer than the 954 it had/u);
});

test('card H18: src/lib/ imports only from src/lib/', () => {
  const ok = "import { a } from './text.mjs';\nimport { b } from './sub/b.mjs';\nexport { c } from './c.mjs';\nimport('./d.mjs');\nimport 'node:fs';\n";
  assert.deepEqual(libBoundaryFindings('src/lib/x.mjs', ok), []);
  const bad = [
    "import { store } from '../store.mjs';",
    "export { x } from '../cli/x.mjs';",
    "const m = await import('../server.mjs');",
    "import '../side-effect.mjs';",
    "import {\n  a,\n  b,\n} from '../../runtime.mjs';",
  ];
  for (const line of bad) assert.equal(libBoundaryFindings('src/lib/x.mjs', line).length, 1, line);
  assert.deepEqual(libBoundaryFindings('src/store.mjs', bad[0]), [], 'only files in src/lib/');
  assert.deepEqual(libBoundaryFindings('src/lib/sub/y.mjs', "import { a } from '../a.mjs';"), [], 'a parent inside src/lib/ is fine');
  assert.deepEqual(rules(checkFile('src/lib/x.mjs', utf8(bad[0]))), ['lib-boundary']);
});

test('card H18: the test runner finds files in subfolders and splits slow ones out', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { testFiles } = await import('../scripts/run-tests.mjs');
  const root = await mkdtemp(join(tmpdir(), 'ledger-run-tests-'));
  try {
    for (const path of ['tests/a.test.mjs', 'tests/store/b.test.mjs', 'tests/store/deep/c.slow.test.mjs', 'tests/e2e/d.spec.mjs', 'tests/fixtures/e.test.mjs', 'tests/helpers/f.mjs']) {
      await mkdir(join(root, dirname(path)), { recursive: true });
      await writeFile(join(root, path), '');
    }
    assert.deepEqual(testFiles(root, 'unit'), ['tests/a.test.mjs', 'tests/store/b.test.mjs']);
    assert.deepEqual(testFiles(root, 'slow'), ['tests/store/deep/c.slow.test.mjs']);
    assert.deepEqual(testFiles(root, 'all'), ['tests/a.test.mjs', 'tests/store/b.test.mjs', 'tests/store/deep/c.slow.test.mjs']);
    assert.throws(() => testFiles(root, 'fast'), /unknown mode/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('card H18: CI and package scripts run tests in subfolders too', () => {
  const workflow = readFileSync(join(repo, '.github', 'workflows', 'e2e.yml'), 'utf8');
  assert.match(workflow, /node --test --test-timeout=300000 "tests\/\*\*\/\*\.test\.mjs"/u, 'quoted, so node expands the glob');
  assert.doesNotMatch(workflow, /node --test[^\n]* tests\/\*\.test\.mjs/u, 'not the flat shell glob');
  const { scripts } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  assert.equal(scripts['test:unit'], 'node scripts/run-tests.mjs unit');
  assert.equal(scripts['test:slow'], 'node scripts/run-tests.mjs slow');
  assert.equal(scripts['test:node'], 'node scripts/run-tests.mjs all');
});

test('card H18: the committed tree has no file over its budget, and the baseline only shrinks', () => {
  const baseline = JSON.parse(readFileSync(join(repo, 'scripts', 'file-size-baseline.json'), 'utf8')).files;
  // The 69 files longer than 400 lines on 2026-11-30 (main and the open branches C17, T1b,
  // P1g, W2 and W3), with the longest length seen. An entry may go down or away, never up
  // or in (H18).
  const pinned = JSON.parse(readFileSync(join(repo, 'tests', 'fixtures', 'file-size-pinned.json'), 'utf8'));
  assert.deepEqual(baselineProblems(baseline, pinned), []);
  // A moved file (cards H19 and H20) keeps its entry under its new path, matched by file
  // name, and still may not grow; a new name or a raised count is refused.
  assert.deepEqual(baselineProblems({ 'tests/parcel/parcel.test.mjs': 1400 }, pinned), []);
  assert.equal(baselineProblems({ 'tests/parcel/parcel.test.mjs': 1401 }, pinned).length, 1);
  assert.equal(baselineProblems({ 'tests/brand-new.test.mjs': 500 }, pinned).length, 1);
  assert.equal(baselineProblems({ 'src/store.mjs': 955 }, pinned).length, 1);
  assert.equal(baselineProblems({ 'src/store.mjs': 300 }, pinned).length, 1, 'an entry under the budget is removed instead');
});

function baselineProblems(baseline, pinned) {
  const byName = new Map();
  for (const [path, count] of Object.entries(pinned)) {
    const name = path.split('/').at(-1);
    byName.set(name, Math.max(byName.get(name) ?? 0, count));
  }
  const problems = [];
  for (const [path, count] of Object.entries(baseline)) {
    const limit = pinned[path] ?? byName.get(path.split('/').at(-1));
    if (limit === undefined) problems.push(`${path} was not over the budget when H18 landed, under this path or file name`);
    else if (!Number.isInteger(count) || count <= sizeBudget || count > limit) problems.push(`${path}: ${count} (limit ${limit})`);
  }
  return problems;
}
