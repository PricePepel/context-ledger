// Card H20g: swarm demo routes (moved from src/server.mjs).
import { idPattern, readJson } from '../http.mjs';

export function swarmRoutes({ swarm }) {
  return [
    { method: 'GET', path: '/api/swarm', handler: () => swarm.config() },
    { method: 'GET', path: '/api/swarm/task', handler: () => swarm.task() },
    { method: 'POST', path: '/api/swarm/runs', handler: async ({ request, origin }) => {
      const input = await readJson(request, origin, 'Starting a swarm run');
      return { run: swarm.start(input) };
    } },
    { method: 'GET', pattern: idPattern('/api/swarm/runs'), handler: ({ params: [id] }) => {
      const run = swarm.snapshot(id);
      return run ? { run } : undefined;
    } },
  ];
}
