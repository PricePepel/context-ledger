// Card H27: a store waits for another process's lock instead of failing with "database is
// locked" after the old 5 s. Each test holds a lock for 8 s from outside the store. SQLite
// counts its busy wait in the sleeps it asked for, and Windows sleeps overshoot, so the old
// 5 s lasted about 5.5 to 6 s there: 8 s held and 7 s waited fail on it with a margin.
// Synthetic transcripts and names only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { busyTimeoutMs, openStore } from '../../src/store.mjs';

const uuid = n => `0000000${n}-aaaa-4bbb-8ccc-00000000000${n}`;
const transcript = [['user', 'Mira: the gateway ships on port 7100.'], ['assistant', 'Noted: port 7100.']]
  .map(([role, text], index) => JSON.stringify({ type: role, uuid: uuid(index + 1), message: { role, content: text } })).join('\n');

async function fileStore(t, prefix) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const path = join(directory, 'ledger.sqlite');
  const open = [];
  t.after(async () => { for (const item of open) item.close(); await rm(directory, { recursive: true, force: true }); });
  const keep = item => { open.push(item); return item; };
  return { path, keep };
}

function setup(store) {
  const session = store.importTranscript({ provider: 'claude', source: 'mira.jsonl', transcript });
  const graph = store.publishGraph({ version: 3, sessionId: session.id, party: 'mira', edges: [],
    nodes: [{ id: 'port', kind: 'decision', label: 'Port 7100', evidence: [{ message: `u:${uuid(1)}` }, { message: `u:${uuid(2)}` }] }] });
  const hash = id => graph.nodeHashes.find(entry => entry.id === id).sha256;
  return { session, graph, hash };
}

test('H27: a read-only store waits out another process holding an exclusive lock past the old 5 s', async t => {
  const { path, keep } = await fileStore(t, 'ledger-h27-read-');
  const store = openStore(path);
  setup(store);
  store.close();
  assert.equal(busyTimeoutMs, 30000);
  // The holder is another process: this one blocks while it waits, so it cannot release a lock.
  const script = `
    import { DatabaseSync } from 'node:sqlite';
    const raw = new DatabaseSync(process.env.DB);
    raw.exec('BEGIN EXCLUSIVE');
    process.stdout.write('ready\\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000);
    raw.exec('ROLLBACK');
    raw.close();
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script],
    { env: { ...process.env, DB: path }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  await Promise.race([once(child.stdout, 'data'), exited]);
  const started = performance.now();
  const reader = keep(openStore(path, { readOnly: true }));
  const waited = performance.now() - started;
  assert.equal(reader.list('').length, 1);
  assert.ok(waited >= 7000, `the read-only open waited ${Math.round(waited)} ms, so it did not outlast the held lock`);
  assert.equal((await exited)[0], 0);
});

test('H27: a review append waits out another process holding the write lock past the old 5 s', async t => {
  const { path, keep } = await fileStore(t, 'ledger-h27-wait-');
  const store = openStore(path);
  const { graph, hash } = setup(store);
  store.close();
  const holder = keep(new DatabaseSync(path));
  holder.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE');
  const script = `
    import { openStore } from './src/store.mjs';
    const store = openStore(process.env.DB);
    process.stdout.write('ready\\n');
    const started = performance.now();
    store.reviewNode(process.env.GRAPH, { nodeId: 'port', nodeSha256: process.env.HASH, decision: 'approve', reviewer: 'Mira' });
    process.stdout.write(String(Math.round(performance.now() - started)) + '\\n');
    store.close();
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script],
    { env: { ...process.env, DB: path, GRAPH: graph.id, HASH: hash('port') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = once(child, 'exit');
  await Promise.race([once(child.stdout, 'data'), exited]);
  // Hold the lock well past the old 5 s busy_timeout (which SQLite counts in requested
  // sleeps, so on Windows it lasts nearer 6 s), then let the child in.
  await new Promise(resolve => setTimeout(resolve, 8000));
  holder.exec('ROLLBACK');
  const [code] = await exited;
  assert.equal(code, 0, stderr);
  const waited = Number(stdout.split('\n')[1]);
  assert.ok(waited >= 7000, `the append waited ${waited} ms, so it did not outlast the held lock`);
  const verified = keep(openStore(path)).verifyReviews();
  assert.equal(verified.events, 1);
  assert.equal(verified.brokenAt, undefined);
});
