// Card P5c: the context-ledger bin, the publishable package and install through npx.
// Synthetic data only; every ledger here runs on a temporary home folder.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { InstallError, mcpPath, mcpServerCommand, unsafeSpecLine } from '../../src/install.mjs';
import { staticFiles } from '../../src/static-files.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const bin = join(repo, 'bin', 'context-ledger.mjs');
const cli = join(repo, 'src', 'cli.mjs');
const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const run = promisify(execFile);

// npm's own scripts, run with this node and no shell (a .cmd shim needs cmd.exe).
const npmScript = name => [
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', name),
  join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', name),
].find(existsSync);

async function scratch(t, prefix) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return { directory, later: cleanup => cleanups.push(cleanup) };
}

const freePort = () => new Promise((done, fail) => {
  const server = createServer();
  server.once('error', fail);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

// A home folder of its own: HOME and USERPROFILE, with no CONTEXT_LEDGER_DB.
const homeEnv = (home, extra = {}) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...extra };
  delete env.CONTEXT_LEDGER_DB;
  return env;
};

const exec = (file, args, options) => run(process.execPath, [file, ...args], { encoding: 'utf8', timeout: 120_000, ...options })
  .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }));

// npx starts the bin in a child of its own, which a plain kill of npx leaves running (on
// Windows it then holds the folder open). So the whole tree stops: taskkill /T on Windows,
// the process group elsewhere.
async function startBin(t, later, args, env, cwd) {
  const windows = process.platform === 'win32';
  const child = spawn(process.execPath, [...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: !windows });
  const ended = once(child, 'exit').catch(() => {});
  let running = true;
  ended.then(() => { running = false; });
  later(async () => {
    if (windows) {
      await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F']).catch(() => {});
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
    }
    if (running) await ended;
  });
  let output = '';
  // P5c review: a start that never prints fails after 90 s instead of holding the file.
  await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error('The ledger did not start within 90 s: ' + output)), 90_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (/listening at http:\/\/127\.0\.0\.1:\d+/u.test(output)) { clearTimeout(timer); done(); }
    });
    ended.then(() => { clearTimeout(timer); fail(new Error('The ledger exited before listening: ' + output)); });
  });
}

// One JSON-RPC exchange with an adapter child: each reply within 60 s, and a child that
// exits fails every wait (P5c review).
function rpc(child) {
  // Whole lines only: a pipe can split a reply anywhere (P5c review round 2).
  let buffered = '';
  const messages = [];
  let gone;
  const waiting = new Set();
  const wake = () => { for (const check of waiting) check(); };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffered += chunk;
    let end;
    while ((end = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      try { messages.push(JSON.parse(line)); } catch { /* not a protocol line */ }
    }
    wake();
  });
  // Missing replies are decided when stdout closes, after its last line arrived; the exit
  // status only goes into the message (P5c review round 3).
  let status = 'running';
  const end = why => { gone ??= new Error(`The adapter ${why} (${status}): ${buffered}`); wake(); };
  child.once('exit', (code, signal) => { status = `exited ${signal ?? code}`; });
  child.once('error', error => end(`failed (${error.message})`));
  child.stdout.once('close', () => end('closed its output'));
  const reply = id => new Promise((done, fail) => {
    const timer = setTimeout(() => { waiting.delete(check); fail(new Error(`No reply ${id} within 60 s`)); }, 60_000);
    const check = () => {
      const message = messages.find(candidate => candidate?.id === id);
      if (message || gone) { clearTimeout(timer); waiting.delete(check); return message ? done(message) : fail(gone); }
    };
    waiting.add(check);
    check();
  });
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  return { reply, send };
}

test('P5c: the package is publishable, and the tarball holds only the allowlist', async () => {
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.bin, { 'context-ledger': 'bin/context-ledger.mjs' });
  assert.equal(pkg.repository.url, 'git+https://github.com/PricePepel/context-ledger.git');
  assert.equal(pkg.engines.node, '>=22.14.0');
  // Each runtime dependency has its decision record: fzstd is ADR-25 (card I4), pinned exactly.
  assert.deepEqual(pkg.dependencies, { ajv: pkg.dependencies.ajv, fzstd: '0.1.1' }, 'no new runtime dependency');
  assert.match(readFileSync(bin, 'utf8'), /^#!\/usr\/bin\/env node\n/u);
  const { stdout } = await run(process.execPath, [npmScript('npm-cli.js'), 'pack', '--dry-run', '--json'], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
  const files = JSON.parse(stdout)[0].files.map(file => file.path.replaceAll('\\', '/')).sort();
  // Card U10: the brand files the server serves, and the licences that travel with the
  // fonts, are the only files from docs/ (tests/cli/package-files.test.mjs names each one).
  const brandFiles = ['docs/brand/tokens.css', 'docs/brand/ctm-logo.svg',
    ...['inter-tight.woff2', 'jersey-15.woff2', 'silkscreen.woff2', 'OFL-intertight.txt', 'OFL-jersey15.txt', 'OFL-silkscreen.txt'].map(name => `docs/brand/fonts/${name}`)];
  const brand = path => brandFiles.includes(path);
  const allowed = path => ['LICENSE', 'README.md', 'package.json', 'rules/latent-rules.json', 'rules/correction-kinds.json', 'rules/correction-routes.json', 'rules/secret-rules.json'].includes(path)
    || ['bin/', 'src/', 'public/', 'schemas/'].some(prefix => path.startsWith(prefix)) || brand(path);
  assert.deepEqual(files.filter(path => !allowed(path)), []);
  for (const path of files.filter(path => !brand(path))) {
    assert.doesNotMatch(path, /(?:^|\/)(?:tests?|fixtures|docs|demo|runtime)\/|\.(?:sqlite|env|pem|key|token)$|(?:^|\/)\.env/u, path);
  }
  // W2: src/secrets.mjs reads rules/secret-rules.json, so the package must carry it.
  for (const needed of ['bin/context-ledger.mjs', 'src/server.mjs', 'src/mcp.mjs', 'src/cli.mjs', 'public/index.html', 'schemas/semantic-graph-v2.schema.json', 'rules/correction-kinds.json', 'rules/correction-routes.json', 'rules/secret-rules.json']) {
    assert.ok(files.includes(needed), needed);
  }
});

test('P5c: every other argument list runs the CLI exactly as npm run ledger does', async t => {
  const { directory } = await scratch(t, 'ledger-p5c-cli-');
  const env = { ...process.env, PORT: String(await freePort()), CONTEXT_LEDGER_DB: join(directory, 'ledger.sqlite') };
  for (const args of [[], ['search', 'vela'], ['graph', 'read', 'x'], ['nope']]) {
    const viaBin = await exec(bin, args, { env, cwd: directory });
    const viaCli = await exec(cli, args, { env, cwd: directory });
    assert.deepEqual(viaBin, viaCli, args.join(' '));
    assert.equal(viaBin.code, 1, args.join(' '));
  }
  // start and mcp take nothing after them; anything after is the CLI's to refuse.
  assert.deepEqual(await exec(bin, ['start', 'now'], { env, cwd: directory }), await exec(cli, ['start', 'now'], { env, cwd: directory }));
});

test('P5c: under the bin the server, CLI and MCP adapter share the per-user database from any folder', async t => {
  const { directory, later } = await scratch(t, 'ledger-p5c-home-');
  const home = join(directory, 'home');
  const elsewhere = join(directory, 'elsewhere');
  await mkdir(home);
  await mkdir(elsewhere);
  const port = await freePort();
  const env = homeEnv(home, { PORT: String(port) });
  await startBin(t, later, [bin, 'start'], env, directory);
  const database = join(home, '.context-ledger', 'ledger.sqlite');
  assert.ok(existsSync(database), 'the database is in the home folder');
  assert.ok((await readdir(join(home, '.context-ledger'))).includes(`ledger.sqlite.${port}.token`));
  const transcript = join(elsewhere, 'vela.jsonl');
  await writeFile(transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Vela: synthetic launch notes' } }) + '\n');
  const searched = await exec(bin, ['search', 'vela'], { env, cwd: elsewhere });
  assert.deepEqual([searched.code, searched.stdout], [0, '[]\n'], searched.stderr);
  const imported = await exec(bin, ['import', '--provider', 'claude', transcript], { env, cwd: elsewhere });
  assert.equal(imported.code, 0, imported.stderr);
  const found = await exec(bin, ['search', 'vela'], { env, cwd: elsewhere });
  assert.equal(JSON.parse(found.stdout).length, 1);
  // The MCP adapter through the bin, started in another folder, finds the token too.
  const adapter = spawn(process.execPath, [bin, 'mcp'], { env: { ...env }, cwd: elsewhere, stdio: ['pipe', 'pipe', 'pipe'] });
  later(async () => { if (adapter.exitCode === null) { adapter.kill(); await once(adapter, 'exit'); } });
  const { reply, send } = rpc(adapter);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
  await reply(1);
  send({ id: 2, method: 'tools/call', params: { name: 'session_search', arguments: { query: 'vela' } } });
  const result = (await reply(2)).result;
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.equal(JSON.parse(result.content[0].text).sessions.length, 1);
  // A database the person names is kept.
  const named = join(directory, 'named.sqlite');
  const kept = await exec(bin, ['import', '--provider', 'claude', transcript], { env: { ...env, CONTEXT_LEDGER_DB: named }, cwd: elsewhere });
  assert.equal(kept.code, 0, kept.stderr);
  assert.ok(existsSync(named));
});

test('P5c: install registers npx when run through it, and node with this file otherwise', () => {
  assert.deepEqual(mcpServerCommand({}), ['node', mcpPath], 'a checkout');
  assert.deepEqual(mcpServerCommand({ npm_command: 'exec' }), ['node', mcpPath], 'npm exec outside the npx cache');
  const cached = join('C:', 'Users', 'leo', 'AppData', 'Local', 'npm-cache', '_npx', '4e59c1e0bc7fa72b', 'node_modules', pkg.name, 'src', 'mcp.mjs');
  const spec = 'github:PricePepel/context-ledger';
  assert.deepEqual(mcpServerCommand({ npm_command: 'exec', npm_config_package: spec }, { file: cached, platform: 'linux' }),
    ['npx', '-y', '--package', spec, 'context-ledger', 'mcp']);
  assert.deepEqual(mcpServerCommand({ npm_command: 'exec', npm_config_package: spec }, { file: cached, platform: 'win32' }),
    ['cmd', '/c', 'npx', '-y', '--package', spec, 'context-ledger', 'mcp']);
  // No spec from npm: this package's name and version.
  for (const missing of [undefined, '']) {
    assert.deepEqual(mcpServerCommand({ npm_command: 'exec', npm_config_package: missing }, { file: cached, platform: 'darwin' }),
      ['npx', '-y', '--package', `${pkg.name}@${pkg.version}`, 'context-ledger', 'mcp'], JSON.stringify(missing));
  }
  // P5c review: a spec that a shell would read (on Windows the agent hands the line to
  // cmd.exe), or a URL that can carry credentials, is refused, never written or replaced.
  for (const odd of ['a b', `a${String.fromCodePoint(10)}b`, 'x%PATH%', 'say"hi', 'a&b', 'a|b', 'a^b', 'a>b', 'a(b)', 'a,b', 'a;b', 'a=b', 'a!b',
    'x'.repeat(501), 'https://leo:secret@example.test/pkg.tgz', 'git+https://token@example.test/repo.git', 'file:///tmp/pkg.tgz', 7]) {
    assert.throws(() => mcpServerCommand({ npm_command: 'exec', npm_config_package: odd }, { file: cached, platform: 'win32' }),
      error => error instanceof InstallError && error.message === unsafeSpecLine, JSON.stringify(odd));
  }
  // A local tarball is made absolute, since the agent starts the adapter in another folder.
  const relative = mcpServerCommand({ npm_command: 'exec', npm_config_package: './dist/pkg.tgz' }, { file: cached, platform: 'linux', cwd: repo });
  assert.equal(relative[3], join(repo, 'dist', 'pkg.tgz'));
  // P5c review round 2: each kind of spec is told apart before anything is rewritten.
  const written = spec => mcpServerCommand({ npm_command: 'exec', npm_config_package: spec }, { file: cached, platform: 'linux', cwd: repo })[3];
  for (const kept of ['@pricepepel/context-ledger', '@pricepepel/context-ledger@0.1.0', 'context-ledger@latest',
    'github:PricePepel/context-ledger', 'github:owner/repo.tgz', 'PricePepel/context-ledger#main', 'gitlab:group/repo#v1.2',
    'dist/pkg.tgz', 'context-ledger@next', '@pricepepel/context-ledger@0.1.0-rc.1', 'pkg@1.2.3+build.5']) {
    assert.equal(written(kept), kept, kept);
  }
  assert.equal(written('file:dist/pkg.tgz'), join(repo, 'dist', 'pkg.tgz'), 'file: is a path, without the prefix');
  assert.equal(written('pkg.tgz'), join(repo, 'pkg.tgz'), 'a bare tarball name is a local file');
  // A ~ inside a name, as in a Windows short name (C:UsersRUNNER~1), is kept.
  assert.equal(written('./RUNNER~1/pkg.tgz'), join(repo, 'RUNNER~1', 'pkg.tgz'));
  for (const odd of ['git+ssh:git@github.com:owner/repo.git', 'git:github.com/owner/repo', 'ssh:owner/repo', 'npm:other@1', 'owner/repo/extra',
    '#main', 'context-ledger@^1.0.0', 'context-ledger@>=1', 'file:dir with space/pkg.tgz',
    'file:~/pkg.tgz', '~/pkg.tgz', 'pkg@bundle.tgz', 'pkg@.next', 'pkg@1.2',
    '@scope/foo.tgz', 'pkg@1.2.3-foo.tgz', 'pkg@1.2.3-foo.tar.gz', 'pkg@1.2.3-foo.TGZ', './~/pkg.tgz', 'file:./~/pkg.tgz', 'pkg@x', 'pkg@X', 'gitlab:group/repo#~1']) {
    assert.throws(() => written(odd), error => error instanceof InstallError && error.message === unsafeSpecLine, odd);
  }
  assert.deepEqual(mcpServerCommand({ npm_command: 'run-script' }, { file: cached }), ['node', cached], 'not npx');
});

test('P5c: from a packed tarball in an empty folder, npx starts the ledger, imports, publishes and reads', async t => {
  const { directory, later } = await scratch(t, 'ledger-p5c-pack-');
  const packed = await run(process.execPath, [npmScript('npm-cli.js'), 'pack', '--silent', '--pack-destination', directory], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
  const tarball = join(directory, packed.stdout.trim().split(/\r?\n/u).at(-1));
  const empty = join(directory, 'empty');
  const home = join(directory, 'home');
  await mkdir(empty);
  await mkdir(home);
  const port = await freePort();
  const env = homeEnv(home, { PORT: String(port), npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' });
  const npx = [npmScript('npx-cli.js'), '-y', '--package', tarball, 'context-ledger'];
  await startBin(t, later, [...npx, 'start'], env, empty);
  // Card U10: the installed copy serves every file on the server's list, the brand files
  // (colours, logo, fonts) included. Before U10 those five answered 500.
  for (const [path, [, type]] of staticFiles) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    const body = await response.arrayBuffer();
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get('content-type').startsWith(type), path);
    assert.ok(body.byteLength > 0, path);
  }
  const transcript = join(empty, 'leo.jsonl');
  await writeFile(transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Leo: ship the synthetic adapter on port 4317.' } }) + '\n');
  const call = async (args, extra = {}) => {
    const result = await exec(npx[0], [...npx.slice(1), ...args], { env: { ...env, ...extra }, cwd: empty });
    assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  };
  await call(['import', '--provider', 'claude', transcript]);
  const [session] = JSON.parse(await call(['search', 'adapter']));
  const packet = join(empty, 'packet.json');
  await writeFile(packet, JSON.stringify({ version: 2, sessionId: session.id, party: 'leo', nodes: [{ id: 'port', kind: 'decision', label: 'Port 4317', evidenceLines: [1] }], edges: [] }));
  const published = JSON.parse(await call(['graph', 'publish', packet]));
  const read = JSON.parse(await call(['graph', 'read', published.graph.id]));
  assert.equal(read.graph.packet.nodes[0].label, 'Port 4317');
  assert.ok(existsSync(join(home, '.context-ledger', 'ledger.sqlite')));

  // P5c review: what install registers through npx, run as an agent would, answers MCP.
  // The dry run needs only a file to stand in for the Claude CLI; nothing is registered.
  const planned = await call(['install', '--agent', 'claude', '--dry-run'], { CONTEXT_LEDGER_CLAUDE_BIN: process.execPath });
  const registered = / -- (.+) \(Claude Code refuses/u.exec(planned)?.[1];
  assert.ok(registered, planned);
  const [commandName, ...commandArgs] = registered.split(' ');
  assert.equal(commandArgs[commandArgs.indexOf('--package') + 1], tarball, 'the absolute tarball path');
  const env2 = { ...env, CONTEXT_LEDGER_DB: /CONTEXT_LEDGER_DB=(\S+)/u.exec(planned)[1] };
  const adapter = spawn(commandName, commandArgs, { env: env2, cwd: directory, stdio: ['pipe', 'pipe', 'pipe'] });
  later(async () => { if (adapter.exitCode === null && adapter.signalCode === null) { adapter.kill(); await once(adapter, 'exit').catch(() => {}); } });
  const { reply, send } = rpc(adapter);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
  await reply(1);
  send({ id: 2, method: 'tools/call', params: { name: 'session_search', arguments: { query: 'adapter' } } });
  const found = (await reply(2)).result;
  assert.equal(found.isError, undefined, JSON.stringify(found));
  assert.deepEqual(JSON.parse(found.content[0].text).sessions.map(row => row.id), [session.id]);
  adapter.stdin.end();
});
