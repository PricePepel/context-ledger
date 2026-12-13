// Card G8: `ledger install` connects Claude Code and Codex to this ledger, and
// `ledger uninstall` takes the instruction block out again. Each agent gets the MCP
// server, registered with its own CLI at user scope, and a short marked block in its
// user instruction file. Every change is printed; --dry-run prints them without making
// them. Card A10 adds a SessionStart hook (src/install/hooks.mjs), only with --hook: a
// hook that adds text to every session needs the person's explicit yes (AGENTS.md
// section 6). Uninstall always removes it, when its command is exactly one install writes.
//
// Uninstall does not remove the server registration. Neither CLI shows a user-scope
// entry exactly (Claude prints arguments joined; Codex reports the effective entry but
// removes from the global table), so no check here could prove an entry is the one
// install made. Uninstall prints the remove command for the person to run instead
// (G8 review rounds 1 to 3). It removes the block only when its text is exact.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import packageJson from '../package.json' with { type: 'json' };
import { findCommand, refusedByCmd, runAgent } from './install/agent-cli.mjs';
import { InstallError, homeOf, shown } from './install/common.mjs';
import { hookOptions, planHook, shellCommand } from './install/hooks.mjs';
import { applyInstructions, blockLines, endMarker, planInstructions, startMarker, withBlock, withoutBlock } from './install/instructions.mjs';
import { clientDatabase } from './autostart.mjs';

// Card H20d: the moved names, re-exported by name so every existing import keeps working.
export { InstallError, blockLines, endMarker, findCommand, homeOf, refusedByCmd, runAgent, startMarker, withBlock, withoutBlock };

export const serverName = 'context-ledger';
export const mcpPath = join(dirname(fileURLToPath(import.meta.url)), 'mcp.mjs');
const defaultPort = '4317';

/**
 * CONTEXT_LEDGER_DB as an absolute path, or undefined when it is unset or empty.
 * `:memory:` (which the server refuses) and control characters are refused.
 */
function databaseFor(env) {
  const value = env.CONTEXT_LEDGER_DB;
  if (!value) return undefined;
  if (value === ':memory:' || /\p{Cc}/u.test(value)) throw new InstallError('Invalid CONTEXT_LEDGER_DB: give the path of the database file.');
  return resolve(value);
}

// The package spec npm hands a bin it runs through npx (npm_config_package) goes into the
// agents' configs: on POSIX as one argument of the command, on Windows inside the cmd /c
// line the agent hands to cmd.exe. Only three kinds are written (P5c review), each in a
// grammar with no space, quote or character cmd.exe treats specially (% ! ^ & | < > ( ) , ; =):
// - a registry package: name or @scope/name, with an optional @version or @tag;
// - a hosted shorthand: github:, gitlab:, bitbucket: or gist: owner/repo, or a bare
//   owner/repo, with an optional #ref;
// - a local path (file:, ./, ../, /, \ or a drive letter, or a relative path ending .tgz),
//   made absolute, since the agent starts in another folder.
// Anything else, git+ssh: and every URL (which can carry credentials) among them, is refused.
// A version is an exact semver (with an optional prerelease and +build) or a lowercase tag
// of two or more characters (latest, next): npm reads name@bundle.tgz or name@.next as a
// local path and name@x as a range, so such a spec is not a registry name here, and no
// spec ending in a tarball suffix is one (P5c review rounds 3 and 4).
const registrySpec = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@(?:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?|[a-z][a-z0-9-]+))?$/u;
const tarSuffix = /\.(?:tgz|tar\.gz|tar)$/iu;
const hostedSpec = /^(?:(?:github|gitlab|bitbucket|gist):)?[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*(?:#[A-Za-z0-9._/-]+)?$/u;
const localSpec = /^(?:file:(?!\/\/)|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/u;
// As npm reads it: a bare name ending .tgz with no slash is a file; dir/pkg.tgz is a GitHub
// shorthand, and a local file in a folder is written ./dir/pkg.tgz (P5c review).
const tarballName = /^[^@/\\:~]+\.t(?:ar\.)?gz$/u;
const safePath = /^[A-Za-z0-9@/\\._:~+-]{1,500}$/u;
export const unsafeSpecLine = 'The npx package spec cannot be written into the agents\' MCP config safely (only a registry name, a host shorthand such as github:owner/repo, or a local path without spaces can). ' +
  'Install the package with npm install --global and run context-ledger install again.';

/** The spec as written to the agents' configs, or undefined when it cannot be written safely. */
export function writableSpec(spec, cwd) {
  if (typeof spec !== 'string' || spec.length > 500) return undefined;
  // A scheme first (a URL, git+ssh:, npm: and the like) is refused before anything else
  // can read it as a path: only the host shorthands, file: and a drive letter pass.
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/u.exec(spec)?.[1];
  if (scheme && !['github', 'gitlab', 'bitbucket', 'gist'].includes(scheme) && !(scheme === 'file' && !spec.startsWith('file://'))
    && !/^[A-Za-z]:[\\/]/u.test(spec)) return undefined;
  // ~ as a whole path part is the home folder to npm (~/x, ./~/x, file:~/x), which this
  // process cannot be sure to see the same way, so such a spec is not written. Inside a
  // name it is an ordinary character: Windows short names such as RUNNER~1 hold one.
  if (/(?:^|[\\/:])~(?:[\\/]|$)/u.test(spec)) return undefined;
  if (localSpec.test(spec) || tarballName.test(spec)) {
    const path = resolve(cwd, spec.startsWith('file:') ? spec.slice('file:'.length) : spec);
    return safePath.test(path) ? path : undefined;
  }
  if ((registrySpec.test(spec) && !tarSuffix.test(spec)) || hostedSpec.test(spec)) return spec;
  return undefined;
}

/**
 * Card P5c: the command an agent runs for the MCP adapter. From a checkout or a global
 * install, node and this file, as before. Run through npx (npm says exec, and the file
 * sits in npm's _npx cache, which npm may clear), npx with the spec it was run from, or,
 * when npm names none, this package's name and version; on Windows through cmd /c, since
 * the agents cannot start the npx.cmd shim themselves. An unsafe spec is an InstallError.
 */
export function mcpServerCommand(env = process.env, { file = mcpPath, platform = process.platform, cwd = process.cwd() } = {}) {
  if (env.npm_command !== 'exec' || !/[\\/]_npx[\\/]/u.test(file)) return ['node', file];
  let spec = env.npm_config_package;
  if (spec === undefined || spec === '') {
    spec = `${packageJson.name}@${packageJson.version}`;
  } else {
    spec = writableSpec(spec, cwd);
    if (spec === undefined) throw new InstallError(unsafeSpecLine);
  }
  const npx = ['npx', '-y', '--package', spec, Object.keys(packageJson.bin)[0], 'mcp'];
  return platform === 'win32' ? ['cmd', '/c', ...npx] : npx;
}

/**
 * Card A10: the session-start hook's command line. It runs the same way as the MCP adapter
 * (node with this package's file, or npx with the same spec, never inside cmd /c: the
 * agents run hooks in a shell), with the port and the database the adapter uses, given as
 * options so the hook reads the same ledger whatever folder the session starts in.
 */
export function sessionStartCommand(env = process.env, { mode = 'install', textless = false, file = mcpPath, platform = process.platform, cwd = process.cwd() } = {}) {
  const server = mcpServerCommand(env, { file, platform, cwd });
  const base = shellCommand(server[0] === 'node'
    ? ['node', join(dirname(server[1]), 'session-start.mjs')]
    : [...(server[0] === 'cmd' ? server.slice(2) : server).slice(0, -1), 'session-start'], platform);
  // Uninstall finds the hook by this base and the shape of its options, so it reads no
  // CONTEXT_LEDGER_DB or PORT, as for the server step (P5b review).
  if (mode !== 'install') return { base };
  const port = env.PORT || defaultPort;
  if (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65535) throw new InstallError('Invalid PORT.');
  const database = databaseFor(env) ?? clientDatabase({});
  return { base, command: `${base} ${hookOptions({ port, database, textless }, platform)}` };
}

/** The two agents, with their CLI, instruction file and MCP commands. */
export function agentTargets(env = process.env, mode = 'install') {
  const home = homeOf(env);
  const port = env.PORT && env.PORT !== defaultPort ? env.PORT : undefined;
  if (port !== undefined && (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65535)) throw new InstallError('Invalid PORT.');
  // Card P5b: the MCP adapter finds the ledger's token next to its database (P1e), so a
  // custom database goes to both servers too, as an absolute path: the agents start the
  // adapter in another folder.
  // Uninstall registers nothing, so it does not read the value (P5b review).
  const database = mode === 'install' ? databaseFor(env) : undefined;
  const pairs = [...(port ? [`PORT=${port}`] : []), ...(database ? [`CONTEXT_LEDGER_DB=${database}`] : [])];
  const server = mcpServerCommand(env);
  return {
    claude: {
      key: 'claude',
      env,
      name: 'Claude Code',
      envName: 'CONTEXT_LEDGER_CLAUDE_BIN',
      bin: env.CONTEXT_LEDGER_CLAUDE_BIN || 'claude',
      instructions: join(home, '.claude', 'CLAUDE.md'),
      // Card A10: user settings, where Claude Code reads hooks.
      hooks: join(home, '.claude', 'settings.json'),
      // No get: `claude mcp get` can start project servers for a health check. `add`
      // itself refuses a name its scope already has.
      // -e takes every value up to the next option, so it must not sit just before the name.
      add: ['mcp', 'add', ...pairs.flatMap(pair => ['-e', pair]), '--scope', 'user', serverName, '--', ...server],
      remove: ['mcp', 'remove', '--scope', 'user', serverName],
      // Claude's own answer for a name its user scope has; any other failure stops install.
      // The whole line, so a longer message that contains it does not count.
      exists: /^(?:Error: )?MCP server "?context-ledger"? already exists in user config\.?$/mu,
    },
    codex: {
      key: 'codex',
      env,
      name: 'Codex',
      envName: 'CONTEXT_LEDGER_CODEX_BIN',
      bin: env.CONTEXT_LEDGER_CODEX_BIN || 'codex',
      // Resolved here once; setupAgents gives Codex the same absolute path.
      instructions: join(env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, '.codex'), 'AGENTS.md'),
      // Card A10: Codex reads user hooks from hooks.json beside its config.
      hooks: join(env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, '.codex'), 'hooks.json'),
      hookNote: 'Codex runs it only once you trust it: run /hooks in Codex and approve it.',
      // Codex adds hook output to its developer context, so its hook names the graph and
      // prints no transcript text (A10 review).
      hookTextless: true,
      codexHome: env.CODEX_HOME ? resolve(env.CODEX_HOME) : undefined,
      // `codex mcp add` replaces an entry of the same name, so install asks first.
      get: ['mcp', 'get', serverName, '--json'],
      add: ['mcp', 'add', serverName, ...pairs.flatMap(pair => ['--env', pair]), '--', ...server],
      remove: ['mcp', 'remove', serverName],
      absent: /^Error: No MCP server named 'context-ledger' found\.$/mu,
    },
  };
}

/**
 * Codex's answer about the server name: present, absent (its own "no such server"
 * answer), or failed. An answer of any other shape is a failure, never "absent".
 */
function probeCodex(target, run) {
  const result = run(target.bin, target.get);
  if (result.missing || result.unsafe) return result;
  if (result.status === 0) {
    try {
      const entry = JSON.parse(result.stdout);
      const transport = entry?.transport;
      const stdio = typeof transport?.command === 'string' && Array.isArray(transport.args);
      const http = transport?.type === 'streamable_http' && typeof transport.url === 'string';
      if (entry?.name === serverName && (stdio || http)) return { present: true };
    } catch {
      // Falls through to the failure below.
    }
    return { failed: true, detail: 'its answer could not be read' };
  }
  if (result.status === 1 && target.absent.test(result.output ?? '')) return { absent: true };
  return { failed: true, detail: result.detail || `exit status ${result.status}` };
}

const failure = result => (result.unsafe ? 'a path holds " or %' : result.detail || `exit status ${result.status}`);
const unsafeLine = 'a path holds " or %, which cmd.exe cannot be given safely; register the server by hand (see README).';
const missingLine = (target, what) => `${shown(target.bin)} was not found, so the server was not ${what}. Install the CLI or set its path in ${target.envName}.`;

/** The MCP server step of install. stop: the instruction file is left as it is. */
function installServer(target, dryRun, run) {
  const command = args => shown([target.bin, ...args].join(' '));
  if (target.key === 'codex') {
    if (target.codexHome && !existsSync(target.codexHome)) {
      return { ok: false, stop: true, line: `CODEX_HOME is set to ${shown(target.codexHome)}, which does not exist; Codex refuses it. Create the folder or unset CODEX_HOME.` };
    }
    const state = probeCodex(target, run);
    if (state.missing) return { ok: false, line: missingLine(target, 'registered') };
    if (state.unsafe) return { ok: false, stop: true, line: unsafeLine };
    if (state.failed) return { ok: false, stop: true, line: `${command(target.get)} failed (${state.detail}).` };
    if (state.present) return { ok: true, line: `${serverName} is already registered; left as it is.` };
    if (dryRun && refusedByCmd(target.bin, target.add, { env: target.env })) return { ok: false, stop: true, line: unsafeLine };
    if (dryRun) return { ok: true, line: `would run ${command(target.add)}` };
  } else if (dryRun) {
    if (!findCommand(target.bin, { env: target.env })) return { ok: false, line: missingLine(target, 'registered') };
    if (refusedByCmd(target.bin, target.add, { env: target.env })) return { ok: false, stop: true, line: unsafeLine };
    return { ok: true, line: `would run ${command(target.add)} (Claude Code refuses it when the name is already registered at user scope)` };
  }
  const result = run(target.bin, target.add);
  if (result.missing) return { ok: false, line: missingLine(target, 'registered') };
  if (result.unsafe) return { ok: false, stop: true, line: unsafeLine };
  if (result.status === 0) return { ok: true, line: `ran ${command(target.add)}` };
  if (target.exists?.test(result.output ?? '')) return { ok: true, line: `${serverName} is already registered; left as it is.` };
  return { ok: false, stop: true, line: `${command(target.add)} failed (${failure(result)}).` };
}

/** Card A10: the session-start hook step. Returns { ok, lines }. */
function setupHook(target, mode, dryRun) {
  let plan;
  try {
    plan = planHook(target, mode, sessionStartCommand(target.env, { mode, textless: target.hookTextless }));
  } catch (error) {
    if (!(error instanceof InstallError)) throw error;
    return { ok: false, lines: [`Session-start hook: ${error.message}`] };
  }
  const note = mode === 'install' && target.hookNote ? [target.hookNote] : [];
  if (plan.note) return { ok: true, lines: [`Session-start hook: ${plan.note}`] };
  if (dryRun) return { ok: true, lines: [`Session-start hook: would ${plan.verb} ${shown(plan.path)}.`] };
  try {
    applyInstructions(plan);
  } catch (error) {
    const why = error instanceof InstallError ? error.message : `cannot write ${shown(plan.path)} (${shown(error.code ?? 'error')}).`;
    return { ok: false, lines: [`Session-start hook: ${why}`] };
  }
  return { ok: true, lines: [`Session-start hook: ${plan.done} ${shown(plan.path)}.`, ...note] };
}

function setupOne(target, mode, dryRun, run, hook = false) {
  const lines = [target.name + (dryRun ? ' (dry run)' : '')];
  const say = text => lines.push('  ' + text);
  let plan;
  try {
    // Check the file first, so a refused file stops this agent before its CLI is called.
    plan = planInstructions(target, mode);
  } catch (error) {
    if (!(error instanceof InstallError)) throw error;
    say(`Nothing changed for ${target.name}: ${error.message}`);
    return { ok: false, lines };
  }
  let ok = true;
  if (mode === 'install') {
    const server = installServer(target, dryRun, run);
    say('MCP server: ' + server.line);
    ok = server.ok;
    if (server.stop) {
      say('Instructions: left as they are, because the server step failed.');
      return { ok: false, lines };
    }
  } else {
    const where = target.codexHome ? ` with CODEX_HOME set to ${shown(target.codexHome)}` : '';
    say(`MCP server: not removed by this command. If install registered it, remove it${where} with: ${shown([target.bin, ...target.remove].join(' '))}`);
  }
  if (plan.note) {
    say('Instructions: ' + plan.note);
  } else if (dryRun) {
    say(`Instructions: would ${plan.verb} ${shown(plan.path)}.`);
  } else {
    try {
      applyInstructions(plan);
      say(`Instructions: ${plan.done} ${shown(plan.path)}.`);
    } catch (error) {
      ok = false;
      const why = error instanceof InstallError ? error.message : `cannot write ${shown(plan.path)} (${shown(error.code ?? 'error')}).`;
      say(`Instructions: ${why}`);
    }
  }
  if (hook || mode === 'uninstall') {
    const step = setupHook(target, mode, dryRun);
    ok &&= step.ok;
    step.lines.forEach(say);
  } else {
    say('Session-start hook: not added. To have each session start with a briefing of its project, run install again with --hook.');
  }
  return { ok, lines };
}

/**
 * Install or uninstall for the chosen agents. Returns { ok, lines, sections }: the printed
 * report, and the same lines grouped per agent with that agent's own ok. `run` replaces runAgent in tests.
 */
export function setupAgents({ mode, agents = ['claude', 'codex'], dryRun = false, hook = false, env = process.env, run }) {
  const targets = agentTargets(env, mode);
  // A relative CODEX_HOME means the same folder to Codex as to the instruction step.
  const childEnv = env.CODEX_HOME ? { ...env, CODEX_HOME: resolve(env.CODEX_HOME) } : env;
  const runner = run ?? ((bin, args) => runAgent(bin, args, { env: childEnv }));
  const lines = [];
  // Card U9: one entry per agent, { ok, lines }, so a terminal can mark each agent's result.
  const sections = [];
  let ok = true;
  for (const key of agents) {
    const result = setupOne(targets[key], mode, dryRun, runner, hook);
    ok &&= result.ok;
    lines.push(...result.lines);
    sections.push({ ok: result.ok, lines: result.lines });
  }
  return { ok, lines, sections };
}
