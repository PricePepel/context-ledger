// Card H20g: artifact routes (moved from src/server.mjs).
import { listParameters, readJson } from '../http.mjs';

export function artifactsRoutes({ store }) {
  return [
    // Card P2b (ADR-7b): artifacts are registered by a person, never found automatically.
    { method: 'POST', path: '/api/artifacts', handler: async ({ request, origin }) => {
      const input = await readJson(request, origin, 'Artifact registration');
      return { artifact: store.registerArtifact(input) };
    } },
    { method: 'GET', path: '/api/artifacts', handler: ({ url }) => {
      const { limit = 20, after, project } = listParameters(url, ['project']);
      return store.listArtifacts({ project, limit, after });
    } },
  ];
}
