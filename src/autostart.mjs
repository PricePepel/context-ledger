// Card A10: when a client (the MCP adapter or the session-start hook) finds nothing
// listening on its port, it starts the ledger server itself, instead of failing with
// "Cannot reach Context Ledger". The server gets the client's PORT and the database the
// client reads its token beside, as an absolute path, so it writes its token file where
// the client looks. It runs detached, with no shell and its output ignored, and keeps
// running after the client exits: one ledger serves every agent on the machine.
// CONTEXT_LEDGER_AUTOSTART=0 turns this off.
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDatabase } from './token.mjs';

const serverPath = fileURLToPath(new URL('./server.mjs', import.meta.url));
const packageRoot = dirname(dirname(serverPath));

/** The database a client reads its token beside (token.mjs clientTokenFile), as an absolute path. */
export const clientDatabase = (env = process.env) => resolve(env.CONTEXT_LEDGER_DB ?? defaultDatabase);

/** False when CONTEXT_LEDGER_AUTOSTART is 0, or the database is one the server refuses. */
export function autostartEnabled(env = process.env) {
  return env.CONTEXT_LEDGER_AUTOSTART !== '0' && env.CONTEXT_LEDGER_DB !== ':memory:';
}

/**
 * Start the server on this port, detached. Returns { pid, running() }: running() turns
 * false once the process has exited (for example it lost the port to another ledger
 * started at the same moment) or could not be started.
 */
export function startLedger(port, env = process.env) {
  const child = spawn(process.execPath, [serverPath], {
    cwd: packageRoot,
    env: { ...env, PORT: String(port), CONTEXT_LEDGER_DB: clientDatabase(env) },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  let ended = child.pid === undefined;
  // A spawn failure (a missing node binary) is reported as an event; it must not crash the client.
  child.on('error', () => { ended = true; });
  child.on('exit', () => { ended = true; });
  child.unref();
  return { pid: child.pid, running: () => !ended && child.exitCode === null && child.signalCode === null };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Try a request until it is answered. attempt(remainingMs) returns a fetch Response or
 * throws, and must give up within remainingMs, so the whole wait stays within waitMs. A
 * refused connection, or a 503 (the server is up but its token is not written yet), is
 * tried again every 250 ms until waitMs has passed. Neither reaches a route, so a retried
 * write is not applied twice. Returns the last response or throws the last error.
 * retryStatuses names the statuses tried again (a client that started the ledger also
 * retries 401: it can read the token file a moment before the new token is in it, or
 * read the dead token a killed ledger left behind).
 */
export async function retryUntilAnswered(attempt, { waitMs, intervalMs = 250, retryStatuses = [503] } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    let response;
    try {
      response = await attempt(Math.max(1, deadline - Date.now()));
    } catch (error) {
      if (!refused(error) || Date.now() + intervalMs >= deadline) throw error;
      await pause(intervalMs);
      continue;
    }
    if (!retryStatuses.includes(response.status) || Date.now() + intervalMs >= deadline) return response;
    await response.body?.cancel().catch(() => {});
    await pause(intervalMs);
  }
}

/** True for the error fetch gives when nothing listens on the port. */
export const refused = error => error?.cause?.code === 'ECONNREFUSED';
