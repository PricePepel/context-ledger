// Card E3: GET /api/status on a real ledger, and `doctor` against it, from a checkout's
// script and from the installed command. Synthetic data: a fake home, fake agent
// configs, a fake latent runtime and a fake model server on loopback ports.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bearer, ledgerToken, restrictToOwner } from '../helpers/ledger-auth.mjs';
import { tokenFileFor } from '../../src/token.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const RLO = String.fromCodePoint(0x202e);

// node:test runs after hooks in the order they were added; these run last-added first, so
// the ledger stops before its folder is removed (a held database cannot be removed).
function cleanups(t) {
  const stack = [];
  t.after(async () => { for (const step of stack.reverse()) await step(); });
  return step => { stack.push(step); };
}

async function fakeServer(defer, answers) {
  const server = createServer((request, response) => {
    const body = answers[request.url];
    if (body === undefined) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  defer(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

/** A fake home where Claude Code has the server and Codex does not, and the env for it. */
async function setting(t) {
  const defer = cleanups(t);
  const dir = await mkdtemp(join(tmpdir(), 'ctm-e3-route-'));
  defer(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await writeFile(join(dir, '.claude.json'), JSON.stringify({ mcpServers: { 'context-ledger': { command: 'node' } } }));
  await mkdir(join(dir, '.codex'));
  await writeFile(join(dir, '.codex', 'config.toml'), '[mcp_servers.other]\n');
  const latent = await fakeServer(defer, { '/latent/mappers': { pairs: [{}, {}] } });
  const models = await fakeServer(defer, { '/v1/models': { data: [{ id: 'example/model-7b' }, { id: `odd${RLO}id` }] } });
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, LATENT_URL: latent, SWARM_URLS: `${models}/v1`, LATENT_HUB: join(dir, 'hub'), CONTEXT_LEDGER_DB: join(dir, 'ledger.sqlite') };
  for (const name of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'NO_COLOR', 'CONTEXT_LEDGER_NO_BANNER']) delete env[name];
  return { dir, env, latent, models, defer };
}

async function startLedger(defer, env) {
  const child = spawn(process.execPath, ['src/server.mjs'], { cwd: root, env: { ...env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  defer(async () => {
    child.kill();
    await new Promise(resolve => { child.once('exit', resolve); if (child.exitCode !== null || child.signalCode !== null) resolve(); });
  });
  let output = '';
  for await (const chunk of child.stdout) {
    output += chunk;
    const match = /listening at http:\/\/127\.0\.0\.1:(\d+)/u.exec(output);
    if (match) return Number(match[1]);
  }
  throw new Error(`the ledger did not start: ${output}`);
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, headers: { Host: `127.0.0.1:${port}`, ...headers }, agent: false }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    request.on('error', reject);
    request.end();
  });
}

function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', code => resolve({ code, stdout, stderr }));
  });
}

test('E3.1-E3.4: the status route, guarded like every route, and doctor reading it', { timeout: 180_000 }, async t => {
  const { dir, env, latent, models, defer } = await setting(t);
  const port = await startLedger(defer, env);

  assert.equal((await get(port, '/api/status')).status, 401, 'no credentials');
  assert.equal((await get(port, '/api/status', { Host: `evil.example:${port}` })).status, 403, 'a foreign Host');

  const token = await ledgerToken(env.CONTEXT_LEDGER_DB, port);
  const { status, body } = await get(port, '/api/status', bearer(token));
  assert.equal(status, 200);
  assert.deepEqual(body, {
    version: 1,
    server: { state: 'ok', port, via: 'token' },
    agents: {
      claude: { state: 'ok' },
      codex: { state: 'failed', reason: 'not registered' },
    },
    latent: { state: 'ok', url: latent, mappers: 2 },
    modelServer: { state: 'ok', source: 'set', servers: [{ url: `${models}/v1`, state: 'ok', models: ['example/model-7b', `odd${RLO}id`] }] },
    swarm: { state: 'ok', mode: 'live' },
    hub: { state: 'off', parts: 0, reason: 'no folder' },
  });
  assert.ok(!JSON.stringify(body).includes(JSON.stringify(dir).slice(1, -1)), 'the status names no file or folder');

  // doctor, with its own environment pointing nowhere, prints the ledger's view.
  const own = { ...env, PORT: String(port), LATENT_URL: 'http://127.0.0.1:9', SWARM_URLS: 'off' };
  const checkout = await run(['src/cli.mjs', 'doctor'], own);
  assert.equal(checkout.code, 1, 'Codex is not registered');
  assert.match(checkout.stdout, new RegExp(`^Ledger: ok, listening on port ${port} and signed in with the access token\\.$`, 'mu'));
  assert.match(checkout.stdout, /^Codex: failed, .* Run: npm run ledger -- install --agent codex$/mu);
  assert.match(checkout.stdout, /^Latent runtime: ok, .* with 2 mappers\.$/mu);
  assert.ok(checkout.stdout.includes(': example/model-7b, odd\\u202eid'), checkout.stdout);
  assert.ok(!checkout.stdout.includes(RLO));
  assert.match(checkout.stdout, /^Swarm: ok, live runs/mu);
  assert.doesNotMatch(checkout.stdout, /checked by this command/u);

  const installed = await run(['bin/context-ledger.mjs', 'doctor'], own);
  assert.match(installed.stdout, /^Codex: failed, .* Run: context-ledger install --agent codex$/mu);

  const json = await run(['src/cli.mjs', 'doctor', '--json'], own);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.checkedBy, 'ledger');
  assert.equal(parsed.modelServer.servers[0].models[1], `odd${RLO}id`);
  assert.ok(json.stdout.includes('odd\\u202eid') && !json.stdout.includes(RLO), 'escaped in the JSON text');

  // E3.6: with Codex registered too, doctor exits 0 though the hub library is off.
  await writeFile(join(dir, '.codex', 'config.toml'), '[mcp_servers.context-ledger]\ncommand = "node"\n');
  const clean = await run(['src/cli.mjs', 'doctor'], own);
  assert.equal(clean.code, 0, clean.stdout);
  assert.match(clean.stdout, /^Hub library: off, no folder\. Run: cd runtime && python -m latent_hub pull/mu, 'the ledger answered, so no local path');
  assert.match(clean.stdout, /^Everything that must work does\. Lines marked off are optional\.$/mu, 'a pipe gets the footer (review round 1)');
  assert.ok(!clean.stdout.includes(dir), 'no local path beside the ledger\'s view');

  // Review round 1: a browser session reads the same status, marked as such.
  const origin = `http://127.0.0.1:${port}`;
  const minted = await (await fetch(`${origin}/api/login`, { method: 'POST', headers: bearer(token) })).json();
  const code = new URL(minted.path, origin).searchParams.get('code');
  const signIn = await fetch(`${origin}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ code }) });
  const { session } = await signIn.json();
  const browser = await get(port, '/api/status', { 'X-Context-Ledger-Session': session });
  assert.equal(browser.status, 200);
  assert.deepEqual(browser.body.server, { state: 'ok', port, via: 'browser' });
});

test('E3.6: with no ledger running, doctor checks the rest itself and names the start command', { timeout: 120_000 }, async t => {
  const { env } = await setting(t);
  const down = { ...env, PORT: '9' };
  const checkout = await run(['src/cli.mjs', 'doctor'], down);
  assert.equal(checkout.code, 1);
  assert.match(checkout.stdout, /^Ledger: failed\. No ledger answers on port 9\. Run: npm start$/mu);
  assert.match(checkout.stdout, /checked by this command, from its own environment/u);
  assert.match(checkout.stdout, /^Fix each failed line as it says, then run doctor again\.$/mu, 'a pipe gets the footer (review round 1)');
  assert.match(checkout.stdout, /^Claude Code: ok, /mu);
  assert.match(checkout.stdout, /^Latent runtime: ok, /mu, 'probed from its own environment');
  const installed = await run(['bin/context-ledger.mjs', 'doctor'], down);
  assert.match(installed.stdout, /^Ledger: failed\. No ledger answers on port 9\. Run: context-ledger start$/mu);
});

test('E3.7: a ledger that refuses the token is a failed line, and a token for another port is not sent', { timeout: 120_000 }, async t => {
  const { env, defer } = await setting(t);
  let authorization = 'unset';
  const impostor = createServer((request, response) => {
    authorization = request.headers.authorization;
    response.writeHead(401, { 'Content-Type': 'application/json' });
    response.end('{"error":"no"}');
  });
  await new Promise(resolve => { impostor.listen(0, '127.0.0.1', resolve); });
  defer(() => new Promise(resolve => { impostor.closeAllConnections(); impostor.close(resolve); }));
  const port = impostor.address().port;
  const result = await run(['src/cli.mjs', 'doctor'], { ...env, PORT: String(port) });
  assert.equal(result.code, 1);
  assert.ok(result.stdout.includes(`Ledger: failed. The ledger on port ${port} asks for the access token, and this command found none for that port. Run doctor with the PORT and CONTEXT_LEDGER_DB the ledger was started with.\n`), result.stdout);
  assert.doesNotMatch(result.stdout, /npm start/u, 'a running ledger: no start command (review round 1)');
  assert.equal(authorization, undefined, 'no token file, so no token sent');

  // A token file for this port whose token the listener refuses.
  const fakeToken = 'A'.repeat(43);
  const file = tokenFileFor(env.CONTEXT_LEDGER_DB, port);
  await writeFile(file, JSON.stringify({ token: fakeToken, port }), { mode: 0o600 });
  restrictToOwner(file);
  const refused = await run(['src/cli.mjs', 'doctor'], { ...env, PORT: String(port) });
  assert.match(refused.stdout, /^Ledger: failed\. Context Ledger refused the access token\. Check that PORT and CONTEXT_LEDGER_DB match the running ledger\.$/mu, 'no start command for a port in use (review round 1)');
  assert.equal(authorization, `Bearer ${fakeToken}`);

  // The same file naming another port: nothing is sent at all.
  authorization = 'unset';
  await rm(file, { force: true });
  await writeFile(file, JSON.stringify({ token: fakeToken, port: port === 65535 ? 65534 : port + 1 }), { mode: 0o600 });
  restrictToOwner(file);
  const other = await run(['src/cli.mjs', 'doctor'], { ...env, PORT: String(port) });
  assert.match(other.stdout, /^Ledger: failed\. The Context Ledger access token is for the ledger on port \d+, so it was not sent\./mu);
  assert.equal(authorization, 'unset', 'no request reached the listener');
});
