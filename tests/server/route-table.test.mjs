import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { codeReviewRoutes as oldPath } from '../../src/code-review-routes.mjs';
import { codeReviewRoutes } from '../../src/server/routes/code-review.mjs';
import { matchRoute, routeTable } from '../../src/server/routes.mjs';
import { staticFiles } from '../../src/static-files.mjs';

// Card H20g: the route split must keep exactly the routes the table had in
// src/server.mjs before it (tests/fixtures/server-routes.json, dumped from origin/main
// at 5b8cf83), and no request may match two entries, so the new order of the areas
// cannot change an answer. The table is built with stand-ins: no handler runs here.
const before = JSON.parse(readFileSync(new URL('../fixtures/server-routes.json', import.meta.url), 'utf8')).routes;
const routes = routeTable({ store: {}, swarm: {} });
const key = route => `${route.method} ${route.path ?? route.pattern.source}`;
const isStatic = route => route.path !== undefined && route.method === 'GET' && staticFiles.has(route.path);

test('H20g: the table has the same routes as before the split', () => {
  const api = routes.filter(route => !isStatic(route)).map(key);
  assert.deepEqual([...api].sort(), [...before].sort());
  assert.equal(new Set(api).size, api.length, 'no route is listed twice');
  assert.deepEqual(routes.filter(isStatic).map(route => route.path), [...staticFiles.keys()], 'every static file, in its order');
  for (const route of routes) assert.equal(typeof route.handler, 'function', key(route));
  // The fixture keeps each pattern's source; its flags must stay those of idPattern, so
  // no ID route starts accepting, say, upper-case IDs (Codex round 1).
  for (const route of routes.filter(route => route.pattern)) assert.equal(route.pattern.flags, 'u', key(route));
});

test('H20g: the old path of CR1\'s routes still gives the moved function, for open branches', () => {
  assert.equal(oldPath, codeReviewRoutes);
});

/** A request path the route matches: its path, or its pattern with an ID in each group. */
function sample(route) {
  if (route.path !== undefined) return route.path;
  return route.pattern.source.replace(/^\^|\$$/gu, '').replaceAll('([a-f0-9]{64})', 'a'.repeat(64)).replaceAll('\\/', '/');
}

test('H20g: no request matches two routes, so the order of the table does not matter', () => {
  for (const route of routes) {
    const path = sample(route);
    assert.ok(matchRoute(route, path), `${key(route)} matches its own sample ${path}`);
    const others = routes.filter(other => other !== route && other.method === route.method && matchRoute(other, path));
    assert.deepEqual(others.map(key), [], `${path} matches only ${key(route)}`);
  }
});
