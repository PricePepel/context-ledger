// Card H27: a store waits for another process's lock instead of failing with "database is
// locked" after the old 5 s, and the ledger's HTTP clients wait longer than that. The lock
// tests hold a lock for 8 s from outside the store: SQLite counts its busy wait in the
// sleeps it asked for, and Windows sleeps overshoot, so the old 5 s lasted about 5.5 to 6 s
// there, and 8 s fails on it with a margin. Synthetic transcripts and names only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { busyTimeoutMs, clientDeadlineMs } from '../../src/lock-wait.mjs';
import * as store from '../../src/store.mjs';

const { openStore } = store;
const holdMs = 8000;
// A child that never gets ready, or never ends, fails the test instead of holding it.
const bounded = () => ({ signal: AbortSignal.timeout(holdMs + clientDeadlineMs) });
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

function setup(path) {
  const ledger = openStore(path);
  const session = ledger.importTranscript({ provider: 'claude', source: 'mira.jsonl', transcript });
  const graph = ledger.publishGraph({ version: 3, sessionId: session.id, party: 'mira', edges: [],
    nodes: [{ id: 'port', kind: 'decision', label: 'Port 7100', evidence: [{ message: `u:${uuid(1)}` }, { message: `u:${uuid(2)}` }] }] });
  ledger.close();
  return { graph, hash: graph.nodeHashes.find(entry => entry.id === 'port').sha256 };
}

// Runs a module script in a child; its output is complete once 'close' fires.
function child(t, script, env) {
  const process_ = spawn(process.execPath, ['--input-type=module', '--no-warnings', '-e', script],
    { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => process_.kill());
  let stdout = '';
  let stderr = '';
  process_.stdout.on('data', chunk => { stdout += chunk; });
  process_.stderr.on('data', chunk => { stderr += chunk; });
  const closed = once(process_, 'close', bounded()).then(([code]) => ({ code, stdout, stderr }));
  const ready = Promise.race([once(process_.stdout, 'data', bounded()), closed]);
  return { ready, closed };
}

test('H27: the store sets busy_timeout to busyTimeoutMs on its connection, read-write and read-only', async t => {
  const { path } = await fileStore(t, 'ledger-h27-pragma-');
  setup(path);
  assert.equal(busyTimeoutMs, 30000);
  assert.equal(store.busyTimeoutMs, busyTimeoutMs);
  const exec = DatabaseSync.prototype.exec;
  for (const options of [{}, { readOnly: true }]) {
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
      assert.equal(connection.prepare('PRAGMA busy_timeout').get().timeout, busyTimeoutMs, JSON.stringify(options));
    } finally {
      opened.close();
    }
  }
});

test('H27: a read-only store waits out another process holding an exclusive lock past the old 5 s', async t => {
  const { path, keep } = await fileStore(t, 'ledger-h27-read-');
  setup(path);
  // The holder is another process: this one blocks while it waits, so it cannot release a lock.
  const holder = child(t, `
    import { DatabaseSync } from 'node:sqlite';
    const raw = new DatabaseSync(process.env.DB);
    raw.exec('BEGIN EXCLUSIVE');
    process.stdout.write('ready\\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${holdMs});
    process.stdout.write(String(Date.now()) + '\\n');
    raw.exec('ROLLBACK');
    raw.close();
  `, { DB: path });
  await holder.ready;
  const reader = keep(openStore(path, { readOnly: true }));
  const opened = Date.now();
  assert.equal(reader.list('').length, 1);
  const { code, stdout, stderr } = await holder.closed;
  assert.equal(code, 0, stderr);
  // The holder wrote the time just before it let go, so a reader that did not wait opened earlier.
  const releasing = Number(stdout.split('\n')[1]);
  assert.ok(opened >= releasing, `the read-only open finished ${releasing - opened} ms before the lock was released`);
});

test('H27: a review append waits out another process holding the write lock past the old 5 s', async t => {
  const { path, keep } = await fileStore(t, 'ledger-h27-wait-');
  const { graph, hash } = setup(path);
  const holder = keep(new DatabaseSync(path));
  holder.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE');
  const appender = child(t, `
    import { openStore } from './src/store.mjs';
    const store = openStore(process.env.DB);
    process.stdout.write('ready\\n');
    store.reviewNode(process.env.GRAPH, { nodeId: 'port', nodeSha256: process.env.HASH, decision: 'approve', reviewer: 'Mira' });
    process.stdout.write(String(Date.now()) + '\\n');
    store.close();
  `, { DB: path, GRAPH: graph.id, HASH: hash });
  await appender.ready;
  await new Promise(resolve => setTimeout(resolve, holdMs));
  const releasing = Date.now();
  holder.exec('ROLLBACK');
  const { code, stdout, stderr } = await appender.closed;
  assert.equal(code, 0, stderr);
  const appended = Number(stdout.split('\n')[1]);
  assert.ok(appended >= releasing, `the append finished ${releasing - appended} ms before the lock was released`);
  const verified = keep(openStore(path)).verifyReviews();
  assert.equal(verified.events, 1);
  assert.equal(verified.brokenAt, undefined);
});

test('H27: every HTTP client of the ledger waits longer than the ledger may wait for a lock', () => {
  assert.ok(clientDeadlineMs > busyTimeoutMs);
  // Each client's deadline comes from clientDeadlineMs, not a number of its own.
  for (const file of ['src/cli.mjs', 'src/cli/commands/import.mjs', 'src/mcp/ledger.mjs']) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    assert.match(source, /import \{ clientDeadlineMs\b[^}]*\} from '[./]+(?:lock-wait|cli\/ledger|ledger)\.mjs';/u, file);
    assert.match(source, /AbortSignal\.timeout\(clientDeadlineMs\)|timeoutMs = clientDeadlineMs/u, file);
    assert.doesNotMatch(source, /AbortSignal\.timeout\(\d|timeoutMs = \d/u, file);
  }
});
