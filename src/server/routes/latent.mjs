// Card H20g: routes to the local latent runtime (moved from src/server.mjs).
import { latentFiles, latentRead, latentTeam, latentTransfer } from '../../latent.mjs';
import { latentStatus } from '../../latent-status.mjs';
import { readJson } from '../http.mjs';
import { refuseFiles } from '../state.mjs';

// The local latent runtime. LATENT_URL overrides it; it is read on each request.
const defaultLatentUrl = 'http://127.0.0.1:4320';
const latentUrl = () => process.env.LATENT_URL ?? defaultLatentUrl;

export function latentRoutes() {
  return [
    { method: 'POST', path: '/api/latent/read', handler: async ({ request, origin }) => {
      const input = await readJson(request, origin, 'A latent read');
      return latentRead(input, { latentUrl: latentUrl(), latentRoot: process.env.LATENT_ROOT, refuseFiles: refuseFiles() });
    } },
    { method: 'POST', path: '/api/latent/transfer', handler: async ({ request, origin }) => {
      const input = await readJson(request, origin, 'A latent transfer');
      return latentTransfer(input, { latentUrl: latentUrl(), latentRoot: process.env.LATENT_ROOT, refuseFiles: refuseFiles() });
    } },
    { method: 'POST', path: '/api/latent/files', handler: async ({ request, origin }) => {
      // The fallback's numbered text without the runtime: MCP pages a long fallback with it.
      const input = await readJson(request, origin, 'Reading latent files');
      return latentFiles(input, { latentRoot: process.env.LATENT_ROOT, refuseFiles: refuseFiles() });
    } },
    { method: 'POST', path: '/api/latent/team', handler: async ({ request, origin }) => {
      const input = await readJson(request, origin, 'A latent team run');
      return latentTeam(input, { latentUrl: latentUrl() });
    } },
    // Card A5: the MCP adapter lists the latent tools only while this says running.
    { method: 'GET', path: '/api/latent/status', handler: () => latentStatus({ latentUrl: latentUrl() }) },
  ];
}
