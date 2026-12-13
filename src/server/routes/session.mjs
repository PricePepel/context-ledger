// Card H20g: browser sign-in routes (moved from src/server.mjs).
import { codeLifetimeMs, sessionLifetimeMs } from '../../token.mjs';
import { installedCommand, loginCommand } from '../../welcome.mjs';
import { HttpError, readJsonText } from '../http.mjs';
import { auth } from '../state.mjs';

const signInLimit = { bytes: 1024, text: '1 KiB' };
const linkFailure = `This sign-in link was already used, has expired or is not valid. Run ${loginCommand(installedCommand(process.argv[1]))} for a new one.`;

export function sessionRoutes() {
  return [
    { method: 'POST', path: '/api/session', handler: async ({ request, response, origin }) => {
      // P1f: the sign-in page (GET /login, a static file) sends the one-time code from the
      // start-up line or `npm run ledger -- login` here, from this origin, and keeps the
      // session secret it gets back in this origin's storage. A well-formed code is used
      // up whether or not it was still valid. No cookie is set, and any P1e cookie of this
      // port is removed, because browsers send cookies to every port of the host.
      // The body must be exactly what the page sends, JSON.stringify({ code }): JSON.parse
      // keeps only the last of repeated keys, so any other spelling is refused unread.
      // The bytes are compared, not the decoded text, which has lost a leading BOM.
      const { value: input, bytes } = await readJsonText(request, origin, 'Signing in', signInLimit);
      const keys = input !== null && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
      const exact = keys.length === 1 && keys[0] === 'code' && typeof input.code === 'string' && bytes.equals(Buffer.from(JSON.stringify(input), 'utf8'));
      const session = exact ? auth.redeem(input.code) : undefined;
      if (!session) throw new HttpError(401, linkFailure);
      response.setHeader('Set-Cookie', auth.clearOldCookie);
      return { session, expiresInSeconds: sessionLifetimeMs / 1000 };
    } },
    { method: 'POST', path: '/api/login', handler: ({ request }) => {
      // Sign-in codes are made with the token file, not with a browser session.
      if (!auth.bearer(request)) throw new HttpError(403, `Sign-in links are made with the access token: run ${loginCommand(installedCommand(process.argv[1]))}.`);
      return { path: '/login?code=' + auth.mintCode(), expiresInSeconds: codeLifetimeMs / 1000 };
    } },
  ];
}
