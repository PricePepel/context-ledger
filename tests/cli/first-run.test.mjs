// Card E1: the sign-in sentences name the command of the copy that is running.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loginCommand } from '../../src/welcome.mjs';

test('E1.1: the login command follows how the ledger was started', () => {
  assert.equal(loginCommand(false), 'npm run ledger -- login');
  assert.equal(loginCommand(true), 'context-ledger login');
});

/** Starts a ledger from `script` on a free port and returns its origin. */
async function start(t, script, args = []) {
  const dir = await mkdtemp(join(tmpdir(), 'ctm-e1-'));
  const child = spawn(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], {
    env: { ...process.env, PORT: '0', SWARM_URLS: 'off', CONTEXT_LEDGER_DB: join(dir, 'ledger.sqlite') }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(async () => {
    child.kill();
    await new Promise(resolve => { child.once('exit', resolve); if (child.exitCode !== null) resolve(); });
    await rm(dir, { recursive: true, force: true });
  });
  let output = '';
  const timer = setTimeout(() => child.kill(), 60_000);
  for await (const chunk of child.stdout) {
    output += chunk;
    if (/listening at http:\/\/127\.0\.0\.1:\d+/u.test(output)) break;
  }
  clearTimeout(timer);
  const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
  assert.ok(origin, `the ledger did not start: ${JSON.stringify(output)}`);
  return origin;
}

async function sentences(origin) {
  const signedOut = await fetch(`${origin}/api/sessions`);
  const spent = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ code: 'A'.repeat(43) }),
  });
  return { statuses: [signedOut.status, spent.status], signedOut: (await signedOut.json()).error, spent: (await spent.json()).error };
}

test('E1.1: a checkout server keeps its two sign-in sentences byte for byte', async t => {
  assert.deepEqual(await sentences(await start(t, '../../src/server.mjs')), {
    statuses: [401, 401],
    signedOut: 'Sign in first: run npm run ledger -- login and open the link it prints.',
    spent: 'This sign-in link was already used, has expired or is not valid. Run npm run ledger -- login for a new one.',
  });
});

test('E1.1: a server started through the installed command names that command', async t => {
  assert.deepEqual(await sentences(await start(t, '../../bin/context-ledger.mjs', ['start'])), {
    statuses: [401, 401],
    signedOut: 'Sign in first: run context-ledger login and open the link it prints.',
    spent: 'This sign-in link was already used, has expired or is not valid. Run context-ledger login for a new one.',
  });
});
