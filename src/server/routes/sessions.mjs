// Card H20g: transcript import and session routes (moved from src/server.mjs).
import { InputError, isProjectSlug, isProvider, projectSlugRule } from '../../store.mjs';
import { idPattern, listParameters, readJson, requireSameOrigin } from '../http.mjs';

export function sessionsRoutes({ store }) {
  return [
    { method: 'POST', path: '/api/import', handler: async ({ request, origin }) => {
      const input = await readJson(request, origin, 'Import');
      const { skipped, ...session } = store.importTranscript(input);
      return skipped ? { session, skipped } : { session };
    } },
    { method: 'GET', path: '/api/sessions', handler: ({ url }) => {
      const query = url.searchParams.get('q') ?? '';
      const provider = url.searchParams.get('provider') ?? '';
      if (query.length > 512) throw new InputError('Search is limited to 512 characters.');
      if (provider && !isProvider(provider)) throw new InputError('Unknown provider.');
      // A project slug filters; an unknown one matches nothing. Errors never echo it.
      if (url.searchParams.getAll('project').length > 1) throw new InputError('project may appear once.');
      // A present but empty project is invalid, not "every project".
      const project = url.searchParams.get('project');
      if (project !== null && !isProjectSlug(project)) throw new InputError(projectSlugRule);
      // The browser and the CLI send neither limit nor after and get every match, as before.
      if (!url.searchParams.has('limit') && !url.searchParams.has('after')) return { sessions: store.list(query, provider, project) };
      const { limit = 100, after } = listParameters(url, []);
      return store.listSessionsPage({ query, provider, project, limit, after });
    } },
    { method: 'GET', pattern: idPattern('/api/sessions'), handler: ({ params: [id] }) => {
      const session = store.get(id);
      return session ? { session } : undefined;
    } },
    { method: 'DELETE', pattern: idPattern('/api/sessions'), handler: ({ request, origin, params: [id] }) => {
      // Origin first, so a foreign page cannot even learn whether the ID exists. The
      // request has no body to read. There is no MCP tool for this: agents do not
      // delete people's data.
      requireSameOrigin(request, origin, 'Deleting a session');
      return store.deleteSession(id) ? { deleted: id } : undefined;
    } },
  ];
}
