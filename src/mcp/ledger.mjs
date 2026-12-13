// The HTTP client to the running ledger on loopback. Errors are fixed texts or the
// ledger's own short, single-line messages. Every request carries the ledger's access
// token, read from its file on each call because the ledger makes a new one per start.
import { autostartEnabled, refused, retryUntilAnswered, startLedger } from '../autostart.mjs';
import { clientToken } from '../token.mjs';
import { ToolError } from './common.mjs';

// Card A10: how long a call waits for a ledger this process started. On Windows the
// server's token write goes through PowerShell, which can take several seconds.
export const autostartWaitMs = 30_000;
// Calls that find the port closed at the same time share one start. Once that ledger
// has exited (stopped by hand, or it lost the port), the next refused call starts another.
let started;
function startOnce() {
  if (!started?.running()) started = { ...startLedger(port), announced: false };
  return started;
}
// A started process that exits this soon lost the port to a ledger another client
// started at the same moment, so it is not the one that answered.
const settleMs = 300;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function ledgerPort() {
  const port = Number(process.env.PORT ?? 4317);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

export const port = ledgerPort();
if (port === undefined) {
  console.error('Invalid PORT.');
  process.exit(1);
}
export const origin = `http://127.0.0.1:${port}`;

export function validLedgerMessage(message) {
  // Zl/Zp are line breaks to many readers; a message with one is not passed through.
  return typeof message === 'string' && message.length > 0 && message.length <= 200 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(message);
}

// Fixed sentences: they never name the token or the file's path.
export const noToken = 'Cannot read the Context Ledger access token. Start the ledger with npm start, and give this MCP server the same PORT and CONTEXT_LEDGER_DB as the ledger (an absolute path).';
export const exposedToken = 'The Context Ledger access token file can be read by other users, so it was not used. Restart the ledger to write a private one.';
export const refusedToken = 'Context Ledger refused the access token. Check that PORT and CONTEXT_LEDGER_DB match the running ledger.';
export const tokenForOtherPort = other => `The Context Ledger access token is for the ledger on port ${other}, so it was not sent. Set PORT to ${other} for this MCP server, or give it the CONTEXT_LEDGER_DB of the ledger on this port.`;

// autostart: false makes one plain attempt: no start, and no wait for a ledger that is
// starting (for a status check that must not start a ledger nobody asked for, card A5).
export async function ledger(path, { body, notFound, timeoutMs = 5000, startWaitMs = autostartWaitMs, autostart = true } = {}) {
  // The token is read again on every attempt: a ledger started below writes a new one.
  let token;
  let otherPort;
  const attempt = async (limitMs = timeoutMs) => {
    // The token goes only to the port its file names. Without it the request still goes
    // out, so a ledger that is not running gives the "Cannot reach" message.
    ({ token, otherPort } = await clientToken(port).then(record => {
      // A token file others can read is not used, and nothing is sent.
      if (record.exposed) throw new ToolError(exposedToken);
      return record;
    }));
    const init = { redirect: 'error', signal: AbortSignal.timeout(Math.min(timeoutMs, limitMs)), headers: {} };
    if (token !== undefined) init.headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.headers.Origin = origin;
      init.body = body;
    }
    return fetch(origin + path, init);
  };
  let response;
  let waited = false;
  try {
    try {
      response = await attempt();
    } catch (error) {
      // Card A10: nothing listens on the port, so start the ledger and wait for it.
      if (!autostart || !refused(error) || !autostartEnabled()) throw error;
      const start = startOnce();
      waited = true;
      response = await retryUntilAnswered(attempt, { waitMs: startWaitMs, retryStatuses: [503, 401] });
      // Named only once it answers, and only while it is still the process listening.
      if (![503, 401].includes(response.status) && !start.announced) {
        await pause(settleMs);
        if (start.running() && !start.announced) {
          start.announced = true;
          console.error(`Context Ledger was not running on port ${port}; started it (process ${start.pid}).`);
        }
      }
    }
    // A ledger that is starting (another client started it) answers 503 until its token
    // is written: wait for it as for one started here.
    if (response.status === 503 && !waited && autostart) {
      await response.body?.cancel().catch(() => {});
      response = await retryUntilAnswered(attempt, { waitMs: startWaitMs });
    }
  } catch (error) {
    if (error instanceof ToolError) throw error;
    // A timed-out publish may still have been stored; an exact retry returns the same ID.
    if (error?.name === 'TimeoutError') {
      throw new ToolError(`Context Ledger did not answer within ${timeoutMs / 1000} seconds. Retrying a publish is safe: an identical publish returns the same ID.`);
    }
    if (refused(error)) {
      throw new ToolError(autostart && autostartEnabled()
        ? `Cannot reach Context Ledger on port ${port}. It was started but did not answer within ${startWaitMs / 1000} seconds; run context-ledger start to see why.`
        : `Cannot reach Context Ledger on port ${port}. Start it with npm start (automatic start is off: CONTEXT_LEDGER_AUTOSTART=0).`);
    }
    throw new ToolError(`Context Ledger request to port ${port} failed (for example, a redirect, which is refused).`);
  }
  if (response.status === 401) {
    await response.body?.cancel().catch(() => {});
    throw new ToolError(token !== undefined ? refusedToken : otherPort !== undefined ? tokenForOtherPort(otherPort) : noToken);
  }
  if (response.status === 404 && notFound) {
    await response.body?.cancel().catch(() => {});
    throw new ToolError(notFound);
  }
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) {
      const problem = await response.json().catch(() => null);
      if (validLedgerMessage(problem?.error)) throw new ToolError(problem.error);
    } else {
      await response.body?.cancel().catch(() => {});
    }
    throw new ToolError(`Context Ledger returned HTTP ${response.status}.`);
  }
  try {
    return await response.json();
  } catch {
    throw new ToolError('Context Ledger returned an unreadable response.');
  }
}

/** GET a list page. The ledger's cursor error becomes a fixed one that names no value. */
export async function listPage(path, notFound) {
  try {
    return await ledger(path, { notFound });
  } catch (error) {
    if (error instanceof ToolError && error.message === 'Unknown cursor.') {
      throw new ToolError('after does not name a listed item; call again without after.');
    }
    throw error;
  }
}

export const olderLedger = 'Context Ledger is running an older version without paging. Restart it with npm start.';
