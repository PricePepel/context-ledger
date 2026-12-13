import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bearer, ledgerToken } from '../helpers/ledger-auth.mjs';

// Card H20g: the route split moves every handler out of src/server.mjs. A sample of
// write routes must still be refused for a foreign Host, a missing token and a foreign
// Origin, and none of those refusals may reach the store. Synthetic data only.
// A valid import, so a refused import that was still stored would show in the final list.
const transcript = content => JSON.stringify({ provider: 'claude', source: 'guard.jsonl',
  transcript: JSON.stringify({ type: 'user', message: { role: 'user', content } }) });
const writes = [
  { method: 'POST', path: '/api/import', operation: 'Import', body: transcript('Synthetic import that must be refused.') },
  { method: 'POST', path: '/api/graphs', operation: 'Graph publication' },
  { method: 'POST', path: '/api/artifacts', operation: 'Artifact registration' },
  // The DELETE targets a session the test imports first, so a refusal that deleted it shows.
  { method: 'DELETE', path: '/api/sessions/<seeded>', operation: 'Deleting a session' },
  { method: 'POST', path: '/api/rooms', operation: 'Opening a room' },
  { method: 'POST', path: '/api/latent/read', operation: 'A latent read' },
  { method: 'POST', path: '/api/swarm/runs', operation: 'Starting a swarm run' },
  { method: 'POST', path: '/api/code-reviews/rounds', operation: 'A review round' },
];

function raw(port, { method, path, headers, body = method === 'POST' ? '{}' : undefined }) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, method, path, agent: false,
      headers: { Host: `127.0.0.1:${port}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); try { resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(text) }); } catch { reject(new Error(`${method} ${path} ${response.statusCode}: ${text.slice(0, 200)}`)); } });
    });
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

test('H20g: write routes refuse a foreign Host, a missing token and a foreign Origin, and change nothing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ledger-route-guards-'));
  const database = join(directory, 'ledger.sqlite');
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', CONTEXT_LEDGER_DB: database }, stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = once(child, 'exit').catch(() => {});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await ended;
    }
    await rm(directory, { recursive: true, force: true });
  });
  let output = '';
  let port;
  for await (const chunk of child.stdout) {
    output += chunk;
    const match = output.match(/listening at http:\/\/127\.0\.0\.1:(\d+)/u);
    if (match) { port = Number(match[1]); break; }
  }
  assert.ok(port, 'the server started: ' + output);
  const token = bearer(await ledgerToken(database, port));
  const origin = `http://127.0.0.1:${port}`;

  const seeded = await raw(port, { method: 'POST', path: '/api/import', headers: { ...token, Origin: origin }, body: transcript('Synthetic note for the H20g guard test.') });
  assert.equal(seeded.status, 200, 'the seed import');
  const sessionId = seeded.body.session.id;

  for (const { path, ...rest } of writes) {
    const route = { ...rest, path: path.replace('<seeded>', sessionId) };
    const name = `${route.method} ${route.path}`;
    const foreignHost = await raw(port, { ...route, headers: { ...token, Host: `evil.example:${port}`, Origin: origin } });
    assert.equal(foreignHost.status, 403, name);
    assert.deepEqual(foreignHost.body, { error: 'Unrecognized local host.' }, name);

    const noToken = await raw(port, { ...route, headers: { Origin: origin } });
    assert.equal(noToken.status, 401, name);
    assert.equal(noToken.headers['www-authenticate'], 'Bearer realm="Context Ledger"', name);

    const foreignOrigin = await raw(port, { ...route, headers: { ...token, Origin: 'http://evil.example' } });
    assert.equal(foreignOrigin.status, 403, name);
    assert.deepEqual(foreignOrigin.body, { error: `${route.operation} requires the same origin.` }, name);
  }

  // Coordinator's condition (2): auth now reaches the handlers through
  // src/server/state.mjs, so every route of the pre-split table (the fixture) is tried
  // without credentials and with a foreign Host. Only POST /api/session is open without
  // the token, by design; it still refuses a foreign Host.
  const fixture = JSON.parse(await readFile(new URL('../fixtures/server-routes.json', import.meta.url), 'utf8')).routes;
  const open = [];
  for (const entry of fixture) {
    const [method, source] = entry.split(' ');
    const path = source.startsWith('^')
      ? source.replace(/^\^|\$$/gu, '').replaceAll('([a-f0-9]{64})', 'b'.repeat(64)).replaceAll('\\/', '/')
      : source;
    const headers = method === 'GET' || method === 'DELETE' ? { Origin: origin } : { Origin: origin, 'Content-Type': 'application/json' };
    const body = method === 'POST' ? '{}' : undefined;
    const foreign = await raw(port, { method, path, body, headers: { ...token, ...headers, Host: `evil.example:${port}` } });
    assert.equal(foreign.status, 403, `${entry} with a foreign Host`);
    assert.deepEqual(foreign.body, { error: 'Unrecognized local host.' }, entry);
    const bare = await raw(port, { method, path, body, headers });
    // The token check answers 401 with this header; POST /api/session's own 401 for a bad
    // code has none.
    if (bare.status !== 401 || bare.headers['www-authenticate'] !== 'Bearer realm="Context Ledger"') open.push(entry);
  }
  assert.deepEqual(open, ['POST /api/session'], 'every other route needs the token or a browser session');
  assert.ok(fixture.length >= 30, 'the fixture lists the API routes');

  // Nothing was written or deleted: the seeded session is still there and is the only one,
  // and every other list is still empty. (The refused round and swarm run carried an
  // empty body, which neither route would accept even if it were read.)
  const sessions = await raw(port, { method: 'GET', path: '/api/sessions', headers: token });
  assert.deepEqual(sessions.body.sessions.map(session => session.id), [sessionId]);
  for (const [path, key] of [['/api/graphs', 'graphs'], ['/api/artifacts', 'artifacts'], ['/api/rooms', 'rooms']]) {
    const listed = await raw(port, { method: 'GET', path, headers: token });
    assert.equal(listed.status, 200, path);
    assert.deepEqual(listed.body[key], [], path);
  }
});
