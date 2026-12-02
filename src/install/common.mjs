// Card H20d: what the install modules share, moved out of src/install.mjs without edits.
import { homedir } from 'node:os';
import { inlineText } from '../text.mjs';

export class InstallError extends Error {}

export const shown = value => inlineText(String(value));

/**
 * The home folder as the given environment names it, the way os.homedir() reads it, so
 * an environment passed in (a test's fake home) is never mixed with the real one.
 */
export function homeOf(env = process.env, platform = process.platform) {
  const named = platform === 'win32' ? env.USERPROFILE : env.HOME;
  return named || (env === process.env ? homedir() : (() => { throw new InstallError('No home folder in this environment.'); })());
}
