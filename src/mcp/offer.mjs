// Card A5: which latent tools tools/list offers. latent_read and latent_transfer are listed
// while the latent runtime answers, as the ledger sees it (GET /api/latent/status: the
// ledger reads LATENT_URL, this process does not); latent_team only when
// CONTEXT_LEDGER_LATENT_TEAM=1 is also set here. The status is read again on each
// tools/list and, for a handshake-era client, every poll interval, so a runtime that starts
// after this process is noticed and announced with notifications/tools/list_changed.
import { ledger } from './ledger.mjs';

export const latentNames = new Set(['latent_read', 'latent_transfer', 'latent_team']);
export const defaultPollMs = 30_000;

/** CONTEXT_LEDGER_LATENT_POLL_MS: an integer of at least 100, otherwise the default. */
export function pollInterval(env = process.env) {
  const value = env.CONTEXT_LEDGER_LATENT_POLL_MS;
  if (typeof value !== 'string' || !/^\d{1,9}$/u.test(value)) return defaultPollMs;
  const milliseconds = Number(value);
  return milliseconds >= 100 ? milliseconds : defaultPollMs;
}

/** The team flag is on only for the exact value 1. */
export const teamFlag = (env = process.env) => env.CONTEXT_LEDGER_LATENT_TEAM === '1';

/** True while the ledger says its latent runtime answers; false for any failure. */
export async function ledgerRuntimeRunning() {
  try {
    // autostart: false (card A10): a status read never starts a ledger nobody asked for.
    const data = await ledger('/api/latent/status', { timeoutMs: 1500, autostart: false });
    return data?.runtime === 'running';
  } catch {
    return false;
  }
}

// A hidden latent tool called by name: without a runtime it still runs, and the ledger's
// own answer says so (latent_read and latent_transfer return the file text, latent_team
// says the runtime is not running). Only latent_team without the flag is refused here.
export const teamOff = 'latent_team is off. Set CONTEXT_LEDGER_LATENT_TEAM=1 in this MCP server\'s environment and restart it to offer it.';

export function createOffer({ status = ledgerRuntimeRunning, team = teamFlag() } = {}) {
  let running; // The last status read; undefined until the first read.
  let pending;

  /** Read the status once for every caller waiting now. Resolves to { running, changed }. */
  function refresh() {
    pending ??= (async () => {
      let now;
      try {
        now = (await status()) === true;
      } catch {
        now = false;
      }
      const changed = running !== undefined && running !== now;
      running = now;
      pending = undefined;
      return { running: now, changed };
    })();
    return pending;
  }

  /** Whether a tool is listed at this runtime status. */
  const listed = (name, runtime) => !latentNames.has(name) || (runtime && (name !== 'latent_team' || team));

  let timer;
  return {
    refresh,
    /** Read the status now; the names offered at it, from `names` in their order. */
    async offered(names) {
      const { running: runtime } = await refresh();
      return names.filter(name => listed(name, runtime));
    },
    /** The refusal for a call by name that is never served here, or undefined. */
    refusal: name => (name === 'latent_team' && !team ? teamOff : undefined),
    /** Poll every `intervalMs` and call onChange once per change. Started once; never keeps the process alive. */
    watch(onChange, intervalMs) {
      if (timer) return;
      let busy = false;
      timer = setInterval(async () => {
        if (busy) return;
        busy = true;
        try {
          if ((await refresh()).changed) onChange();
        } catch {
          // A guard only: refresh() never rejects and a broken stdout is handled in protocol.mjs.
        } finally {
          busy = false;
        }
      }, intervalMs);
      timer.unref();
    },
  };
}
