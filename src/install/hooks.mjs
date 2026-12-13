// Card A10: the SessionStart hook that `ledger install` adds for Claude Code
// (~/.claude/settings.json) and Codex ($CODEX_HOME/hooks.json). Both agents read the same
// shape: hooks.SessionStart is a list of groups, each with a matcher and a list of command
// handlers; a handler's stdout is added to the session as context. The hook runs
// `context-ledger session-start`, which prints a briefing of the working folder's project
// or nothing. Install adds one group; uninstall removes only a handler whose command is
// exactly the one install writes, so a person's own hooks are never touched.
import { InstallError, shown } from './common.mjs';
import { readFileText } from './instructions.mjs';

export const hookMatcher = 'startup|resume|clear|compact';
export const hookTimeoutSeconds = 45;
const unsafeInQuotes = /["$`%\\\p{Cc}]/u;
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

/** A hook file's settings: {} for a missing or empty file, else its JSON object, or an InstallError. */
function parseSettings(text, path) {
  if (!text.trim()) return {};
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
// The options install writes after the base, in its quoting.
const optionsShape = /^ --port [1-9]\d{0,4} --db (?:[A-Za-z0-9_.:/=+-]+|"[^"$`%\\\p{Cc}]+")$/u;
/**
 * A handler install wrote: a command that is the base followed by exactly the --port and
 * --db options install writes. Any other handler is the person's own and is never changed.
 */
const isOurs = base => handler => handler !== null && typeof handler === 'object' && handler.type === 'command'
  && typeof handler.command === 'string' && handler.command.startsWith(base) && optionsShape.test(handler.command.slice(base.length));

/** The settings written back: two-space JSON, with the file's own line endings and a final line break. */
function serialize(settings, before) {
  const text = JSON.stringify(settings, null, 2) + '\n';
  return before.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text;
}

/**
 * Plan the hook file change for one agent, in the shape applyInstructions writes, or
 * throw an InstallError before anything changes. target.hooks is the file; base is the
 * command without its options, and command (install only) the whole command line. A
 * handler install wrote for another port or database is updated in place.
 */
export function planHook(target, mode, { base, command }) {
  const path = target.hooks;
  const file = readFileText(path);
  const before = file?.text ?? '';
  const settings = parseSettings(before, path);
  const groups = settings.hooks?.SessionStart ?? [];
  const ours = isOurs(base);
  const present = groups.some(group => handlers(group).some(ours));
  if (mode === 'install') {
    if (groups.some(group => handlers(group).some(handler => ours(handler) && handler.command === command))) {
      return { note: `${shown(path)} already has it.` };
    }
    if (present) {
      settings.hooks.SessionStart = groups.map(group => (handlers(group).some(ours)
        ? { ...group, hooks: handlers(group).map(handler => (ours(handler) ? { ...handler, command } : handler)) }
        : group));
      return { path, file, text: serialize(settings, before), verb: 'update it in', done: 'updated it in' };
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
