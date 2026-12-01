// Card H18: runs the node:test files under tests/, in subfolders too, so tests can move into
// folders (card H19) without changing any command. A file named *.slow.test.mjs is slow.
//   node scripts/run-tests.mjs unit|slow|all [node --test options...]
// unit leaves the slow files out, slow runs only them, all runs every file. All three skip
// tests/fixtures/, which holds no test files; CI's glob "tests/**/*.test.mjs" does not skip
// it, so a test file put there would run in CI only. No unit or all files is an error; no
// slow files is not, until H19 marks some.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalLabel } from '../src/text.mjs';

const slow = /\.slow\.test\.mjs$/u;

export function testFiles(root, mode) {
  if (!['unit', 'slow', 'all'].includes(mode)) throw new Error(`unknown mode ${terminalLabel(String(mode))}; use unit, slow or all`);
  const tests = join(root, 'tests');
  return readdirSync(tests, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => relative(root, join(entry.parentPath ?? entry.path, entry.name)).split('\\').join('/'))
    .filter(path => !path.startsWith('tests/fixtures/') && !path.split('/').includes('node_modules'))
    .filter(path => mode === 'all' || (mode === 'slow') === slow.test(path))
    .sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const [mode = 'unit', ...options] = process.argv.slice(2);
  const files = testFiles(root, mode);
  if (files.length === 0) {
    console.log(`run-tests: no ${mode} test files`);
    if (mode !== 'slow') process.exitCode = 1;
  } else {
    const result = spawnSync(process.execPath, ['--test', ...options, ...files], { cwd: root, stdio: 'inherit' });
    process.exitCode = result.status ?? 1;
  }
}
