// Card H20e: what the CLI commands that call the running ledger share, moved from cli.mjs
// without edits: the port, the token sentences and the server-message filter. Card H27:
// also how long a command waits for the ledger (longer than the ledger waits for a lock).
export { clientDeadlineMs } from '../lock-wait.mjs';

// Fixed sentences: they never name the token or the file's path.
export const noToken = 'Cannot read the Context Ledger access token. Start the ledger with npm start, and run this with the same PORT and CONTEXT_LEDGER_DB as the ledger.';
export const exposedToken = 'The Context Ledger access token file can be read by other users, so it was not used. Restart the ledger to write a private one.';
export const refusedToken = 'Context Ledger refused the access token. Check that PORT and CONTEXT_LEDGER_DB match the running ledger.';
export const tokenForOtherPort = other => `The Context Ledger access token is for the ledger on port ${other}, so it was not sent. Set PORT to ${other}, or use the CONTEXT_LEDGER_DB of the ledger on this port.`;

export function ledgerPort() {
  const port = Number(process.env.PORT ?? 4317);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
  return port;
}

// A server message is shown only when it is short, fixed-looking text.
export function serverProblem(problem) {
  if (typeof problem?.error === 'string' && problem.error.length <= 160 && !/\p{C}/u.test(problem.error)) return problem.error;
}
