// Card H27: a store opened by a CLI command, a script or a test waits for another
// process's lock instead of failing with "database is locked" after the old 5 s; the
// server keeps 5 s. The lock tests hold a lock for 8 s: SQLite counts its busy wait in
// the sleeps it asked for, and Windows sleeps overshoot, so the old 5 s lasted about 5.5
// to 6 s there, and 8 s fails on it with a margin. Synthetic transcripts and names only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { busyTimeoutMs, serverBusyTimeoutMs } from '../../src/lock-wait.mjs';
import * as store from '../../src/store.mjs';

const { openStore } = store;
const holdMs = 8000;
const uuid = n => `0000000${n}-aaaa-4bbb-8ccc-00000000000${n}`;
const transcript = [['user', 'Mira: the gateway ships on port 7100.'], ['assistant', 'Noted: port 7100.']]
  .map(([role, text], index) => JSON.stringify({ type: role, uuid: uuid(index + 1), message: { role, content: text } })).join('\n');

// One temporary ledger. Teardown ends every child and waits for it before the folder is
// removed, since Windows will not remove a file a process still has open.
async function fileStore(t, prefix) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const path = join(directory, 'ledger.sqlite');
  const open = [];
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, 'close');
        child.kill();
        await closed;
      }
    }
    for (const item of open) item.close();
    await rm(directory, { recursive: true, force: true });
  });
  const keep = item => { open.push(item); return item; };
  return { path, keep, children };
}

function setup(path) {
  const ledger = openStore(path);
  const session = ledger.importTranscript({ provider: 'claude', source: 'mira.jsonl', transcript });
  const graph = ledger.publishGraph({ version: 3, sessionId: session.id, party: 'mira', edges: [],
    nodes: [{ id: 'port', kind: 'decision', label: 'Port 7100', evidence: [{ message: `u:${uuid(1)}` }, { message: `u:${uuid(2)}` }] }] });
  ledger.close();
  return { graph, hash: graph.nodeHashes.find(entry => entry.id === 'port').sha256 };
}

// Runs `body` in a child that starts its own clock, prints "ready", runs the body (which
// blocks on the lock) and prints how long that took by its own clock. The parent holds the
// lock and lets go holdMs after it reads "ready", so a child that really waited for it
// reports at least holdMs: it started its clock before the parent started counting.
async function waitInChild(children, holder, body, env) {
  const child = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', `
    import { openStore } from './src/store.mjs';
    const started = performance.now();
    process.stdout.write('ready\\n');
    ${body}
    process.stdout.write(String(performance.now() - started) + '\\n');
  `], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  // A child that never gets ready, or never ends, fails the test instead of holding it.
  const signal = AbortSignal.timeout(holdMs + busyTimeoutMs + 30_000);
  const closed = once(child, 'close', { signal });
  await Promise.race([once(child.stdout, 'data', { signal }), closed]);
  await new Promise(resolve => setTimeout(resolve, holdMs));
  holder.exec('ROLLBACK');
  const [code] = await closed;
  assert.equal(code, 0, stderr);
  const waited = Number(stdout.split('\n')[1]);
  assert.ok(waited >= holdMs, `the child finished ${Math.round(waited)} ms after it was ready, before the lock was released`);
}

test('H27: openStore sets busy_timeout on its own connection: 30 s by default, the given wait otherwise', async t => {
  const { path } = await fileStore(t, 'ledger-h27-pragma-');
  setup(path);
  assert.equal(busyTimeoutMs, 30000);
  assert.equal(serverBusyTimeoutMs, 5000);
  assert.equal(store.busyTimeoutMs, busyTimeoutMs);
  assert.equal(store.serverBusyTimeoutMs, serverBusyTimeoutMs);
  const exec = DatabaseSync.prototype.exec;
  for (const [options, expected] of [[{}, busyTimeoutMs], [{ readOnly: true }, busyTimeoutMs], [{ waitMs: serverBusyTimeoutMs }, 5000], [{ readOnly: true, waitMs: 0 }, 0], [{ waitMs: 2 ** 31 - 1 }, 2 ** 31 - 1]]) {
    let connection;
    DatabaseSync.prototype.exec = function (sql) {
      connection ??= this;
      return exec.call(this, sql);
    };
    let opened;
    try {
      opened = openStore(path, options);
    } finally {
      DatabaseSync.prototype.exec = exec;
    }
    try {
      assert.equal(connection.prepare('PRAGMA busy_timeout').get().timeout, expected, JSON.stringify(options));
    } finally {
      opened.close();
    }
  }
  for (const waitMs of [-1, 1.5, '5000', Number.NaN, null, 2 ** 31]) {
    assert.throws(() => openStore(path, { waitMs }), /waitMs must be a whole number of milliseconds, at most 2\^31 - 1/u, String(waitMs));
  }
});

test('H27: the server opens its store with serverBusyTimeoutMs', () => {
  const source = readFileSync(new URL('../../src/server.mjs', import.meta.url), 'utf8');
  assert.deepEqual(source.match(/\bopenStore\([^)]*\)/gu), ['openStore(database, { waitMs: serverBusyTimeoutMs })']);
});

test('H27: a read-only store waits out another process holding an exclusive lock past the old 5 s', async t => {
  const { path, keep, children } = await fileStore(t, 'ledger-h27-read-');
  setup(path);
  const holder = keep(new DatabaseSync(path));
  holder.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
  await waitInChild(children, holder, `
    const reader = openStore(process.env.DB, { readOnly: true });
    if (reader.list('').length !== 1) throw new Error('the session is missing');
    reader.close();
  `, { DB: path });
});

test('H27: a review append waits out another process holding the write lock past the old 5 s', async t => {
  const { path, keep, children } = await fileStore(t, 'ledger-h27-wait-');
  const { graph, hash } = setup(path);
  const holder = keep(new DatabaseSync(path));
  holder.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE');
  await waitInChild(children, holder, `
    const ledger = openStore(process.env.DB);
    ledger.reviewNode(process.env.GRAPH, { nodeId: 'port', nodeSha256: process.env.HASH, decision: 'approve', reviewer: 'Mira' });
    ledger.close();
  `, { DB: path, GRAPH: graph.id, HASH: hash });
  const verified = keep(openStore(path)).verifyReviews();
  assert.equal(verified.events, 1);
  assert.equal(verified.brokenAt, undefined);
});
