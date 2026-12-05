// Card CR1: the HTTP routes of code-review threads. Agents read and write them with the
// access token (the MCP tools and scripts/review-round.mjs); every write checks Origin in
// readJson, like every other write of this server.
import { InputError } from './errors.mjs';

/** project and card, each once, and nothing else. Errors never echo a value. */
function threadParameters(url) {
  const keys = [...url.searchParams.keys()];
  if (keys.some(key => key !== 'project' && key !== 'card') || url.searchParams.getAll('project').length !== 1
      || url.searchParams.getAll('card').length !== 1) {
    throw new InputError('A review brief takes one project and one card parameter and nothing else.');
  }
  return [url.searchParams.get('project'), url.searchParams.get('card')];
}

export const codeReviewRoutes = (store, readJson) => [
  { method: 'GET', path: '/api/code-reviews', handler: ({ url }) => ({ thread: store.codeReviewBrief(...threadParameters(url)) }) },
  { method: 'POST', path: '/api/code-reviews/rounds', handler: async ({ request, origin }) =>
    store.recordCodeReview(await readJson(request, origin, 'A review round', { bytes: 1024 * 1024, text: '1 MiB' })) },
  { method: 'POST', path: '/api/code-reviews/resolutions', handler: async ({ request, origin }) =>
    store.resolveCodeReview(await readJson(request, origin, 'A resolution', { bytes: 64 * 1024, text: '64 KiB' })) },
];
