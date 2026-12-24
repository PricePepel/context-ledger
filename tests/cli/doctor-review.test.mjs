// Card E3, review round 1: a regression test for each finding fixed in the probes and the
// lines. Synthetic data only: fake home folders, fake configs, fake loopback servers.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorLines, fixCommands } from '../../src/cli/commands/doctor.mjs';
import { checkedStatus, collectStatus, registered } from '../../src/status.mjs';

const bom = String.fromCodePoint(0xfeff);
const tripleSingle = "'".repeat(3);
const tripleDouble = '"'.repeat(3);

async function fakeHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'ctm-e3-review-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { HOME: home, USERPROFILE: home, SWARM_URLS: 'off', LATENT_URL: 'http://127.0.0.1:9' };
}

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

function sampleStatus() {
  return {
    version: 1,
    server: { state: 'ok', port: 4317, via: 'token' },
    agents: { claude: { state: 'ok' }, codex: { state: 'ok' } },
    latent: { state: 'off', url: 'http://127.0.0.1:4320', reason: 'not answering' },
    modelServer: { state: 'ok', source: 'set', servers: [{ url: 'http://127.0.0.1:8000/v1', state: 'ok', models: ['example/model-7b'] }] },
    swarm: { state: 'ok', mode: 'live' },
    hub: { state: 'off', parts: 0, reason: 'no folder' },
  };
}

test('other registration forms count, a BOM is ignored, and a multi-line string does not count', () => {
  assert.equal(registered.claude(`${bom}{"mcpServers":{"context-ledger":{"command":"node"}}}`), true, 'a BOM written by PowerShell 5.1');
  assert.equal(registered.codex(`${bom}[mcp_servers.context-ledger]\r\ncommand = "node"\r\n`), true);
  assert.equal(registered.codex('[mcp_servers]\n"context-ledger" = { command = "node" }\n'), true, 'an inline table');
  assert.equal(registered.codex('mcp_servers.context-ledger.command = "node"\n'), true, 'dotted keys');
  assert.equal(registered.codex('[other]\ncontext-ledger = { command = "node" }\n'), false, 'an inline table in another table');
  assert.equal(registered.codex(`notes = ${tripleDouble}\n[mcp_servers.context-ledger]\n${tripleDouble}\n`), false, 'inside a multi-line string');
  assert.equal(registered.codex(`notes = ${tripleSingle}\nx\n${tripleSingle}\n[mcp_servers.context-ledger]\n`), true, 'after the string ends');
});

test('a LATENT_URL with a query or fragment, and a relative LATENT_HUB, are not probed', async t => {
  const env = await fakeHome(t);
  let asked = 0;
  const fetchImpl = async () => { asked += 1; throw new Error('no'); };
  for (const url of ['http://127.0.0.1:4320/#x', 'http://127.0.0.1:4320/?a=b']) {
    const { latent } = await collectStatus({ env: { ...env, LATENT_URL: url }, fetchImpl });
    assert.deepEqual(latent, { state: 'off', url: null, reason: 'not a loopback address' }, url);
  }
  assert.equal(asked, 0);
  const relative = await collectStatus({ env: { ...env, LATENT_HUB: 'mappers' } });
  assert.deepEqual(relative.hub, { state: 'off', parts: 0, reason: 'LATENT_HUB is not an absolute path' });
  const line = doctorLines({ ...sampleStatus(), hub: relative.hub }, { fix: fixCommands(false), checkedBy: 'ledger' })
    .find(entry => entry.text.startsWith('Hub library:'));
  assert.match(line.text, /Fix: set LATENT_HUB to an absolute path$/u);
});

test('the ledger line names a command only when that command works', () => {
  const status = { ...sampleStatus(), server: { state: 'failed', port: 4317 } };
  const line = (problem, then) => doctorLines(status, { fix: fixCommands(false), checkedBy: 'doctor', problem, then })[0].text;
  assert.equal(line('No ledger answers on port 4317.', 'start'), 'Ledger: failed. No ledger answers on port 4317. Run: npm start');
  assert.equal(line('Refused.', undefined), 'Ledger: failed. Refused.', 'a running ledger: npm start would fail on a port in use');
  assert.equal(line('Older copy.', 'restart'), 'Ledger: failed. Older copy. Stop it, then run: npm start');
});

test('settings that are not commands say Fix, not Run', () => {
  const off = { ...sampleStatus(), modelServer: { state: 'off', source: 'off', servers: [], reason: 'turned off (SWARM_URLS=off)' }, swarm: { state: 'off', mode: 'simulated' } };
  const lines = doctorLines(off, { fix: fixCommands(false), checkedBy: 'ledger' });
  assert.match(lines.find(entry => entry.text.startsWith('Model server:')).text, /Fix: remove SWARM_URLS=off from the ledger's environment$/u);
  assert.match(lines.find(entry => entry.text.startsWith('Swarm:')).text, /Fix: remove SWARM_URLS=off/u);
});

test('only the checked fields of a ledger answer are kept', () => {
  const status = sampleStatus();
  status.extra = 'x';
  status.server.note = 'y';
  status.modelServer.servers[0].secret = 'z';
  status.agents.claude.config = '/home/x/.claude.json';
  assert.deepEqual(checkedStatus(status), sampleStatus());
});

test('probes follow no redirect and refuse a large or slow answer', async t => {
  let followed = false;
  const recorder = await listen(t, (request, response) => { followed = true; response.end('{"pairs":[]}'); });
  const base = await listen(t, (request, response) => {
    if (request.url === '/latent/mappers') {
      response.writeHead(302, { Location: `${recorder}/latent/mappers` });
      response.end();
    } else if (request.url === '/big/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'm', pad: 'x'.repeat(300 * 1024) }] }));
    }
    // /slow/models never answers.
  });
  const env = await fakeHome(t);
  const started = Date.now();
  const status = await collectStatus({ env: { ...env, LATENT_URL: base, SWARM_URLS: `${base}/big,${base}/slow` } });
  assert.equal(followed, false, 'the redirect was not followed');
  assert.equal(status.latent.state, 'off');
  assert.deepEqual(status.modelServer.servers.map(server => server.reason), ['unexpected answer', 'not answering'], 'over 256 KiB, then a timeout');
  assert.ok(Date.now() - started < 10_000, 'the slow server costs one timeout');
});
