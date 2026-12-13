import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { clientToken, readTokenFile, tokenFileFor } from '../../src/token.mjs';
import { restrictToOwner } from '../helpers/ledger-auth.mjs';

// Card H31: on Windows every token read started powershell.exe, even for a file that does
// not exist. Every MCP tool call reads the token file, so with no ledger running (and in
// every MCP test) each call waited for a PowerShell start, 5 to 9 s each on a loaded
// machine, and tests/mcp/paging.test.mjs ran past the 300 s timeout. Synthetic data only.

// Counts the child processes this process starts while `run` is awaited.
async function processesStarted(run) {
  let started = 0;
  const count = () => { started += 1; };
  subscribe('child_process', count);
  try {
    const value = await run();
    return { value, started };
  } finally {
    unsubscribe('child_process', count);
  }
}

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'context-ledger-h31-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('H31: a missing token file is "no token" at once, with no process started', async t => {
  const directory = await temporary(t);
  const missing = tokenFileFor(join(directory, 'none.sqlite'), 4317);
  const underMissingFolder = tokenFileFor(join(directory, 'no-folder', 'none.sqlite'), 4317);

  const read = await processesStarted(() => readTokenFile(missing));
  assert.deepEqual(read, { value: undefined, started: 0 });
  const deeper = await processesStarted(() => readTokenFile(underMissingFolder));
  assert.deepEqual(deeper, { value: undefined, started: 0 });
  // As the MCP adapter asks, with the test helper's database path that has no token file.
  const client = await processesStarted(() => clientToken(4317, { CONTEXT_LEDGER_DB: join(directory, 'no-folder', 'none.sqlite') }));
  assert.deepEqual(client, { value: {}, started: 0 });
});

test('H31: a token file that exists is still read through its private-file checks', async t => {
  const directory = await temporary(t);
  const path = tokenFileFor(join(directory, 'ledger.sqlite'), 4317);
  const token = 'H'.repeat(43);
  await writeFile(path, JSON.stringify({ port: 4317, token }) + '\n', { mode: 0o600 });
  restrictToOwner(path);
  const { value, started } = await processesStarted(() => readTokenFile(path));
  assert.deepEqual(value, { port: 4317, token });
  // On Windows the owner, ACL and content still come from one PowerShell handle.
  assert.equal(started, process.platform === 'win32' ? 1 : 0);
});
