// Card H20b: the helpers the CLI commands share moved from src/cli.mjs to
// src/cli/common.mjs. The store stays a lazy import, so loading the helpers does not load
// node:sqlite, and the module never imports cli.mjs, which runs the CLI when loaded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as common from '../../src/cli/common.mjs';

const commonUrl = new URL('../../src/cli/common.mjs', import.meta.url);

test('H20b: common.mjs exports the three shared helpers', () => {
  assert.deepEqual(Object.keys(common).sort(), ['openCurrentStore', 'plural', 'readSmallFile']);
  assert.equal(common.plural(1, 'line'), '1 line');
  assert.equal(common.plural(2, 'line'), '2 lines');
});

test('H20b: loading common.mjs does not load node:sqlite or cli.mjs', () => {
  const script = `await import(${JSON.stringify(commonUrl.href)});
    process.stdout.write(JSON.stringify(process.moduleLoadList.filter(name => /sqlite/u.test(name))));`;
  const loaded = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.deepEqual(loaded, []);
  assert.doesNotMatch(readFileSync(commonUrl, 'utf8'), /['"]\.\.\/cli\.mjs['"]/u);
});

test('H20b: readSmallFile reads a small file and refuses a missing one with the same sentences', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'h20b-'));
  try {
    const path = join(dir, 'packet.json');
    writeFileSync(path, '{"a":1}');
    assert.equal(String(await common.readSmallFile(path, 'Graph packet')), '{"a":1}');
    await assert.rejects(common.readSmallFile(join(dir, 'missing.json'), 'Parcel'), { message: 'Cannot read parcel file.' });
    await assert.rejects(common.readSmallFile(dir, 'Parcel'), { message: 'Parcel must be a regular file.' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('H20b: openCurrentStore never creates a database that is not there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'h20b-'));
  try {
    await assert.rejects(common.openCurrentStore(join(dir, 'ledger.sqlite'), 'share'),
      { message: 'No ledger database. Import a session first, or set CONTEXT_LEDGER_DB.' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
