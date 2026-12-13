// Card E3: the probes behind `doctor` and GET /api/status, and the lines doctor prints.
// Synthetic data only: fake home folders, fake agent configs, fake loopback servers.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorFailed, doctorLines, fixCommands } from '../../src/cli/commands/doctor.mjs';
import { checkedStatus, collectStatus, hubFolder, localPaths, modelIds, registered } from '../../src/status.mjs';
import { printWelcome } from '../../src/welcome.mjs';

const RLO = String.fromCodePoint(0x202e);
const ESC = String.fromCodePoint(27);
const sha = character => character.repeat(64);

/** A fake home with the given agent configs; returns the env that names it. */
async function fakeHome(t, { claude, codex } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'ctm-e3-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  if (claude !== undefined) await writeFile(join(home, '.claude.json'), claude);
  if (codex !== undefined) {
    await mkdir(join(home, '.codex'));
    await writeFile(join(home, '.codex', 'config.toml'), codex);
  }
  return { home, env: { HOME: home, USERPROFILE: home, SWARM_URLS: 'off', LATENT_URL: 'http://127.0.0.1:9' } };
}

/** A loopback server answering GET paths with the given JSON bodies. */
async function fakeServer(t, answers) {
  const server = createServer((request, response) => {
    const body = answers[request.url];
    if (body === undefined) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

const registeredClaude = JSON.stringify({ mcpServers: { 'context-ledger': { command: 'node', args: ['x'] } } });

test('E3.2: an agent is registered only when its own config names the server', async t => {
  assert.equal(registered.claude(registeredClaude), true);
  assert.equal(registered.claude('{"mcpServers":{"other":{}}}'), false);
  assert.equal(registered.claude('{"projects":{"x":{"mcpServers":{"context-ledger":{}}}}}'), false, 'a project entry is not user scope');
  assert.equal(registered.claude('{"mcpServers":{"context-ledger":null}}'), false);
  assert.equal(registered.claude('not json'), false);
  assert.equal(registered.codex('[mcp_servers.context-ledger]\ncommand = "node"\n'), true);
  assert.equal(registered.codex('[mcp_servers."context-ledger"] # added by install\n'), true);
  assert.equal(registered.codex('[mcp_servers.context-ledger-old]\n'), false);
  assert.equal(registered.codex('# [mcp_servers.context-ledger]\n'), false, 'a comment is not a table');

  const { env } = await fakeHome(t, { claude: registeredClaude, codex: '[mcp_servers.other]\n' });
  const status = await collectStatus({ env });
  assert.deepEqual(status.agents.claude, { state: 'ok' }, 'no path in the status');
  assert.deepEqual({ state: status.agents.codex.state, reason: status.agents.codex.reason }, { state: 'failed', reason: 'not registered' });

  const { env: empty } = await fakeHome(t, { claude: '{ broken' });
  const none = await collectStatus({ env: empty });
  assert.equal(none.agents.claude.reason, 'not registered', 'a config that is not JSON');
  assert.equal(none.agents.codex.reason, 'no config file');
});

test('E3.2: a failing agent line ends with the install command of this copy', () => {
  const status = sampleStatus();
  status.agents.codex = { state: 'failed', reason: 'not registered' };
  const paths = { codex: '/home/x/.codex/config.toml' };
  const checkout = doctorLines(status, { fix: fixCommands(false), checkedBy: 'doctor', paths });
  const installed = doctorLines(status, { fix: fixCommands(true), checkedBy: 'ledger' });
  const codexLine = lines => lines.find(line => line.text.startsWith('Codex:'));
  assert.equal(codexLine(checkout).state, 'failed');
  // Review round 1: the reason is not repeated when it says the same as the sentence.
  assert.match(codexLine(checkout).text, /not registered in \/home\/x\/\.codex\/config\.toml\. Run: npm run ledger -- install --agent codex$/u);
  // Review round 1: a path is this command's own view, so it is not printed beside the ledger's state.
  const fromLedger = codexLine(doctorLines(status, { fix: fixCommands(false), checkedBy: 'ledger', paths }));
  assert.equal(fromLedger.text, 'Codex: failed, the context-ledger MCP server is not registered. Run: npm run ledger -- install --agent codex');
  assert.match(codexLine(installed).text, /Run: context-ledger install --agent codex$/u);
  assert.equal(doctorFailed(status), true);
});

test('E3.3: the latent runtime is ok when it lists its mappers, off otherwise', async t => {
  const url = await fakeServer(t, { '/latent/mappers': { pairs: [{ sender: 'a', receiver: 'b', name: 'n' }, { sender: 'b', receiver: 'a', name: 'm' }] } });
  const { env } = await fakeHome(t);
  assert.deepEqual((await collectStatus({ env: { ...env, LATENT_URL: url } })).latent, { state: 'ok', url, mappers: 2 });
  const down = await collectStatus({ env });
  assert.deepEqual(down.latent, { state: 'off', url: 'http://127.0.0.1:9', reason: 'not answering' });
  const odd = await fakeServer(t, { '/latent/mappers': '<html>' });
  assert.equal((await collectStatus({ env: { ...env, LATENT_URL: odd } })).latent.reason, 'unexpected answer');
  let asked = false;
  const remote = await collectStatus({ env: { ...env, LATENT_URL: 'http://user:secret@example.com:4320' }, fetchImpl: async () => { asked = true; throw new Error('no'); } });
  assert.deepEqual(remote.latent, { state: 'off', url: null, reason: 'not a loopback address' }, 'the setting, which could hold a password, is not echoed');
  assert.equal(asked, false, 'a remote LATENT_URL is never asked');
  const line = doctorLines({ ...sampleStatus(), latent: down.latent }, { fix: fixCommands(false), checkedBy: 'ledger' })
    .find(entry => entry.text.startsWith('Latent runtime:'));
  assert.equal(line.state, 'off');
  assert.match(line.text, /Run: cd runtime && python -m latent_pool\.server$/u);
});

test('E3.4: model IDs are listed, and printed escaped', async t => {
  const hostile = `evil${RLO}model${ESC}[31m`;
  const url = await fakeServer(t, { '/v1/models': { data: [{ id: 'example/model-7b' }, { id: hostile }, { id: 'x'.repeat(201) }, { id: 5 }] } });
  const { env } = await fakeHome(t);
  const status = await collectStatus({ env: { ...env, SWARM_URLS: `${url}/v1` } });
  assert.equal(status.modelServer.state, 'ok');
  assert.deepEqual(status.modelServer.servers[0].models, ['example/model-7b', hostile], 'a long or non-string ID is dropped');
  assert.deepEqual(status.swarm, { state: 'ok', mode: 'live' });

  const written = [];
  const stream = { isTTY: false, write: text => { written.push(text); } };
  const full = { version: 1, server: { state: 'ok', port: 4317, via: 'token' }, ...status };
  await printWelcome({ title: 't', lines: doctorLines(full, { fix: fixCommands(false), checkedBy: 'ledger' }) }, { stream, env: {} });
  const text = written.join('');
  assert.ok(text.includes('example/model-7b, evil\\u202emodel\\u001b[31m'), text);
  assert.ok(!text.includes(RLO) && !text.includes(ESC), 'no raw control or bidi character reaches the terminal');

  assert.deepEqual(modelIds({ data: Array.from({ length: 30 }, (_, index) => ({ id: `m${index}` })) }).length, 20);
});

test('E3.4: SWARM_URLS=off and a silent model server both mean a simulated swarm', async t => {
  const { env } = await fakeHome(t);
  const off = await collectStatus({ env });
  assert.deepEqual(off.modelServer, { state: 'off', source: 'off', servers: [], reason: 'turned off (SWARM_URLS=off)' });
  assert.deepEqual(off.swarm, { state: 'off', mode: 'simulated' });
  const silent = await collectStatus({ env: { ...env, SWARM_URLS: 'http://127.0.0.1:9/v1' } });
  assert.equal(silent.modelServer.reason, 'not answering');
  assert.equal(silent.swarm.mode, 'simulated');
  const lines = doctorLines({ ...sampleStatus(), modelServer: silent.modelServer, swarm: silent.swarm }, { fix: fixCommands(false), checkedBy: 'ledger' });
  assert.match(lines.find(line => line.text.startsWith('Model server:')).text, /Run: bash runtime\/serve-vllm\.sh$/u);
  assert.match(lines.find(line => line.text.startsWith('Swarm:')).text, /simulated.*Run: bash runtime\/serve-vllm\.sh$/u);
  assert.equal(doctorFailed({ ...sampleStatus(), modelServer: silent.modelServer, swarm: silent.swarm }), false, 'an optional line does not fail doctor');
});

test('E3.5: the hub library counts its part files', async t => {
  const { home, env } = await fakeHome(t);
  const folder = join(home, 'hub');
  await mkdir(folder);
  await writeFile(join(folder, `${sha('a')}.part`), 'x');
  await writeFile(join(folder, `${sha('b')}.part`), 'x');
  await writeFile(join(folder, 'notes.txt'), 'x');
  assert.deepEqual((await collectStatus({ env: { ...env, LATENT_HUB: folder } })).hub, { state: 'ok', parts: 2 });
  const missing = await collectStatus({ env });
  assert.deepEqual(missing.hub, { state: 'off', parts: 0, reason: 'no folder' });
  assert.equal(localPaths({ env }).hub, join(home, '.context-ledger', 'mappers'));
  await mkdir(join(home, 'empty'));
  assert.equal((await collectStatus({ env: { ...env, LATENT_HUB: join(home, 'empty') } })).hub.reason, 'no mapper parts');
  assert.equal(hubFolder({ LATENT_HUB: '~/m' }, home), join(home, 'm'), 'a leading ~ is the home folder, as in latent_hub pull');

  const odd = { ...sampleStatus(), hub: { state: 'off', parts: 0, reason: 'no folder' } };
  const written = [];
  await printWelcome({ title: 't', lines: doctorLines(odd, { fix: fixCommands(false), checkedBy: 'doctor', paths: { hub: `/tmp/a${ESC}]0;b` } }) }, { stream: { isTTY: false, write: text => { written.push(text); } }, env: {} });
  const hubLine = written.find(text => text.startsWith('Hub library:'));
  assert.ok(hubLine.includes('/tmp/a\\u001b]0;b'), hubLine);
  assert.match(hubLine, /Run: cd runtime && python -m latent_hub pull --model <ORG\/NAME> --from <HTTPS_URL> --yes\n$/u);
});

test('E3.6: a ledger that is down fails doctor with the start command of this copy', () => {
  const status = { ...sampleStatus(), server: { state: 'failed', port: 4317 } };
  const problem = 'No ledger answers on port 4317.';
  const [first, second] = doctorLines(status, { fix: fixCommands(false), checkedBy: 'doctor', problem, then: 'start' });
  assert.deepEqual(first, { text: 'Ledger: failed. No ledger answers on port 4317. Run: npm start', state: 'failed' });
  assert.match(second.text, /checked by this command/u);
  assert.match(doctorLines(status, { fix: fixCommands(true), checkedBy: 'doctor', problem, then: 'start' })[0].text, /Run: context-ledger start$/u);
  assert.equal(doctorFailed(status), true);
  assert.equal(doctorFailed(sampleStatus()), false);
});

test('E3: a ledger answer is used only when every field has the documented shape', () => {
  assert.ok(checkedStatus(sampleStatus()));
  const broken = [
    status => { status.version = 2; },
    status => { status.server.via = 'cookie'; },
    status => { status.latent.reason = 'see http://evil'; },
    status => { status.modelServer.servers[0].models = [42]; },
    status => { status.modelServer.servers[0].models = ['x'.repeat(201)]; },
    status => { status.swarm = { state: 'ok', mode: 'simulated' }; },
    status => { status.hub.parts = -1; },
    status => { status.agents.codex.state = 'maybe'; },
    status => { status.latent = { state: 'failed', url: 'u', reason: 'not answering' }; },
  ];
  for (const change of broken) {
    const status = sampleStatus();
    change(status);
    assert.equal(checkedStatus(status), undefined, change.toString());
  }
});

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
