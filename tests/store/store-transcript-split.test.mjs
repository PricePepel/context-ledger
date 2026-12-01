// Card H20a: the transcript parser moved from src/store.mjs to src/store/transcript.mjs.
// Every name store.mjs exported before the move is still exported with the same value,
// and the new module does not import the store back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as store from '../../src/store.mjs';
import * as transcript from '../../src/store/transcript.mjs';

// The export names of src/store.mjs on main at dfd20e4, before the move.
const storeExportsBefore = [
  'ConflictError', 'InputError', 'isProjectSlug', 'isProvider', 'maxLineBytes', 'maxMessageBytes', 'openStore', 'projectSlugRule',
];

test('H20a: store.mjs keeps every export it had before the move', () => {
  assert.deepEqual(Object.keys(store).sort(), storeExportsBefore);
  assert.equal(store.maxMessageBytes, 64 * 1024 * 1024);
  assert.equal(store.maxLineBytes, 64 * 1024 * 1024);
  assert.equal(store.maxMessageBytes, transcript.maxMessageBytes);
  assert.equal(store.maxLineBytes, transcript.maxLineBytes);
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
