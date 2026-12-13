// Card A10: the MCP adapter starts the ledger when nothing listens on its port.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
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

const startedLines = text => text.split(/\r?\n/u).filter(line => /^Context Ledger was not running on port \d+; started it \(process \d+\)\.$/u.test(line));

test('an MCP call with no ledger running starts one, once, and is answered', async t => {
  const port = await freePort();
  const folder = mkdtempSync(join(tmpdir(), 'ledger-a10-autostart-'));
  const client = startMcp(port, { CONTEXT_LEDGER_DB: join(folder, 'ledger.sqlite'), CONTEXT_LEDGER_AUTOSTART: '1' });
  let pid;
  let again;
  // One hook, in order: the adapters, then the server, then its folder (Windows keeps the
  // database locked for a moment after the server is stopped).
  t.after(async () => {
    try {
      for (const adapter of [client, again]) if (adapter && adapter.child.exitCode === null) await adapter.close();
      await stopServer(pid);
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
  pid = Number(/process (\d+)/u.exec(lines[0])[1]);
  assert.ok(alive(pid), 'the started server is running');
  // The started server outlives the adapter: one ledger serves every agent.
  await client.close();
  again = startMcp(port, { CONTEXT_LEDGER_DB: join(folder, 'ledger.sqlite'), CONTEXT_LEDGER_AUTOSTART: '1' });
  const listed = await again.call(1, 'graph_list', {});
  assert.equal(listed.isError, undefined, JSON.stringify(listed));
  assert.deepEqual(startedLines(again.stderr()), [], 'a running ledger is not started again');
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
});
