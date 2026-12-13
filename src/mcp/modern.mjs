// The current MCP revision (2026-07-28, card A1). It has no initialize handshake: every
// request names its protocol version and the client's capabilities in params._meta, and is
// answered on its own, with nothing remembered from earlier requests. The handshake era
// (initialize, then bare requests) stays in src/mcp.mjs; one process answers both, and
// select() below decides which era a request belongs to.
import { RpcError, isObject } from './common.mjs';

/** The versions this adapter accepts in a request's _meta, newest first. */
export const modernVersions = ['2026-07-28'];

const versionKey = 'io.modelcontextprotocol/protocolVersion';
const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';
// The four _meta fields the current revision defines for a request. Any one of them marks
// the request as modern; a handshake-era client sends none of them.
const requestKeys = [versionKey, capabilitiesKey,
  'io.modelcontextprotocol/clientInfo', 'io.modelcontextprotocol/logLevel'];
const serverInfoKey = 'io.modelcontextprotocol/serverInfo';
const unsupportedProtocolVersion = -32022;

// The server's description is fixed for the life of the process and holds nothing about
// the caller. Five minutes is the hint the specification's examples use. The tool list
// holds nothing about the caller either, but changes when the latent runtime starts or
// stops (card A5), and this revision has no session to notify, so it is kept 30 seconds.
const cacheHints = { ttlMs: 300_000, cacheScope: 'public' };
const listHints = { ttlMs: 30_000, cacheScope: 'public' };

// The version a client sent goes back to it in an error, cut to its first 64 code points.
// The string is walked only that far, since a line may hold 16 MiB (review round 2). Its
// control, format and bidi characters are escaped when the whole answer is written
// (send() in protocol.mjs), so it decodes to the client's own text.
function shownVersion(version) {
  let shown = '';
  let count = 0;
  for (const character of version) {
    if (count++ === 64) break;
    shown += character;
  }
  return shown;
}

// Throws the error the revision names for a request it cannot serve. Both required fields
// are checked first (-32602: the request is malformed whatever its version), and only a
// well-formed request is told that its version is not spoken (-32022).
function checkRequestMeta(params) {
  const meta = isObject(params) && isObject(params._meta) ? params._meta : {};
  const version = meta[versionKey];
  if (typeof version !== 'string') {
    throw new RpcError(-32602, `params._meta["${versionKey}"] must name the protocol version of this request.`);
  }
  if (!isObject(meta[capabilitiesKey])) {
    throw new RpcError(-32602, `params._meta["${capabilitiesKey}"] must be an object.`);
  }
  if (!modernVersions.includes(version)) {
    throw new RpcError(unsupportedProtocolVersion, 'Unsupported protocol version',
      { supported: modernVersions, requested: shownVersion(version) });
  }
}

/** True when params carry any of the request fields of the current revision in _meta. */
export function selectsModern(params) {
  const meta = isObject(params) && isObject(params._meta) ? params._meta : undefined;
  return meta !== undefined && requestKeys.some(key => Object.hasOwn(meta, key));
}

/**
 * Build the chooser for modern requests. It returns the handler for a request of the
 * current revision, undefined for a handshake-era request, and throws RpcError for a
 * modern request that is malformed, names another version or names a method this
 * revision does not have (ping and initialize are gone from it).
 */
export function modernEra({ serverInfo, instructions, listTools, callTool }) {
  // Every result says it is final and names the server, since no handshake did.
  const complete = result => ({
    resultType: 'complete',
    ...result,
    _meta: { ...result._meta, [serverInfoKey]: serverInfo },
  });
  const methods = {
    'server/discover': () => complete({
      supportedVersions: modernVersions, capabilities: { tools: {} }, instructions, ...cacheHints,
    }),
    'tools/list': async () => complete({ tools: await listTools(), ...listHints }),
    'tools/call': async params => complete(await callTool(params)),
  };

  return function select(method, params) {
    // An initialize request always selects the handshake era, whatever else it carries.
    if (method === 'initialize') return undefined;
    if (method !== 'server/discover' && !selectsModern(params)) return undefined;
    checkRequestMeta(params);
    if (!Object.hasOwn(methods, method)) throw new RpcError(-32601, 'Method not found.');
    return methods[method];
  };
}
