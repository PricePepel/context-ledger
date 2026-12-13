// Card H20g: the request table, put together from one module per route area.
// Host, URL and token checks run in src/server.mjs before this table; each write checks
// its Origin, in readJson or, for the bodiless DELETE, in requireSameOrigin, except
// POST /api/login, which reads no body and answers only the bearer token. Only the
// static files (the sign-in page among them) and POST /api/session are open without the
// token or a browser session.
//
// Entries match on the method and the exact path or the anchored pattern, in order.
// A request that matches none is a 404 whatever its method (there is no 405). Each
// entry is an exact path or a pattern of literal parts and 64-hex IDs, and no entry
// matches another's sample request (tests/server/route-table.test.mjs), so the order
// of the areas does not change an answer.
import { readJson } from './http.mjs';
import { artifactsRoutes } from './routes/artifacts.mjs';
import { codeReviewRoutes } from './routes/code-review.mjs';
import { graphsRoutes } from './routes/graphs.mjs';
import { latentRoutes } from './routes/latent.mjs';
import { roomsRoutes } from './routes/rooms.mjs';
import { sessionRoutes } from './routes/session.mjs';
import { sessionsRoutes } from './routes/sessions.mjs';
import { staticRoutes } from './routes/static.mjs';
import { statusRoutes } from './routes/status.mjs';
import { swarmRoutes } from './routes/swarm.mjs';

/** Every route, given the store and the swarm made at start-up. */
export function routeTable({ store, swarm }) {
  return [
    ...staticRoutes(),
    ...sessionRoutes(),
    ...sessionsRoutes({ store }),
    ...artifactsRoutes({ store }),
    ...graphsRoutes({ store }),
    ...latentRoutes(),
    ...swarmRoutes({ swarm }),
    // Card E3: what is connected, for `context-ledger doctor` and card E4's page.
    ...statusRoutes(),
    ...roomsRoutes({ store }),
    // Card CR1: code-review threads, read and written by agents with the token.
    ...codeReviewRoutes(store, readJson),
  ];
}

/** The captured groups when the route matches this path, otherwise null. */
export function matchRoute(route, pathname) {
  if (route.path !== undefined) return route.path === pathname ? [] : null;
  return route.pattern.exec(pathname)?.slice(1) ?? null;
}
