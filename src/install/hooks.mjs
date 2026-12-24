// Card A10: the SessionStart hook that `ledger install` adds for Claude Code
// (~/.claude/settings.json) and Codex ($CODEX_HOME/hooks.json). Both agents read the same
// shape: hooks.SessionStart is a list of groups, each with a matcher and a list of command
// handlers; a handler's stdout is added to the session as context. The hook runs
// `context-ledger session-start`, which prints a briefing of the working folder's project
// or nothing. Install adds one group, and leaves a hook it wrote before as it is (as it
// leaves the MCP registration); uninstall removes only a handler whose command install
// could have written, exactly, so a person's own hooks are never touched.
import { InstallError, shown } from './common.mjs';
import { readFileText } from './instructions.mjs';

export const hookMatcher = 'startup|resume|clear|compact';
export const hookTimeoutSeconds = 45;
// PowerShell also reads the typographic double quotes U+201C to U+201E as quotes (review).
const unsafeInQuotes = /["\u{201C}-\u{201E}$`%\\\p{Cc}]/u;
const plainWord = /^[A-Za-z0-9_.:/=+-]+$/u;

/**
 * One command line from its arguments, readable alike by the shells the agents run hooks
 * in (sh or bash, Git Bash on Windows, cmd.exe and PowerShell). Windows paths are written
 * with forward slashes, which node and npx accept. An argument that is not a plain word is
 * double-quoted; one holding a character any of those shells would read differently inside
 * double quotes (" $ ` % or a control character, or a backslash outside Windows) is
 * refused with an InstallError. ! is kept: hooks run in non-interactive shells, where bash
 * does no history expansion, and cmd.exe expands it only with delayed expansion on.
 */
export function shellCommand(args, platform = process.platform) {
  return args.map(arg => {
    const value = platform === 'win32' ? String(arg).replaceAll('\\', '/') : String(arg);
    if (unsafeInQuotes.test(value) || value === '') {
      throw new InstallError(`The session-start hook cannot be written safely: ${shown(value)} holds a character a shell would change. Add the hook by hand (see README).`);
    }
    return plainWord.test(value) ? value : `"${value}"`;
  }).join(' ');
}

/** A hook file's settings: {} for a missing file, else its JSON object, or an InstallError. */
function parseSettings(text, path) {
  if (text === undefined) return {};
  // An empty file is not JSON either, and may be one the person is writing (review).
  if (!text.trim()) throw new InstallError(`${shown(path)} is empty, which is not valid JSON; nothing was changed in it.`);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new InstallError(`${shown(path)} is not valid JSON; nothing was changed in it.`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new InstallError(`${shown(path)} does not hold a JSON object; nothing was changed in it.`);
  }
  if (value.hooks !== undefined && (value.hooks === null || typeof value.hooks !== 'object' || Array.isArray(value.hooks))) {
    throw new InstallError(`hooks in ${shown(path)} is not an object; nothing was changed in it.`);
  }
  if (value.hooks?.SessionStart !== undefined && !Array.isArray(value.hooks.SessionStart)) {
    throw new InstallError(`hooks.SessionStart in ${shown(path)} is not a list; nothing was changed in it.`);
  }
  return value;
}

const handlers = group => (group !== null && typeof group === 'object' && Array.isArray(group.hooks) ? group.hooks : []);
/** The options install writes after the base: --port, --db and, for Codex, --no-text. */
export function hookOptions({ port, database, textless = false }, platform = process.platform) {
  return shellCommand(['--port', port, '--db', database, ...(textless ? ['--no-text'] : [])], platform);
}
const optionsParts = /^ --port ([1-9]\d{0,4}) --db ("[^"]+"|\S+)( --no-text)?$/u;
/**
 * A handler install wrote: the base followed by options that hookOptions writes, exactly,
 * for a valid port and some database (review: a port install refuses, or quoting install
 * would not use, makes it the person's own). Any other handler is never changed.
 */
const isOurs = (base, platform) => handler => {
  if (handler === null || typeof handler !== 'object' || handler.type !== 'command' || typeof handler.command !== 'string') return false;
  if (!handler.command.startsWith(base)) return false;
  const options = handler.command.slice(base.length);
  const parts = optionsParts.exec(options);
  if (!parts || Number(parts[1]) > 65535) return false;
  const database = parts[2].startsWith('"') ? parts[2].slice(1, -1) : parts[2];
  try {
    return ` ${hookOptions({ port: parts[1], database, textless: Boolean(parts[3]) }, platform)}` === options;
  } catch {
    return false;
  }
};

/** The settings written back: two-space JSON, with the file's own line endings and a final line break. */
function serialize(settings, before) {
  const text = JSON.stringify(settings, null, 2) + '\n';
  return before.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text;
}

/**
 * Plan the hook file change for one agent, in the shape applyInstructions writes, or
 * throw an InstallError before anything changes. target.hooks is the file; base is the
 * command without its options, and command (install only) the whole command line. A hook
 * install wrote before, for any port or database, is kept as it is, as the MCP
 * registration is (review: changing only the hook would point it at another ledger).
 */
export function planHook(target, mode, { base, command }, platform = process.platform) {
  const path = target.hooks;
  const file = readFileText(path);
  const before = file?.text ?? '';
  const settings = parseSettings(file?.text, path);
  const groups = settings.hooks?.SessionStart ?? [];
  const ours = isOurs(base, platform);
  const present = groups.some(group => handlers(group).some(ours));
  if (mode === 'install') {
    if (groups.some(group => handlers(group).some(handler => ours(handler) && handler.command === command))) {
      return { note: `${shown(path)} already has it.` };
    }
    if (present) {
      return { note: `${shown(path)} has the hook from an earlier install, kept as it is, like the MCP server. After changing PORT or CONTEXT_LEDGER_DB, run uninstall, remove the server and install again.` };
    }
    settings.hooks = { ...(settings.hooks ?? {}), SessionStart: [...groups, {
      matcher: hookMatcher,
      hooks: [{ type: 'command', command, timeout: hookTimeoutSeconds }],
    }] };
    return { path, file, text: serialize(settings, before), verb: file ? 'add it to' : 'create', done: file ? 'added it to' : 'created' };
  }
  if (!present) return { note: `${shown(path)} has no hook that install wrote.` };
  const kept = groups.flatMap(group => {
    const own = handlers(group);
    if (!own.some(ours)) return [group];
    const rest = own.filter(handler => !ours(handler));
    return rest.length ? [{ ...group, hooks: rest }] : [];
  });
  if (kept.length) {
    settings.hooks.SessionStart = kept;
  } else {
    delete settings.hooks.SessionStart;
    if (!Object.keys(settings.hooks).length) delete settings.hooks;
  }
  return { path, file, text: serialize(settings, before), verb: 'remove it from', done: 'removed it from' };
}
