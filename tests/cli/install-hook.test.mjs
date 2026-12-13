// Card A10: `ledger install` adds the session-start hook to Claude Code's settings.json and
// Codex's hooks.json; `ledger uninstall` removes only that hook. Every test uses a fake
// home folder and a stub runner, so no real agent configuration is read or changed.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mcpPath, sessionStartCommand, setupAgents } from '../../src/install.mjs';
import { hookMatcher, hookTimeoutSeconds, shellCommand } from '../../src/install/hooks.mjs';

const nl = String.fromCodePoint(10);
const crlf = String.fromCodePoint(13, 10);
const bom = Buffer.from([0xef, 0xbb, 0xbf]);

function box(t, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-a10-hook-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  mkdirSync(home);
  // The Claude CLI must exist for a dry run; node itself stands in for it.
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, CONTEXT_LEDGER_CLAUDE_BIN: process.execPath, ...extra };
  const run = (bin, args) => (args[1] === 'get'
    ? { status: 1, stdout: '', output: "Error: No MCP server named 'context-ledger' found." }
    : { status: 0, stdout: '', output: '' });
  const files = { claude: join(home, '.claude', 'settings.json'), codex: join(home, '.codex', 'hooks.json') };
  const setup = (mode, options = {}) => setupAgents({ mode, env, run, ...options });
  const json = key => JSON.parse(readFileSync(files[key], 'utf8').replace(/^\uFEFF/u, ''));
  return { root, home, env, files, setup, json };
}

const ourGroup = command => ({ matcher: hookMatcher, hooks: [{ type: 'command', command, timeout: hookTimeoutSeconds }] });

test('install adds one SessionStart group to each agent, and a second install changes nothing', t => {
  const b = box(t);
  const { command } = sessionStartCommand(b.env);
  assert.match(command, /session-start\.mjs"? --port 4317 --db /u);
  const first = b.setup('install');
  assert.equal(first.ok, true, first.lines.join(nl));
  for (const key of ['claude', 'codex']) assert.deepEqual(b.json(key), { hooks: { SessionStart: [ourGroup(command)] } });
  const text = first.lines.join(nl);
  assert.match(text, /Session-start hook: created .*settings\.json\./u);
  assert.match(text, /Session-start hook: created .*hooks\.json\.\n {2}Codex runs it only once you trust it: run \/hooks in Codex and approve it\./u);
  const bytes = [readFileSync(b.files.claude), readFileSync(b.files.codex)];
  const again = b.setup('install');
  assert.equal(again.ok, true);
  assert.deepEqual([readFileSync(b.files.claude), readFileSync(b.files.codex)], bytes);
  assert.equal(again.lines.join(nl).match(/Session-start hook: .* already has it\./gu).length, 2);
});

test('install keeps every other setting, hook and group, and the file\'s BOM and line endings', t => {
  const b = box(t);
  const own = { matcher: 'startup', hooks: [{ type: 'command', command: 'echo mine' }] };
  const settings = { model: 'opus', permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'audit' }] }], SessionStart: [own] } };
  mkdirSync(join(b.home, '.claude'));
  writeFileSync(b.files.claude, Buffer.concat([bom, Buffer.from(JSON.stringify(settings, null, 4).replaceAll(nl, crlf))]));
  assert.equal(b.setup('install', { agents: ['claude'] }).ok, true);
  const bytes = readFileSync(b.files.claude);
  assert.ok(bytes.subarray(0, 3).equals(bom), 'the BOM is kept');
  const text = bytes.subarray(3).toString('utf8');
  assert.ok(!text.replaceAll(crlf, '').includes(nl), 'every line break stays CRLF');
  const { command } = sessionStartCommand(b.env);
  assert.deepEqual(b.json('claude'), { ...settings, hooks: { ...settings.hooks, SessionStart: [own, ourGroup(command)] } });
});

test('a dry run writes nothing, and --no-hook leaves the hook out', t => {
  const b = box(t);
  const dry = b.setup('install', { dryRun: true });
  assert.equal(dry.ok, true, dry.lines.join(nl));
  assert.match(dry.lines.join(nl), /Session-start hook: would create .*settings\.json\./u);
  assert.equal(existsSync(b.files.claude) || existsSync(b.files.codex), false);
  const without = b.setup('install', { hook: false });
  assert.equal(without.ok, true);
  assert.equal(without.lines.join(nl).match(/Session-start hook: left out \(--no-hook\)\./gu).length, 2);
  assert.equal(existsSync(b.files.claude) || existsSync(b.files.codex), false);
});

test('a hook file that is not the expected JSON is left as it is, and the other steps still run', t => {
  for (const [why, content, message] of [
    ['not JSON', '{ "hooks": ', /is not valid JSON; nothing was changed in it\./u],
    ['not an object', '[1, 2]', /does not hold a JSON object/u],
    ['hooks not an object', '{"hooks": []}', /hooks in .* is not an object/u],
    ['SessionStart not a list', '{"hooks": {"SessionStart": {}}}', /hooks\.SessionStart in .* is not a list/u],
  ]) {
    const b = box(t);
    mkdirSync(join(b.home, '.claude'));
    writeFileSync(b.files.claude, content);
    const result = b.setup('install', { agents: ['claude'] });
    assert.equal(result.ok, false, why);
    assert.match(result.lines.join(nl), message, why);
    assert.match(result.lines.join(nl), /Instructions: created /u, `${why}: the instruction step still ran`);
    assert.equal(readFileSync(b.files.claude, 'utf8'), content, why);
  }
});

test('install again with another port updates the hook in place', t => {
  const b = box(t);
  assert.equal(b.setup('install', { agents: ['claude'] }).ok, true);
  b.env.PORT = '4400';
  const result = b.setup('install', { agents: ['claude'] });
  assert.match(result.lines.join(nl), /Session-start hook: updated it in /u);
  const groups = b.json('claude').hooks.SessionStart;
  assert.equal(groups.length, 1);
  assert.match(groups[0].hooks[0].command, / --port 4400 --db /u);
});

test('uninstall removes only the hook install wrote, whatever CONTEXT_LEDGER_DB says now', t => {
  const b = box(t);
  assert.equal(b.setup('install').ok, true);
  const { command } = sessionStartCommand(b.env);
  // A person's own handler in the same group, and a group of their own.
  const settings = b.json('claude');
  settings.hooks.SessionStart[0].hooks.push({ type: 'command', command: 'echo mine' });
  settings.hooks.SessionStart.push({ matcher: 'resume', hooks: [{ type: 'command', command: `${command} --extra` }] });
  writeFileSync(b.files.claude, JSON.stringify(settings, null, 2) + nl);
  b.env.CONTEXT_LEDGER_DB = ':memory:';
  const result = b.setup('uninstall');
  assert.equal(result.ok, true, result.lines.join(nl));
  assert.deepEqual(b.json('claude'), { hooks: { SessionStart: [
    { matcher: hookMatcher, hooks: [{ type: 'command', command: 'echo mine' }] },
    { matcher: 'resume', hooks: [{ type: 'command', command: `${command} --extra` }] },
  ] } });
  assert.deepEqual(b.json('codex'), {}, 'a file left with nothing else is kept as {}');
  const again = b.setup('uninstall');
  assert.equal(again.lines.join(nl).match(/has no hook that install wrote\./gu).length, 2);
});

test('the hook command is quoted for every shell, and refused when it cannot be', () => {
  assert.equal(shellCommand(['node', 'C:\\Users\\Ann Lee\\pkg\\src\\session-start.mjs', '--port', '4317'], 'win32'),
    'node "C:/Users/Ann Lee/pkg/src/session-start.mjs" --port 4317');
  assert.equal(shellCommand(['npx', '-y', '--package', '@scope/name@1.0.0', 'context-ledger'], 'linux'),
    'npx -y --package "@scope/name@1.0.0" context-ledger', 'an @ is quoted, since PowerShell would splat it');
  assert.equal(shellCommand(['/data dir!x/l.sqlite'], 'linux'), '"/data dir!x/l.sqlite"', 'a ! is kept: hook shells are not interactive');
  for (const unsafe of ['a"b', 'a$b', 'a`b', '100%', 'a' + String.fromCodePoint(10) + 'b', '']) {
    assert.throws(() => shellCommand([unsafe], 'win32'), /cannot be written safely|holds a character/u, JSON.stringify(unsafe));
  }
  assert.throws(() => shellCommand(['a\\b'], 'linux'), /holds a character/u, 'a backslash outside Windows');
});

test('through npx the hook runs the same package spec, never inside cmd /c', () => {
  const env = { npm_command: 'exec', npm_config_package: 'github:PricePepel/context-ledger', CONTEXT_LEDGER_DB: '/home/ann/.context-ledger/ledger.sqlite' };
  const npxFile = '/home/ann/.npm/_npx/abc/node_modules/x/src/mcp.mjs';
  // The database is resolved on this machine, so only the part before it is compared.
  const here = sessionStartCommand(env, { file: npxFile }).command;
  assert.ok(here.startsWith('npx -y --package github:PricePepel/context-ledger context-ledger session-start --port 4317 --db '), here);
  const windows = sessionStartCommand({ ...env, CONTEXT_LEDGER_DB: 'C:\\Users\\ann\\.context-ledger\\ledger.sqlite' }, { file: 'C:\\npm\\_npx\\abc\\src\\mcp.mjs', platform: 'win32', cwd: 'C:\\' });
  assert.ok(windows.command.startsWith('npx -y --package github:PricePepel/context-ledger context-ledger session-start --port 4317 --db '), windows.command);
  assert.ok(!windows.command.includes('cmd'), windows.command);
  // From a checkout or a global install, node with the file beside the adapter.
  const local = sessionStartCommand({}, { platform: 'win32' }).base;
  const file = mcpPath.replaceAll('\\', '/').replace(/mcp\.mjs$/u, 'session-start.mjs');
  assert.ok(local === `node ${file}` || local === `node "${file}"`, local);
});
