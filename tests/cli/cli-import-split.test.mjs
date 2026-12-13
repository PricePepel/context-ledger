// Card H20e: the import commands moved from src/cli.mjs to src/cli/commands/import.mjs, and
// the names main() shares with them to src/cli/usage.mjs and src/cli/ledger.mjs. The store
// and the T3 reader stay lazy imports, so loading the command module does not load
// node:sqlite, and no new module imports cli.mjs, which runs the CLI when it is loaded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { lineCount, sizeBudget } from '../../scripts/check-structure.mjs';
import * as importCommands from '../../src/cli/commands/import.mjs';
import * as ledger from '../../src/cli/ledger.mjs';
import * as usage from '../../src/cli/usage.mjs';

const source = path => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
// Every relative module a file imports: static, side-effect or dynamic.
const localImports = text => [...text.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*['"](\.{1,2}\/[^'"]+)['"]/gu)].map(match => match[1]).sort();

test('H20e: the new modules export exactly the moved names', () => {
  assert.deepEqual(Object.keys(importCommands).sort(), ['importFile', 'importT3']);
  assert.deepEqual(Object.keys(ledger).sort(), ['exposedToken', 'ledgerPort', 'noToken', 'refusedToken', 'serverProblem', 'tokenForOtherPort']);
  assert.deepEqual(Object.keys(usage), ['usage']);
  assert.match(usage.usage, /^Usage: npm run ledger -- search /u);
  assert.match(usage.usage, /import-t3 <copy-of-statev2\.sqlite>/u);
});

test('H20e: each new module imports only the local modules listed for it', () => {
  const expected = {
    'cli/usage.mjs': [],
    'cli/ledger.mjs': [],
    'cli/commands/import.mjs': ['../../store.mjs', '../../t3code.mjs', '../../text.mjs', '../../token.mjs', '../ledger.mjs', '../usage.mjs'],
  };
  for (const [file, imports] of Object.entries(expected)) assert.deepEqual(localImports(source(file)), imports, file);
  assert.deepEqual(localImports("import './a.mjs';\nconst b = await import('../b.mjs');"), ['../b.mjs', './a.mjs']);
});

// Every module reached from `start` through relative imports, static and dynamic (H20e
// review round 1: the direct list alone would miss a cycle through an existing module).
function reachable(start) {
  const seen = new Set();
  const queue = [...localImports(readFileSync(start, 'utf8')).map(spec => new URL(spec, start).href)];
  while (queue.length) {
    const href = queue.shift();
    if (seen.has(href)) continue;
    seen.add(href);
    const url = new URL(href);
    if (!url.pathname.endsWith('.mjs')) continue;
    queue.push(...localImports(readFileSync(url, 'utf8')).map(spec => new URL(spec, url).href));
  }
  return seen;
}

test('H20e: no module the new modules reach imports cli.mjs or leads back to them', () => {
  const cli = new URL('../../src/cli.mjs', import.meta.url).href;
  for (const file of ['cli/usage.mjs', 'cli/ledger.mjs', 'cli/commands/import.mjs']) {
    const start = new URL(`../../src/${file}`, import.meta.url);
    const reached = reachable(start);
    assert.ok(!reached.has(cli), `${file} reaches cli.mjs`);
    assert.ok(!reached.has(start.href), `${file} is in a cycle`);
  }
  assert.ok(reachable(new URL('../../src/cli/commands/import.mjs', import.meta.url)).has(new URL('../../src/store.mjs', import.meta.url).href));
});

test('H20e: the store and the T3 reader stay lazy imports', () => {
  const text = source('cli/commands/import.mjs');
  const staticImports = [...text.matchAll(/^import .* from '([^']+)';$/gmu)].map(match => match[1]);
  assert.deepEqual(staticImports, ['node:crypto', 'node:util', '../../text.mjs', '../../token.mjs', '../ledger.mjs', '../usage.mjs']);
  assert.match(text, /await import\('\.\.\/\.\.\/store\.mjs'\)/u);
  assert.match(text, /await import\('\.\.\/\.\.\/t3code\.mjs'\)/u);
});

test('H20e: loading import.mjs does not load node:sqlite', () => {
  const url = new URL('../../src/cli/commands/import.mjs', import.meta.url);
  const script = `await import(${JSON.stringify(url.href)});
    process.stdout.write(JSON.stringify(process.moduleLoadList.filter(name => /sqlite/u.test(name))));`;
  const loaded = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.deepEqual(loaded, []);
});

test('H20e: the new modules are within the size budget and cli.mjs within its baseline', () => {
  for (const file of ['cli/usage.mjs', 'cli/ledger.mjs', 'cli/commands/import.mjs']) {
    assert.ok(lineCount(source(file)) <= sizeBudget, file);
  }
  const baseline = JSON.parse(readFileSync(new URL('../../scripts/file-size-baseline.json', import.meta.url), 'utf8')).files;
  // Card H20f took cli.mjs under the budget, so its entry may be gone; the budget then applies.
  assert.ok(lineCount(source('cli.mjs')) <= (baseline['src/cli.mjs'] ?? sizeBudget));
  assert.ok((baseline['src/cli.mjs'] ?? 0) < 860, 'the cli.mjs entry is lowered after the move');
});
