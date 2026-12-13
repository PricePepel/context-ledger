// Card H20g: graph routes (moved from src/server.mjs).
import { maxBundleGraphs } from '../../export.mjs';
import { contextParameters } from '../../scope.mjs';
import { InputError } from '../../store.mjs';
import { HttpError, idPattern, listParameters, readJson, sendExport } from '../http.mjs';
import { auth } from '../state.mjs';

export function graphsRoutes({ store }) {
  return [
    { method: 'POST', path: '/api/graphs', handler: async ({ request, origin }) => {
      const packet = await readJson(request, origin, 'Graph publication');
      return { graph: store.publishGraph(packet) };
    } },
    { method: 'GET', path: '/api/graphs', handler: ({ url }) => {
      const { limit = 20, after, sessionId, party, project } = listParameters(url, ['sessionId', 'party', 'project']);
      return store.listGraphs({ sessionId, party, project, limit, after });
    } },
    { method: 'GET', pattern: idPattern('/api/graphs'), handler: ({ params: [id] }) => {
      const graph = store.getGraph(id);
      if (!graph) return undefined;
      // Card P2c: a version 3 graph comes with the decisions on its nodes' current hashes.
      return { graph: graph.packet.version === 3 ? { ...graph, reviews: store.graphReviews(id) } : graph };
    } },
    { method: 'POST', pattern: idPattern('/api/graphs', '/reviews'), handler: async ({ request, origin, params: [id] }) => {
      // People approve, edit or reject nodes in the browser (P2c, P3). The request must carry a browser's
      // sign-in session (the CLI and the MCP adapter hold only the bearer token) and a
      // browser's Sec-Fetch-Site, which page scripts cannot forge. That keeps agent clients
      // out; it does not prove who clicked: a program running as the person can still sign
      // in as a browser does (ADR-10 trusts the OS user; P2c review).
      if (!auth.signedIn(request) || request.headers['sec-fetch-site'] !== 'same-origin') {
        throw new HttpError(403, 'Nodes are reviewed by people in the browser, signed in.');
      }
      const input = await readJson(request, origin, 'A node review');
      const reviews = store.reviewNode(id, input);
      return reviews ? { reviews } : undefined;
    } },
    { method: 'GET', pattern: idPattern('/api/graphs', '/export'), handler: ({ params: [id], url, response }) => {
      if ([...url.searchParams.keys()].length) throw new InputError('This export takes no parameters.');
      return sendExport(response, store.exportGraphs([id]));
    } },
    { method: 'GET', path: '/api/export', handler: ({ url, response }) => {
      const keys = [...url.searchParams.keys()];
      const ids = url.searchParams.getAll('graph');
      if (keys.some(key => key !== 'graph') || !ids.length || ids.length > maxBundleGraphs || ids.some(id => !/^[a-f0-9]{64}$/u.test(id))) {
        throw new InputError(`The export takes 1 to ${maxBundleGraphs} graph=<graph ID> parameters and nothing else.`);
      }
      return sendExport(response, store.exportGraphs(ids));
    } },
    { method: 'GET', pattern: idPattern('/api/graphs', '/diff'), handler: ({ params: [id], url }) => {
      // One from parameter and nothing else, so a typo is not silently ignored.
      if ([...url.searchParams.keys()].some(key => key !== 'from') || url.searchParams.getAll('from').length > 1) {
        throw new InputError('The diff takes one from parameter and no other.');
      }
      const from = url.searchParams.get('from') ?? '';
      if (!/^[a-f0-9]{64}$/u.test(from)) throw new InputError('from must be a graph ID.');
      const diff = store.diffGraphs(id, from);
      return diff ? { diff } : undefined;
    } },
    { method: 'GET', pattern: idPattern('/api/graphs', '/context'), handler: ({ params: [id], url }) => {
      const context = store.getGraphContext(id, contextParameters(url));
      return context ? { context } : undefined;
    } },
  ];
}
