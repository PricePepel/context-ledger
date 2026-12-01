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

test('card H18: src/lib/ imports only from src/lib/, with static declarations only', () => {
  const lib = 'src/lib/x.mjs';
  const count = code => libBoundaryFindings(lib, code).length;
  const ok = "import { a } from './text.mjs';\nimport { b } from './sub/b.mjs';\nexport { c } from './c.mjs';\nimport 'node:fs';\nimport { readFileSync } from 'node:fs';\n";
  assert.deepEqual(libBoundaryFindings(lib, ok), []);
  for (const code of [
    "import { store } from '../store.mjs';",
    "export { x } from '../cli/x.mjs';",
    "import '../side-effect.mjs';",
    "import {\n  a,\n  b,\n} from '../../runtime.mjs';",
    "  import { a } from '..';",
    "import { 'a-b' as a } from '../store.mjs';",
    "import x from \"../store.mjs?raw\";",
  ]) {
    assert.equal(count(code), 1, code);
  }
  assert.deepEqual(libBoundaryFindings('src/store.mjs', "import { s } from '../x.mjs';"), [], 'only files in src/lib/');
  assert.deepEqual(libBoundaryFindings('src/lib/sub/y.mjs', "import { a } from '../a.mjs';"), [], 'a parent inside src/lib/ is fine');
  assert.deepEqual(libBoundaryFindings(lib, "import { a } from './a.mjs?x=../../y';"), [], 'a query is not part of the path');
  assert.deepEqual(rules(checkFile(lib, utf8("import { store } from '../store.mjs';"))), ['lib-boundary']);
  // H18 round 3: a dynamic import() or require() in src/lib/ is a finding of its own,
  // wherever it points, so no form of import can slip past the static check.
  for (const code of ["const m = await import('./d.mjs');", "const s = require('../store');", 'const m = await import(`../store.mjs`);', 'const f = (await import(name)).default;']) {
    assert.equal(count(code), 1, code);
  }
  // Text that only mentions an import is not one: comments, strings and regex literals,
  // and a method named import.
  for (const code of [
    "/** @param {import('../store').Store} s */",
    "// was: import { a } from '../store'",
    "/* import '../x.mjs' */ const u = 'https://example.com/a';",
    "const doc = 'import \"../store.mjs\"';",
    "const r = /[/*]/;\nconst q = 'from ../x';",
    "loader.import('../x.mjs');",
  ]) {
    assert.deepEqual(libBoundaryFindings(lib, code), [], code);
  }
  // A regex literal or string with comment markers does not hide the declaration after it.
  for (const code of ["const r = /[/*]/;\nimport '../store.mjs';", "const g = 'src/*.mjs';\nimport { s } from '../store.mjs';"]) {
    assert.equal(count(code), 1, code);
  }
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

test('card H18 round 3: node expands the quoted CI glob to flat and nested test files', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'ledger-glob-'));
  try {
    for (const path of ['tests/flat.test.mjs', 'tests/area/nested.test.mjs', 'tests/area/deep/deeper.test.mjs']) {
      await mkdir(join(root, dirname(path)), { recursive: true });
      await writeFile(join(root, path), "import { test } from 'node:test';\ntest('one', () => {});\n");
    }
    // Without NODE_TEST_CONTEXT the child reports on stdout instead of to this test runner.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'tests/**/*.test.mjs'], { cwd: root, encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^# tests 3$/mu, 'all three files ran');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('card H18: CI and package scripts run tests in subfolders too', () => {
  const workflow = readFileSync(join(repo, '.github', 'workflows', 'e2e.yml'), 'utf8');
  assert.match(workflow, /^[ \t]*- run: node --test --test-timeout=300000 "tests\/\*\*\/\*\.test\.mjs"[ \t]*\r?$/mu, 'the run step itself, quoted, so node expands the glob');
  assert.doesNotMatch(workflow, /node --test[^\n]* tests\/\*\.test\.mjs/u, 'not the flat shell glob');
  const { scripts } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  assert.equal(scripts['test:unit'], 'node scripts/run-tests.mjs unit');
  assert.equal(scripts['test:slow'], 'node scripts/run-tests.mjs slow');
  assert.equal(scripts['test:node'], 'node scripts/run-tests.mjs all');
});

test('card H18: the size baseline only shrinks, and a moved entry cannot claim a second file', () => {
  const baseline = JSON.parse(readFileSync(join(repo, 'scripts', 'file-size-baseline.json'), 'utf8')).files;
  // The 70 files longer than 400 lines on 2026-11-30 (main and the open branches C17, T1b,
  // P1g, W2, W3 and X1), with the longest length seen. An entry may go down or away, never
  // up or in (H18). The tree itself is checked by tests/check.test.mjs.
  const pinned = JSON.parse(readFileSync(join(repo, 'tests', 'fixtures', 'file-size-pinned.json'), 'utf8'));
  assert.deepEqual(baselineProblems(baseline, pinned), []);
  // A moved file (cards H19 and H20) keeps its entry under its new path, matched by file
  // name, and still may not grow; a new name or a raised count is refused.
  assert.deepEqual(baselineProblems({ 'tests/parcel/parcel.test.mjs': 1400 }, pinned), []);
  assert.equal(baselineProblems({ 'tests/parcel/parcel.test.mjs': 1401 }, pinned).length, 1);
  assert.equal(baselineProblems({ 'tests/brand-new.test.mjs': 500 }, pinned).length, 1);
  assert.equal(baselineProblems({ 'src/store.mjs': 955 }, pinned).length, 1);
  assert.equal(baselineProblems({ 'src/store.mjs': 300 }, pinned).length, 1, 'an entry under the budget is removed instead');
  // H18 round 1: one pinned entry covers one file, so a split cannot keep the old entry
  // and add a copy, and a moved run.py takes the smallest matching limit, not the largest.
  assert.equal(baselineProblems({ 'src/store.mjs': 954, 'src/store/store.mjs': 954 }, pinned).length, 1);
  assert.deepEqual(baselineProblems({ 'runtime/tests/pairs/run.py': 452 }, pinned), []);
  assert.equal(baselineProblems({ 'runtime/latent_compare/run.py': 575, 'runtime/tests/pairs/run.py': 453 }, pinned).length, 1, 'with the other run.py still in place, a moved one may not grow');
  assert.deepEqual(baselineProblems({ 'runtime/latent_compare/run.py': 575, 'runtime/x/run.py': 452 }, pinned), [], 'the other run.py is still free');
  assert.deepEqual(baselineProblems({ 'a/run.py': 575, 'b/run.py': 452 }, pinned), [], 'both run.py files moved, in either order');
  assert.deepEqual(baselineProblems({ 'b/run.py': 452, 'a/run.py': 575 }, pinned), []);
});

function baselineProblems(baseline, pinned) {
  const problems = [];
  const claimed = new Set();
  const entries = Object.entries(baseline);
  // Entries at their own path claim their pinned entry first; a moved entry then takes the
  // smallest unclaimed pinned entry with the same file name.
  for (const [path] of entries) if (path in pinned) claimed.add(path);
  for (const [path, count] of entries) {
    let limit = pinned[path];
    if (limit === undefined) {
      const name = path.split('/').at(-1);
      const free = Object.keys(pinned).filter(key => !claimed.has(key) && key.split('/').at(-1) === name).sort((a, b) => pinned[a] - pinned[b]);
      // The smallest free limit that still fits this entry, so the order of entries does
      // not matter (H18 round 2); with none that fits, the smallest, which then fails.
      const pick = free.find(key => pinned[key] >= count) ?? free[0];
      if (pick) {
        claimed.add(pick);
        limit = pinned[pick];
      }
    }
    if (limit === undefined) problems.push(`${path} was not over the budget when H18 landed, or its pinned entry is already used`);
    else if (!Number.isInteger(count) || count <= sizeBudget || count > limit) problems.push(`${path}: ${count} (limit ${limit})`);
  }
  return problems;
}
