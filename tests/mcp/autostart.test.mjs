// Card A10: the MCP adapter starts the ledger when nothing listens on its port.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { retryUntilAnswered } from '../../src/autostart.mjs';
import { startMcp } from '../helpers/mcp-client.mjs';

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Stop a server the adapter started, and wait until it is gone, so its folder can be removed. */
async function stopServer(pid) {
  if (pid === undefined || !alive(pid)) return;
  process.kill(pid);
  for (let waited = 0; alive(pid) && waited < 20_000; waited += 100) await new Promise(resolve => setTimeout(resolve, 100));
}

const refusesNow = port => new Promise(resolve => {
  const socket = connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(false); });
  socket.once('error', error => resolve(error.code === 'ECONNREFUSED'));
});
/** True once nothing listens on the port (Windows frees it a moment after the process ends). */
async function portRefuses(port) {
  for (let waited = 0; waited < 5000; waited += 100) {
    if (await refusesNow(port)) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

const startedLines = text => text.split(/\r?\n/u).filter(line => /^Context Ledger was not running on port \d+; started it \(process \d+\)\.$/u.test(line));

test('an MCP call with no ledger running starts one, once, and is answered', async t => {
  const port = await freePort();
  const folder = mkdtempSync(join(tmpdir(), 'ledger-a10-autostart-'));
  const client = startMcp(port, { CONTEXT_LEDGER_DB: join(folder, 'ledger.sqlite'), CONTEXT_LEDGER_AUTOSTART: '1' });
  let again;
  // One hook, in order: the adapters, then every server they named, then the folder
  // (Windows keeps the database locked for a moment after the server is stopped). The
  // servers are found from the adapters' stderr, so a failed assertion cannot leave one.
  t.after(async () => {
    try {
      const adapters = [client, again].filter(Boolean);
      const pids = adapters.flatMap(adapter => [...adapter.stderr().matchAll(/\(process (\d+)\)/gu)].map(match => Number(match[1])));
      for (const adapter of adapters) if (adapter.child.exitCode === null) await adapter.close();
      for (const pid of pids) await stopServer(pid);
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  // Two calls sent together, before any ledger exists: both are answered by one start.
  const [first, second] = await Promise.all([client.call(1, 'graph_list', {}), client.call(2, 'session_search', { query: 'vela' })]);
  assert.equal(first.isError, undefined, JSON.stringify(first));
  assert.equal(second.isError, undefined, JSON.stringify(second));
  assert.deepEqual(JSON.parse(first.content[0].text).graphs, []);
  const lines = startedLines(client.stderr());
  assert.equal(lines.length, 1, client.stderr());
  assert.match(lines[0], new RegExp(`port ${port};`, 'u'));
  const pid = Number(/process (\d+)/u.exec(lines[0])[1]);
  assert.ok(alive(pid), 'the started server is running');
  // The started server outlives the adapter: one ledger serves every agent.
  await client.close();
  again = startMcp(port, { CONTEXT_LEDGER_DB: join(folder, 'ledger.sqlite'), CONTEXT_LEDGER_AUTOSTART: '1' });
  const listed = await again.call(1, 'graph_list', {});
  assert.equal(listed.isError, undefined, JSON.stringify(listed));
  assert.deepEqual(startedLines(again.stderr()), [], 'a running ledger is not started again');
  // The named process is the one listening: once it is stopped, the port refuses.
  await stopServer(pid);
  assert.equal(await portRefuses(port), true, 'the process the line named was the listener');
  // Review: the same adapter starts a new ledger once the one it found has stopped.
  const restarted = await again.call(2, 'graph_list', {});
  assert.equal(restarted.isError, undefined, JSON.stringify(restarted));
  const after = startedLines(again.stderr());
  assert.equal(after.length, 1, again.stderr());
  const next = Number(/process (\d+)/u.exec(after[0])[1]);
  assert.notEqual(next, pid);
  await stopServer(next);
  assert.equal(await portRefuses(port), true);
  assert.deepEqual([...client.nonProtocol(), ...again.nonProtocol()], [], 'stdout carries only JSON-RPC messages');
});

test('with CONTEXT_LEDGER_AUTOSTART=0 nothing is started and the error says so', async t => {
  const port = await freePort();
  const client = startMcp(port);
  t.after(async () => { if (client.child.exitCode === null) await client.close(); });
  const result = await client.call(1, 'graph_list', {});
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text,
    `Cannot reach Context Ledger on port ${port}. Start it with npm start (automatic start is off: CONTEXT_LEDGER_AUTOSTART=0).`);
  assert.deepEqual(startedLines(client.stderr()), []);
  // Review: nothing was started quietly either.
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(await portRefuses(port), true);
});

test('review: a ledger that answers 503 while it starts is waited for, without starting another', async t => {
  let graphCalls = 0;
  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/graphs') && ++graphCalls <= 2) {
      response.writeHead(503, { 'Content-Type': 'application/json' });
      return response.end('{"error":"Context Ledger is starting."}');
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end('{"graphs":[],"next":null}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = startMcp(server.address().port, { CONTEXT_LEDGER_AUTOSTART: '1' });
  t.after(async () => { if (client.child.exitCode === null) await client.close(); });
  const result = await client.call(1, 'graph_list', {});
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.equal(graphCalls, 3);
  assert.deepEqual(startedLines(client.stderr()), []);
});

test('a refused token or a missing graph starts nothing', async t => {
  const server = createServer((request, response) => {
    response.writeHead(request.url.startsWith('/api/graphs/') ? 404 : 401, { 'Content-Type': 'application/json' });
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = startMcp(server.address().port, { CONTEXT_LEDGER_AUTOSTART: '1' });
  t.after(async () => { if (client.child.exitCode === null) await client.close(); });
  const refusedToken = await client.call(1, 'graph_list', {});
  assert.match(refusedToken.content[0].text, /access token/u);
  const missing = await client.call(2, 'graph_read', { graphId: 'a'.repeat(64) });
  assert.equal(missing.content[0].text, 'Graph not found.');
  assert.deepEqual(startedLines(client.stderr()), []);
});

test('retryUntilAnswered retries a refused connection and a 503, and nothing else', async () => {
  const refusedError = Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const answers = [refusedError, { status: 503 }, { status: 200 }];
  let calls = 0;
  const response = await retryUntilAnswered(async () => {
    const next = answers[calls++];
    if (next instanceof Error) throw next;
    return next;
  }, { waitMs: 5000, intervalMs: 1 });
  assert.deepEqual([response.status, calls], [200, 3]);
  // A 401 is returned at once, not retried.
  calls = 0;
  assert.equal((await retryUntilAnswered(async () => { calls += 1; return { status: 401 }; }, { waitMs: 5000, intervalMs: 1 })).status, 401);
  assert.equal(calls, 1);
  // Any other error is thrown at once.
  calls = 0;
  await assert.rejects(retryUntilAnswered(async () => { calls += 1; throw new Error('other'); }, { waitMs: 5000, intervalMs: 1 }), /other/u);
  assert.equal(calls, 1);
  // A refused connection past the deadline is thrown.
  await assert.rejects(retryUntilAnswered(async () => { throw refusedError; }, { waitMs: 20, intervalMs: 5 }), /fetch failed/u);
  // Review: each attempt is given only the time left, so the wait ends near waitMs.
  const limits = [];
  const begun = Date.now();
  await assert.rejects(retryUntilAnswered(async limit => { limits.push(limit); throw refusedError; }, { waitMs: 300, intervalMs: 50 }));
  assert.ok(limits.every(limit => limit > 0 && limit <= 300), String(limits));
  assert.ok(limits.at(-1) < limits[0]);
  assert.ok(Date.now() - begun < 600);
});

test('ledger() with autostart: false makes one attempt: no start, no wait (for card A5\'s status poll)', async t => {
  const port = await freePort();
  const folder = mkdtempSync(join(tmpdir(), 'ledger-a10-no-autostart-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  Object.assign(process.env, { PORT: String(port), CONTEXT_LEDGER_DB: join(folder, 'ledger.sqlite'), CONTEXT_LEDGER_AUTOSTART: '1' });
  const { ledger } = await import('../../src/mcp/ledger.mjs');
  let begun = Date.now();
  await assert.rejects(ledger('/api/latent/status', { timeoutMs: 1500, autostart: false }),
    { message: `Cannot reach Context Ledger on port ${port}. Start it with npm start (automatic start is off: CONTEXT_LEDGER_AUTOSTART=0).` });
  assert.ok(Date.now() - begun < 5000, "far below the 30-second start wait");
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(await portRefuses(port), true, 'nothing was started');
  // A ledger that is starting is not waited for either.
  let calls = 0;
  const server = createServer((request, response) => {
    calls += 1;
    response.writeHead(503, { 'Content-Type': 'application/json' });
    response.end('{"error":"Context Ledger is starting."}');
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  begun = Date.now();
  await assert.rejects(ledger('/api/latent/status', { timeoutMs: 1500, autostart: false }), { message: 'Context Ledger returned HTTP 503.' });
  assert.equal(calls, 1);
  assert.ok(Date.now() - begun < 5000, "far below the 30-second start wait");
});
