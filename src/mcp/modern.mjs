// The current MCP revision (2026-07-28, card A1). It has no initialize handshake: every
// request names its protocol version and the client's capabilities in params._meta, and is
// answered on its own, with nothing remembered from earlier requests. The handshake era
// (initialize, then bare requests) stays in src/mcp.mjs; one process answers both, and
// select() below decides which era a request belongs to.
import { terminalLabel } from '../text.mjs';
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

// The tool list and the server's description are fixed for the life of the process and
// hold nothing about the caller. Five minutes is the hint the specification's examples use.
const cacheHints = { ttlMs: 300_000, cacheScope: 'public' };

// The version a client sent goes back to it in an error. It is the client's own text, so
// it is cut to 64 code points and its control, format and bidi characters are escaped.
const shownVersion = version => terminalLabel([...version].slice(0, 64).join(''));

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

/**
 * Build the chooser for modern requests. It returns the handler for a request of the
 * current revision, undefined for a handshake-era request, and throws RpcError for a
 * modern request that is malformed, names another version or names a method this
 * revision does not have (ping and initialize are gone from it).
 */
export function modernEra({ serverInfo, instructions, toolList, callTool }) {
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
    'tools/list': () => complete({ tools: toolList, ...cacheHints }),
    'tools/call': async params => complete(await callTool(params)),
  };

  return function select(method, params) {
    // An initialize request always selects the handshake era, whatever else it carries.
    if (method === 'initialize') return undefined;
    const meta = isObject(params) && isObject(params._meta) ? params._meta : undefined;
    const modern = method === 'server/discover' ||
      (meta !== undefined && requestKeys.some(key => Object.hasOwn(meta, key)));
    if (!modern) return undefined;
    checkRequestMeta(params);
    if (!Object.hasOwn(methods, method)) throw new RpcError(-32601, 'Method not found.');
    return methods[method];
  };
}
