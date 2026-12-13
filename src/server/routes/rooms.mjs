// Card H20g: room routes (moved from src/server.mjs).
import { HttpError, idPattern, listParameters, readJson } from '../http.mjs';

export function roomsRoutes({ store }) {
  return [
    { method: 'GET', path: '/api/rooms', handler: ({ url }) => {
      const { limit = 20, after, graphId, party, project } = listParameters(url, ['graphId', 'party', 'project']);
      return store.listRooms({ graphId, party, project, limit, after });
    } },
    { method: 'POST', path: '/api/rooms', handler: async ({ request, origin }) => {
      const input = await readJson(request, origin, 'Opening a room');
      return { room: store.openRoom(input) };
    } },
    { method: 'GET', pattern: idPattern('/api/rooms'), handler: ({ params: [id] }) => {
      const room = store.getRoom(id);
      return room ? { room } : undefined;
    } },
    { method: 'POST', pattern: idPattern('/api/rooms', '/decisions'), handler: async ({ request, origin, params: [id] }) => {
      // People confirm proposals in the browser. Browsers set Sec-Fetch-Site and page
      // scripts cannot forge it; a local process can, so this keeps honest agent
      // clients (the CLI and MCP adapter) out rather than proving who clicked.
      if (request.headers['sec-fetch-site'] !== 'same-origin') {
        throw new HttpError(403, 'Proposals are confirmed by people in the browser.');
      }
      const input = await readJson(request, origin, 'A room decision');
      const room = store.decide(id, input);
      return room ? { room } : undefined;
    } },
  ];
}
