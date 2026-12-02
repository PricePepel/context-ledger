// Card H20d: finding and running an agent's CLI, moved out of src/install.mjs without edits.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { homeOf, shown } from './common.mjs';

const commandTimeoutMs = 60_000;

/**
 * The full path of a command, found the way a shell would (PATH, and PATHEXT on
 * Windows), or null. A name with a directory in it is taken as a path. cmd.exe gives a
 * missing command the same exit status as a failing one, so it is looked up here.
 */
export function findCommand(bin, { platform = process.platform, env = process.env } = {}) {
  const windows = platform === 'win32';
  const separator = windows ? ';' : ':';
  // npm puts an extensionless sh script beside claude.cmd, which Windows cannot run, so
  // a bare name is tried only with the PATHEXT extensions.
  const pathExt = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => ext.toLowerCase());
  const extensions = !windows || pathExt.includes(extname(bin).toLowerCase()) ? [''] : pathExt;
  const hasDirectory = windows ? /[\\/]/u.test(bin) : bin.includes('/');
  const directories = hasDirectory ? [''] : (env.PATH ?? env.Path ?? '').split(separator).filter(Boolean);
  for (const directory of directories) {
    for (const extension of extensions) {
      // Absolute, because the CLI then runs from the home folder.
      const candidate = resolve(directory ? join(directory, bin + extension) : bin + extension);
      if (isExecutableFile(candidate, windows)) return candidate;
    }
  }
  return null;
}

function isExecutableFile(path, windows) {
  try {
    if (!statSync(path).isFile()) return false;
    if (!windows) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const throughCmd = (path, platform) => platform === 'win32' && /\.(?:cmd|bat)$/iu.test(path);
const unsafeForCmd = (path, args) => [path, ...args].some(arg => /["%\r\n]/u.test(arg));

/**
 * True when runAgent would refuse these arguments: the CLI is a Windows .cmd or .bat
 * shim and an argument holds a quote, a percent sign or a line break. A dry run uses it
 * to report the same refusal as the real run (P5b review: a database path with %).
 */
export function refusedByCmd(bin, args, { platform = process.platform, env = process.env } = {}) {
  const path = findCommand(bin, { platform, env });
  return Boolean(path) && throughCmd(path, platform) && unsafeForCmd(path, args);
}

/**
 * Run an agent CLI from the home folder, so no project's MCP configuration applies. On
 * Windows the CLIs are usually .cmd shims, which only cmd.exe can run: each argument is
 * double-quoted on one cmd.exe line, with delayed expansion off so ! stays literal. An
 * argument with a quote, a percent sign or a line break could escape that quoting, so
 * it is refused. On POSIX the CLI is run directly, with no shell.
 * Returns { status, stdout, output, detail } or { missing: true } or { unsafe: true }.
 */
export function runAgent(bin, args, { platform = process.platform, env = process.env, cwd = homeOf(env, platform) } = {}) {
  const path = findCommand(bin, { platform, env });
  if (!path) return { missing: true };
  const options = { encoding: 'utf8', env, cwd, timeout: commandTimeoutMs, windowsHide: true };
  let result;
  if (throughCmd(path, platform)) {
    if (unsafeForCmd(path, args)) return { unsafe: true };
    const line = [path, ...args].map(arg => `"${arg}"`).join(' ');
    // /s takes the outer quotes off and leaves the line as written.
    result = spawnSync(env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true });
  } else {
    result = spawnSync(path, args, options);
  }
  if (result.error) return { status: null, stdout: '', output: '', detail: shown(result.error.code ?? 'failed') };
  const stdout = result.stdout ?? '';
  const output = `${stdout}\n${result.stderr ?? ''}`;
  return { status: result.status, stdout, output, detail: firstLine(result.stderr || stdout) };
}

const firstLine = text => shown(String(text ?? '').trim().split(/\r?\n/u)[0] ?? '').slice(0, 200);
