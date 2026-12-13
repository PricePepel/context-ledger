// Card E3: GET /api/status, what is connected, for `context-ledger doctor` and card E4's
// page. It sits behind the same Host and token-or-session checks as every other route
// (they run before the route table), and only reads: files and loopback probes.
import { collectStatus, statusVersion } from '../../status.mjs';
import { auth } from '../state.mjs';

/**
 * The status routes. `env` is read on each request, as LATENT_URL is elsewhere; `isBearer`
 * tells a token from a browser session (the live auth from state.mjs; tests pass their own).
 */
export function statusRoutes({ env = process.env, fetchImpl = fetch, isBearer = request => auth.bearer(request) } = {}) {
  return [
    { method: 'GET', path: '/api/status', handler: async ({ request }) => {
      // The listening port itself: a URL drops a default port such as 80 (review round 2).
      const port = request.socket.localPort;
      const via = isBearer(request) ? 'token' : 'browser';
      return { version: statusVersion, server: { state: 'ok', port, via }, ...await collectStatus({ env, fetchImpl }) };
    } },
  ];
}
