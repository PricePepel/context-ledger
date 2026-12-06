// Card E1: the sign-in sentences name the command of the copy that is running.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readTokenFile, tokenFileFor } from '../../src/token.mjs';
import { loginCommand } from '../../src/welcome.mjs';

test('E1.1: the login command follows how the ledger was started', () => {
  assert.equal(loginCommand(false), 'npm run ledger -- login');
  assert.equal(loginCommand(true), 'context-ledger login');
});

/** Starts a ledger from `script` on a free port and returns its origin and database path. */
async function start(t, script, args = []) {
  const dir = await mkdtemp(join(tmpdir(), 'ctm-e1-'));
  const database = join(dir, 'ledger.sqlite');
  const child = spawn(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], {
    env: { ...process.env, PORT: '0', SWARM_URLS: 'off', CONTEXT_LEDGER_DB: database }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(async () => {
    child.kill();
    // A child killed by the start timer has a signal and no exit code, and its exit is past.
    await new Promise(resolve => { child.once('exit', resolve); if (child.exitCode !== null || child.signalCode !== null) resolve(); });
    await rm(dir, { recursive: true, force: true });
  });
  let output = '';
  const timer = setTimeout(() => child.kill(), 90_000);
  for await (const chunk of child.stdout) {
    output += chunk;
    if (/listening at http:\/\/127\.0\.0\.1:\d+/u.test(output)) break;
  }
  clearTimeout(timer);
  const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
  assert.ok(origin, `the ledger did not start: ${JSON.stringify(output)}`);
  return { origin, database };
}

async function sentences({ origin, database }) {
  const json = { 'Content-Type': 'application/json', Origin: origin };
  const signedOut = await fetch(`${origin}/api/sessions`);
  const spent = await fetch(`${origin}/api/session`, { method: 'POST', headers: json, body: JSON.stringify({ code: 'A'.repeat(43) }) });
  // The third sentence answers a signed-in browser that asks for a sign-in link: sign in
  // the way the CLI and a browser do, then ask with the session and without the token.
  const { token } = await readTokenFile(tokenFileFor(database, Number(new URL(origin).port)));
  const minted = await (await fetch(`${origin}/api/login`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).json();
  const code = new URL(minted.path, origin).searchParams.get('code');
  const { session } = await (await fetch(`${origin}/api/session`, { method: 'POST', headers: json, body: JSON.stringify({ code }) })).json();
  const noToken = await fetch(`${origin}/api/login`, { method: 'POST', headers: { Origin: origin, 'X-Context-Ledger-Session': session } });
  return {
    statuses: [signedOut.status, spent.status, noToken.status],
    signedOut: (await signedOut.json()).error, spent: (await spent.json()).error, noToken: (await noToken.json()).error,
  };
}

test('E1.1: a checkout server keeps its three sign-in sentences byte for byte', async t => {
  assert.deepEqual(await sentences(await start(t, '../../src/server.mjs')), {
    statuses: [401, 401, 403],
    signedOut: 'Sign in first: run npm run ledger -- login and open the link it prints.',
    spent: 'This sign-in link was already used, has expired or is not valid. Run npm run ledger -- login for a new one.',
    noToken: 'Sign-in links are made with the access token: run npm run ledger -- login.',
  });
});

test('E1.1: a server started through the installed command names that command', async t => {
  assert.deepEqual(await sentences(await start(t, '../../bin/context-ledger.mjs', ['start'])), {
    statuses: [401, 401, 403],
    signedOut: 'Sign in first: run context-ledger login and open the link it prints.',
    spent: 'This sign-in link was already used, has expired or is not valid. Run context-ledger login for a new one.',
    noToken: 'Sign-in links are made with the access token: run context-ledger login.',
  });
});
