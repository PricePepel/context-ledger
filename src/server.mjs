import { createServer } from 'node:http';
import { GraphInputError } from './graph.mjs';
import { LatentError } from './latent.mjs';
import { HttpError, json, sent } from './server/http.mjs';
import { matchRoute, routeTable } from './server/routes.mjs';
import { auth, setAuth, setTokenIdentity } from './server/state.mjs';
import { createSwarm } from './swarm.mjs';
import { staticFiles } from './static-files.mjs';
import { ConflictError, InputError, openStore, serverBusyTimeoutMs } from './store.mjs';
import { codeLifetimeMs, createAuth, newToken, sessionHeader, removeTokenFile, tokenFileFor, writeTokenFile } from './token.mjs';
import { installedCommand, listenFailure, loginCommand, printWelcome, startLines } from './welcome.mjs';

const port = Number(process.env.PORT ?? 4317);
// Card U14: a port that is not one, or is taken or refused, is one line, not a stack trace.
const refused = error => {
  console.error(listenFailure({ code: error.code, port, installed: installedCommand(process.argv[1]) }));
  process.exit(1);
};
if (!Number.isInteger(port) || port < 0 || port > 65535) refused({ code: 'ERR_SOCKET_BAD_PORT' });
const database = process.env.CONTEXT_LEDGER_DB ?? '.context-ledger/ledger.sqlite';
const store = openStore(database, { waitMs: serverBusyTimeoutMs });
// Card S1: SWARM_URLS names local model servers; a bad value stops the start, like a bad database.
let swarm;
try {
  swarm = createSwarm();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

// A fresh API token at each start, in a file next to the database named for the port
// (ADR-10; <database>.<port>.token), written only once the port is ours: a second
// server that cannot listen never replaces the first one's token, and a server on
// another port writes its own file. Only the CLI and the MCP adapter read the file; the
// browser signs in with a one-time code. Requests before the file is written get 503.
const tokenFailure = 'Cannot write the access token file next to the database. Set CONTEXT_LEDGER_DB to a file in a folder you own.';
if (database === ':memory:') {
  console.error(tokenFailure);
  process.exit(1);
}
let tokenFile;
// Card H20g: auth and the token file's identity live in src/server/state.mjs, so the
// route modules see them once they are set.
const signInHelp = `Sign in first: run ${loginCommand(installedCommand(process.argv[1]))} and open the link it prints.`; // Card E1: the running copy's command

// Card H20g: the request table is put together in src/server/routes.mjs.
const routes = routeTable({ store, swarm });

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    const localPort = server.address().port;
    const host = request.headers.host;
    if (host !== `127.0.0.1:${localPort}` && host !== `localhost:${localPort}`) {
      throw new HttpError(403, 'Unrecognized local host.');
    }
    if (!request.url?.startsWith('/') || request.url.startsWith('//')) {
      throw new HttpError(400, 'Invalid request URL.');
    }
    const origin = `http://${host}`;
    const url = new URL(request.url, origin);
    if (!auth) throw new HttpError(503, 'Context Ledger is starting.');
    // P1f review: a browser session belongs to the origin http://127.0.0.1:<port> only.
    // The name localhost may reach ::1, where another program can take this port and
    // serve pages of the same origin, which could read a session stored there. So under
    // localhost no session is issued and a session header counts for nothing; the bearer
    // token, which no page holds, still works.
    if (host !== `127.0.0.1:${localPort}`) {
      delete request.headers[sessionHeader];
      if (request.method === 'POST' && url.pathname === '/api/session') throw new HttpError(403, `Sign in at http://127.0.0.1:${localPort}, not localhost.`);
    }
    const open = staticFiles.has(url.pathname) || (request.method === 'POST' && url.pathname === '/api/session');
    if (!open) {
      if (!auth.allowed(request)) {
        response.setHeader('WWW-Authenticate', 'Bearer realm="Context Ledger"');
        throw new HttpError(401, signInHelp);
      }
    }

    for (const route of routes) {
      if (route.method !== request.method) continue;
      const params = matchRoute(route, url.pathname);
      if (!params) continue;
      const body = await route.handler({ request, response, url, origin, params });
      if (body === undefined) continue;
      if (body !== sent) json(response, 200, body);
      return;
    }

    throw new HttpError(404, 'Not found.');
  } catch (error) {
    if (response.destroyed) return;
    if (!request.readableEnded) {
      response.setHeader('Connection', 'close');
      request.resume();
    }
    if (error instanceof HttpError || error instanceof LatentError) return json(response, error.status, { error: error.message });
    if (error instanceof ConflictError) return json(response, 409, { error: error.message, ...error.details });
    if (error instanceof InputError || error instanceof GraphInputError) {
      return json(response, 400, { error: error.message });
    }
    return json(response, 500, { error: 'Local request failed.' });
  }
});

// Only until the server listens: a later error of the server is a fault and still stops it loudly.
server.once('error', refused);
server.listen({ port, host: '127.0.0.1' }, async () => {
  server.off('error', refused);
  const localPort = server.address().port;
  // The plain token lives only in this callback and in the file; auth keeps its digest.
  // Card H15: on Windows the write waits for PowerShell; until it and its ACL check are
  // done, auth stays unset, so every request gets 503 and nothing is printed.
  const token = newToken();
  const ready = createAuth({ token, port: localPort });
  tokenFile = tokenFileFor(database, localPort);
  // A clean stop removes the file, so a program that takes the port later gets no
  // live token from a client. A killed process leaves a dead token behind. A stop during
  // the write (H15) first stops its PowerShell child and waits for it to exit, so no
  // writer outlives the server and races the next start.
  const stopping = new AbortController();
  let writing;
  // The handlers stay installed, so a second Ctrl-C during that wait cannot end the
  // process before the child has exited and the file is cleaned up.
  const stop = async () => {
    if (stopping.signal.aborted) return;
    stopping.abort();
    try {
      await writing?.catch(() => {});
      removeTokenFile(tokenFile, ready.isOwnToken);
    } finally {
      process.exit(0);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
  try {
    writing = writeTokenFile(tokenFile, token, localPort, { signal: stopping.signal });
    setTokenIdentity(await writing);
  } catch {
    if (stopping.signal.aborted) return; // the stop handler exits
    console.error(tokenFailure);
    process.exit(1);
  }
  if (stopping.signal.aborted) return;
  setAuth(ready);
  // Card U9: at a terminal these lines arrive inside the welcome; piped, they are the same
  // two plain lines as before. The server is already listening when this runs. Card U11:
  // a terminal also gets the steps to sign in, naming the login command of this install.
  printWelcome({
    title: 'local, on this machine',
    lines: startLines({
      port: localPort,
      code: auth.mintCode(),
      seconds: codeLifetimeMs / 1000,
      installed: installedCommand(process.argv[1]),
    }),
    footer: 'Keep this window open while you or your agents use the ledger. Ctrl-C stops it.',
  }).catch(() => { /* the terminal went away; the server keeps running */ });
});
