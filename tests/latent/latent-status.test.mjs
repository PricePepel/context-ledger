// Card A5: GET /api/latent/status, the signal the MCP adapter lists the latent tools by.
// The ledger asks GET <LATENT_URL>/latent/mappers of the runtime it would itself use. The
// runtime here is a stub on loopback; no model runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { latentStatus } from '../../src/latent-status.mjs';
import { toolList } from '../../src/mcp/tools.mjs';
import { bearer, ledgerToken } from '../helpers/ledger-auth.mjs';
import { startMcp } from '../helpers/mcp-client.mjs';

async function stubRuntime(t, respond) {
  const paths = [];
  const server = createServer((request, response) => {
    request.resume();
    paths.push(`${request.method} ${request.url}`);
    respond(request, response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { url: `http://127.0.0.1:${server.address().port}`, paths, port: server.address().port };
}

// A port that was just free: nothing listens on it.
async function closedPort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('latentStatus: running only for a 2xx from /latent/mappers', async t => {
  const ok = await stubRuntime(t, (_request, response) => response.end('{"pairs":[]}'));
  assert.deepEqual(await latentStatus({ latentUrl: ok.url }), { runtime: 'running' });
  assert.deepEqual(ok.paths, ['GET /latent/mappers']);

  const busy = await stubRuntime(t, (_request, response) => { response.statusCode = 503; response.end('{}'); });
  assert.deepEqual(await latentStatus({ latentUrl: busy.url }), { runtime: 'stopped' });

  const moved = await stubRuntime(t, (_request, response) => { response.writeHead(302, { Location: ok.url + '/latent/mappers' }); response.end(); });
  assert.deepEqual(await latentStatus({ latentUrl: moved.url }), { runtime: 'stopped' });
  assert.equal(ok.paths.length, 1, 'a redirect is not followed');

  const hanging = await stubRuntime(t, () => {});
  const started = Date.now();
  assert.deepEqual(await latentStatus({ latentUrl: hanging.url, timeoutMs: 300 }), { runtime: 'stopped' });
  assert.ok(Date.now() - started < 2000);

  assert.deepEqual(await latentStatus({ latentUrl: `http://127.0.0.1:${await closedPort()}` }), { runtime: 'stopped' });
  assert.deepEqual(await latentStatus({ latentUrl: 'not a url' }), { runtime: 'stopped' });
});

test('the ledger route needs the token, and the MCP list follows a runtime that starts late', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'latent-status-'));
  const runtimePort = await closedPort();
  const env = { CONTEXT_LEDGER_DB: join(directory, 'a.sqlite'), LATENT_URL: `http://127.0.0.1:${runtimePort}` };
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  let client;
  let runtime;
  t.after(async () => {
    try {
      if (client && client.child.exitCode === null) await client.close();
    } finally {
      child.kill();
      await once(child, 'exit').catch(() => {});
      if (runtime) await new Promise(resolve => runtime.close(resolve));
      await rm(directory, { recursive: true, force: true });
    }
  });
  let output = '';
  let port;
  for await (const chunk of child.stdout) {
    output += chunk;
    const match = output.match(/listening at http:\/\/127\.0\.0\.1:(\d+)/);
    if (match) { port = Number(match[1]); break; }
  }
  assert.ok(port, output);
  const origin = `http://127.0.0.1:${port}`;
  const headers = bearer(await ledgerToken(env.CONTEXT_LEDGER_DB, port));

  assert.equal((await fetch(origin + '/api/latent/status')).status, 401);
  assert.deepEqual(await (await fetch(origin + '/api/latent/status', { headers })).json(), { runtime: 'stopped' });

  client = startMcp(port, { CONTEXT_LEDGER_DB: env.CONTEXT_LEDGER_DB, CONTEXT_LEDGER_LATENT_POLL_MS: '200' });
  await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal((await client.request(2, 'tools/list')).result.tools.length, toolList.length - 3);

  // The runtime starts on the port the ledger was given, after both servers.
  runtime = createServer((request, response) => { request.resume(); response.end('{"pairs":[]}'); });
  await new Promise(resolve => runtime.listen(runtimePort, '127.0.0.1', resolve));
  assert.deepEqual(await (await fetch(origin + '/api/latent/status', { headers })).json(), { runtime: 'running' });
  await client.waitFor(message => message.method === 'notifications/tools/list_changed', 15_000);
  const names = (await client.request(3, 'tools/list')).result.tools.map(tool => tool.name);
  assert.ok(names.includes('latent_read') && names.includes('latent_transfer') && !names.includes('latent_team'), names.join());
  assert.deepEqual(client.nonProtocol(), []);
  assert.equal(client.stderr(), '');
});
