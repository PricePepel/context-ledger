// Card CR1: the HTTP routes of code-review threads. Agents read and write them with the
// access token (the MCP tools and scripts/review-round.mjs); like every route of this server
// they also take the person's signed-in browser session, which only the ledger's own page at
// http://127.0.0.1:<port> holds. Every write checks Origin in readJson.
import { InputError } from '../../errors.mjs';

// The largest valid round written as JSON with every character escaped: 50 findings of
// 4,500 astral code points at 12 bytes each is about 2.7 MB (Codex CR1 round 1, r1.8).
const roundBytes = 4 * 1024 * 1024;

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
    store.recordCodeReview(await readJson(request, origin, 'A review round', { bytes: roundBytes, text: '4 MiB' })) },
  { method: 'POST', path: '/api/code-reviews/resolutions', handler: async ({ request, origin }) =>
    store.resolveCodeReview(await readJson(request, origin, 'A resolution', { bytes: 64 * 1024, text: '64 KiB' })) },
];
