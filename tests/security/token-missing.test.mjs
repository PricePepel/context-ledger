import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { clientToken, readTokenFile, tokenFileFor } from '../../src/token.mjs';
import { restrictToOwner } from '../helpers/ledger-auth.mjs';

// Card H31: on Windows every token read started powershell.exe, even for a file that does
// not exist. Every MCP tool call reads the token file, so with no ledger running (and in
// every MCP test) each call waited for a PowerShell start, 5 to 9 s each on a loaded
// machine, and tests/mcp/paging.test.mjs ran past the 300 s timeout. Synthetic data only.

// Counts the child processes this process starts while `run` is awaited: the channel
// sees every ChildProcess (spawn, execFile, exec, fork); the synchronous calls make none,
// so they are wrapped (Codex review round 1).
const childProcess = createRequire(import.meta.url)('node:child_process');
const synchronous = ['spawnSync', 'execFileSync', 'execSync'];
async function processesStarted(run) {
  let started = 0;
  const count = () => { started += 1; };
  const originals = synchronous.map(name => childProcess[name]);
  synchronous.forEach((name, index) => {
    childProcess[name] = (...args) => { count(); return originals[index](...args); };
  });
  syncBuiltinESMExports();
  subscribe('child_process', count);
  try {
    const value = await run();
    return { value, started };
  } finally {
    unsubscribe('child_process', count);
    synchronous.forEach((name, index) => { childProcess[name] = originals[index]; });
    syncBuiltinESMExports();
  }
}

test('H31: the counter sees asynchronous and synchronous child processes', async () => {
  // A namespace import reads the live binding, as token.mjs's named imports do.
  const tools = await import('node:child_process');
  const { started } = await processesStarted(async () => {
    tools.execFileSync(process.execPath, ['-e', '0']);
    await new Promise((resolve, reject) => tools.execFile(process.execPath, ['-e', '0'], error => (error ? reject(error) : resolve())));
  });
  assert.equal(started, 2);
});

// Replaces lstat (as token.mjs sees it) with one that never answers and records each
// call; restored when the test ends, even if a read never settles (Codex round 4).
function stalledLstat(t) {
  const promises = createRequire(import.meta.url)('node:fs/promises');
  const original = promises.lstat;
  t.after(() => {
    promises.lstat = original;
    syncBuiltinESMExports();
  });
  const asked = [];
  promises.lstat = target => {
    asked.push({ target, at: Date.now() });
    return new Promise(() => {});
  };
  syncBuiltinESMExports();
  return asked;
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

// Node's fs uses \\?\ paths, which keep a trailing dot or space in a name, while the
// PowerShell read (.NET) drops it as Win32 does: lstat calls C:\data.\x missing although
// PowerShell opens C:\data\x. Such a path still goes to PowerShell, as before H31.
test('H31: on Windows a name ending in a dot or space is left to the PowerShell read', { skip: process.platform !== 'win32' }, async t => {
  const directory = await temporary(t);
  await mkdir(join(directory, 'data'));
  const token = 'D'.repeat(43);
  const path = tokenFileFor(join(directory, 'data', 'ledger.sqlite'), 4317);
  await writeFile(path, JSON.stringify({ port: 4317, token }) + '\n', { mode: 0o600 });
  restrictToOwner(path);
  const read = await processesStarted(() => readTokenFile(tokenFileFor(join(directory, 'data.', 'ledger.sqlite'), 4317)));
  assert.deepEqual(read, { value: { port: 4317, token }, started: 1 });
  // .NET keeps a folder's trailing space, so this finds nothing, as before H31; it is
  // still PowerShell that says so.
  const spaced = await processesStarted(() => readTokenFile(tokenFileFor(join(directory, 'data ', 'ledger.sqlite'), 4317)));
  assert.deepEqual(spaced, { value: undefined, started: 1 });
  // Codex round 2: legacy .NET path handling also trims a trailing tab, and a relative
  // path depends on the folder PowerShell starts in; both still go to PowerShell.
  const tabbed = await processesStarted(() => readTokenFile(`${path}\t`));
  assert.equal(tabbed.started, 1);
  assert.ok(tabbed.value === undefined || tabbed.value.token === token);
  // Codex round 3: a truly relative name, from inside its folder (path.relative across
  // drives would give an absolute path).
  const home = process.cwd();
  process.chdir(join(directory, 'data'));
  try {
    const fromHere = await processesStarted(() => readTokenFile(basename(path)));
    assert.deepEqual(fromHere, { value: { port: 4317, token }, started: 1 });
  } finally {
    process.chdir(home);
  }
});

// Codex round 3: an lstat that stalls (a network share that stops answering) must not
// add its wait to PowerShell's 30 s bound; after 2 s the read is left to PowerShell.
test('H31: on Windows an lstat that does not answer leaves the read to PowerShell', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const directory = await temporary(t);
  const path = tokenFileFor(join(directory, 'none.sqlite'), 4317);
  const asked = stalledLstat(t);
  let spawnedAt;
  const spawned = () => { spawnedAt ??= Date.now(); };
  subscribe('child_process', spawned);
  t.after(() => unsubscribe('child_process', spawned));
  const read = await processesStarted(() => readTokenFile(path));
  assert.deepEqual(read, { value: undefined, started: 1 });
  assert.deepEqual(asked.map(call => call.target), [path], 'the path went to lstat first');
  assert.ok(spawnedAt - asked[0].at >= 1900, `PowerShell started ${spawnedAt - asked[0].at} ms after the lstat, not before its 2 s ran out`);
});

test('H31: on Windows a UNC path is left to the PowerShell read, with no lstat', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  // Codex round 4: an lstat that stalls on a share keeps its native request, and so the
  // process, alive; a UNC path never starts one. The share name is synthetic.
  const asked = stalledLstat(t);
  const read = await processesStarted(() => readTokenFile('\\\\h31-no-such-host.invalid\\share\\ledger.sqlite.4317.token'));
  assert.deepEqual(read, { value: undefined, started: 1 });
  assert.deepEqual(asked, []);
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
