// Card H20a: the transcript parser moved from src/store.mjs to src/store/transcript.mjs,
// and the new module does not import the store back. Card H21: the one-line re-export of
// the transcript limits that H20a left in store.mjs is gone; they are imported from
// store/transcript.mjs.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as store from '../../src/store.mjs';
import * as transcript from '../../src/store/transcript.mjs';

// The export names of src/store.mjs on main at dfd20e4, before H20a, less the two
// transcript limits that H21 stopped re-exporting, plus the two lock waits that H27 added.
const storeExports = ['ConflictError', 'InputError', 'busyTimeoutMs', 'isProjectSlug', 'isProvider', 'openStore', 'projectSlugRule', 'serverBusyTimeoutMs'];

test('H21: store.mjs exports what it did before H20a, without the transcript limits', () => {
  assert.deepEqual(Object.keys(store).sort(), storeExports);
  assert.equal(transcript.maxMessageBytes, 64 * 1024 * 1024);
  assert.equal(transcript.maxLineBytes, 64 * 1024 * 1024);
});

// The repository root is the nearest folder above this file that holds package.json, so the
// scan works wherever H19 moves this file (H21 round 1).
function repoRoot() {
  let folder = new URL('./', import.meta.url);
  while (!existsSync(new URL('package.json', folder))) {
    const parent = new URL('../', folder);
    if (parent.href === folder.href) throw new Error('no package.json above this test');
    folder = parent;
  }
  return folder;
}

// A static named import of the limits from store.mjs, or a destructuring of them from a
// dynamic import of store.mjs (which would give undefined rather than fail at load).
const storePath = String.raw`['"][./]*(?:src\/)?store\.mjs['"]`;
const importsFromStore = [
  new RegExp(String.raw`\bimport\s*\{[^}]*\b(?:maxLineBytes|maxMessageBytes)\b[^}]*\}\s*from\s*${storePath}`, 'u'),
  new RegExp(String.raw`\{[^}]*\b(?:maxLineBytes|maxMessageBytes)\b[^}]*\}\s*=\s*await\s+import\(\s*${storePath}\s*\)`, 'u'),
];

test('H21: the scan finds static and dynamic imports of the limits from store.mjs', () => {
  for (const code of [
    "import { maxMessageBytes, openStore } from '../src/store.mjs';",
    "import {\n  maxLineBytes as limit,\n} from '../../src/store.mjs';",
    "import { maxMessageBytes } from './store.mjs';",
    "const { maxMessageBytes } = await import('./store.mjs');",
  ]) {
    assert.ok(importsFromStore.some(pattern => pattern.test(code)), code);
  }
  for (const code of ["import { maxMessageBytes } from '../src/store/transcript.mjs';", "import { openStore } from '../src/store.mjs';", "const { openStore } = await import('./store.mjs');"]) {
    assert.ok(!importsFromStore.some(pattern => pattern.test(code)), code);
  }
});

test('H21: nothing under src/, tests/ or scripts/ imports the transcript limits from store.mjs', () => {
  const root = repoRoot();
  // This file holds example imports for the test above, so it is left out of the scan.
  const self = realpathSync(fileURLToPath(import.meta.url));
  const found = [];
  for (const folder of ['src', 'tests', 'scripts']) {
    for (const entry of readdirSync(new URL(`${folder}/`, root), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
      const path = realpathSync(join(entry.parentPath ?? entry.path, entry.name));
      if (path === self) continue;
      if (importsFromStore.some(pattern => pattern.test(readFileSync(path, 'utf8')))) found.push(path);
    }
  }
  assert.deepEqual(found, []);
});

test('H20a: the transcript module exports the parser and its limits only', () => {
  assert.deepEqual(Object.keys(transcript).sort(), ['maxLineBytes', 'maxMessageBytes', 'parseTranscript', 'parseTranscriptFile', 'titleFor']);
});

test('H20a: the transcript module does not import store.mjs and stays under the 400-line budget', () => {
  const text = readFileSync(new URL('../../src/store/transcript.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /from\s+['"]\.\.\/store\.mjs['"]/u);
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  assert.ok(lines.length <= 400, `${lines.length} lines`);
});

test('H20a: parseTranscript keys, skips and titles as before', () => {
  const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const text = [
    JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: '  Plan   the\nrelease  ' } }),
    '{"cut off',
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }),
  ].join('\n');
  const { messages, skipped } = transcript.parseTranscript(text, 'claude', 'a'.repeat(64));
  assert.deepEqual(skipped, { count: 1, lines: [2] });
  assert.equal(messages[0].key, `u:${uuid}`);
  assert.match(messages[1].key, /^h:[0-9a-f]{32}$/u);
  assert.equal(messages[1].line, 3);
  assert.equal(transcript.titleFor(messages), 'Plan the release');
});
