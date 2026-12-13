// Card E3, review round 2: a regression test for each finding fixed. Synthetic data only.
// This file sets CONTEXT_LEDGER_DB for its own process, so askLedger finds no token file.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { askLedger, doctorLines, fixCommands } from '../../src/cli/commands/doctor.mjs';
import { statusRoutes } from '../../src/server/routes/status.mjs';
import { collectStatus, registered } from '../../src/status.mjs';

const tripleDouble = '"'.repeat(3);
const tripleSingle = "'".repeat(3);

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return server.address().port;
}

async function fakeHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'ctm-e3-review2-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { home, env: { HOME: home, USERPROFILE: home, SWARM_URLS: 'off', LATENT_URL: 'http://127.0.0.1:9' } };
}

function sampleStatus(port = 4317, via = 'token') {
  return {
    version: 1,
    server: { state: 'ok', port, via },
    agents: { claude: { state: 'ok' }, codex: { state: 'ok' } },
    latent: { state: 'off', url: 'http://127.0.0.1:4320', reason: 'not answering' },
    modelServer: { state: 'off', source: 'off', servers: [], reason: 'turned off (SWARM_URLS=off)' },
    swarm: { state: 'off', mode: 'simulated' },
    hub: { state: 'off', parts: 0, reason: 'no folder' },
  };
}

test('three quotes in a comment or a one-line string do not hide the rest of the file', () => {
  assert.equal(registered.codex(`# use ${tripleDouble} for long text\n[mcp_servers.context-ledger]\ncommand = "node"\n`), true);
  assert.equal(registered.codex(`x = "it${tripleSingle}s"\n[mcp_servers.context-ledger]\n`), true);
  assert.equal(registered.codex(`x = ${tripleDouble}one line${tripleDouble}\n[mcp_servers.context-ledger]\n`), true);
  assert.equal(registered.codex(`notes = ${tripleDouble}\n[mcp_servers.context-ledger]\n${tripleDouble}\n`), false, 'a real multi-line string still hides it');
});

test('the swarm is live only when the first model listed is usable, as the swarm decides', async t => {
  const port = await listen(t, (request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: 'x'.repeat(201) }, { id: 'example/model-7b' }] }));
  });
  const { env } = await fakeHome(t);
  const status = await collectStatus({ env: { ...env, SWARM_URLS: `http://127.0.0.1:${port}/v1` } });
  assert.equal(status.modelServer.servers[0].state, 'off');
  assert.deepEqual(status.modelServer.servers[0].models, ['example/model-7b']);
  assert.deepEqual(status.swarm, { state: 'off', mode: 'simulated' });
});

test('an invalid SWARM_URLS gets the same fix on the swarm line as on the model server line', async t => {
  const { env } = await fakeHome(t);
  const status = await collectStatus({ env: { ...env, SWARM_URLS: 'ftp://x' } });
  const lines = doctorLines({ ...sampleStatus(), ...status, server: { state: 'ok', port: 4317, via: 'token' } }, { fix: fixCommands(false), checkedBy: 'ledger' });
  for (const label of ['Model server:', 'Swarm:']) {
    assert.match(lines.find(line => line.text.startsWith(label)).text, /Fix: set SWARM_URLS to http:\/\/127\.0\.0\.1:<port>\/v1$/u, label);
  }
});

test('the route reports the listening port, even a default one such as 80', async t => {
  const { env } = await fakeHome(t);
  const [route] = statusRoutes({ auth: () => ({ bearer: () => true }), env });
  const body = await route.handler({ request: { socket: { localPort: 80 } }, url: new URL('http://127.0.0.1/api/status') });
  assert.deepEqual(body.server, { state: 'ok', port: 80, via: 'token' });
});

test('askLedger refuses a large, browser-marked or HTTP-error answer, and asks for a restart of an older copy', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ctm-e3-ask-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.CONTEXT_LEDGER_DB = join(dir, 'ledger.sqlite');
  let mode = 'big';
  const port = await listen(t, (request, response) => {
    if (mode === 'big') {
      // Chunked, with no Content-Length, so only the streaming cap can stop it.
      // A valid status with one extra field, so only the size can make it fail.
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.write('{"pad":"');
      for (let index = 0; index < 40; index += 1) response.write('x'.repeat(8 * 1024));
      response.end(`",${JSON.stringify(sampleStatus(port, 'token')).slice(1)}`);
    } else if (mode === 'browser') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(sampleStatus(port, 'browser')));
    } else if (mode === 'good') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(sampleStatus(port, 'token')));
    } else {
      response.writeHead(mode === 'old' ? 404 : 500);
      response.end();
    }
  });
  const unexpected = `The ledger on port ${port} returned an unexpected status.`;
  assert.deepEqual(await askLedger(port), { problem: unexpected }, 'over the cap');
  mode = 'browser';
  assert.deepEqual(await askLedger(port), { problem: unexpected }, 'not read as the token');
  mode = 'good';
  assert.deepEqual((await askLedger(port)).status, sampleStatus(port, 'token'));
  mode = 'old';
  assert.deepEqual(await askLedger(port), { problem: `The ledger on port ${port} is an older copy with no status route.`, then: 'restart' });
  mode = 'error';
  assert.deepEqual(await askLedger(port), { problem: `The ledger on port ${port} returned HTTP 500.` });
});
