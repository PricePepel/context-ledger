// Card H20g: the request helpers the route handlers share, moved from src/server.mjs.
import { terminalJson } from '../text.mjs';
import { InputError, isProjectSlug, projectSlugRule } from '../store.mjs';

const maxRequestBytes = 8 * 1024 * 1024;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

// Every write, with or without a body, must come from this server's own origin.
export function requireSameOrigin(request, origin, operation) {
  if (request.headers.origin !== origin) throw new HttpError(403, `${operation} requires the same origin.`);
}

export async function readJson(request, origin, operation, limit) {
  return (await readJsonText(request, origin, operation, limit)).value;
}

/** The parsed body and the text it was parsed from. */
export async function readJsonText(request, origin, operation, limit = { bytes: maxRequestBytes, text: '8 MiB' }) {
  requireSameOrigin(request, origin, operation);
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, `${operation} requires application/json.`);
  }
  if (Number(request.headers['content-length']) > limit.bytes) {
    throw new HttpError(413, `${operation} exceeds the ${limit.text} request limit.`);
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit.bytes) throw new HttpError(413, `${operation} exceeds the ${limit.text} request limit.`);
    chunks.push(chunk);
  }

  try {
    const bytes = Buffer.concat(chunks, size);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { value: JSON.parse(text), text, bytes };
  } catch {
    throw new HttpError(400, `${operation} request must contain valid UTF-8 JSON.`);
  }
}

const hexParameter = /^[a-f0-9]{64}$/u;
const partyParameter = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

// Query parameters of the list routes. Errors are fixed text and never echo a value.
export function listParameters(url, filters) {
  for (const name of ['limit', 'after', ...filters]) {
    if (url.searchParams.getAll(name).length > 1) throw new InputError('Each list parameter may appear once.');
  }
  const limitText = url.searchParams.get('limit');
  if (limitText !== null && (!/^[0-9]{1,3}$/u.test(limitText) || Number(limitText) < 1 || Number(limitText) > 100)) {
    throw new InputError('limit must be an integer from 1 to 100.');
  }
  const values = { limit: limitText === null ? undefined : Number(limitText) };
  for (const name of ['after', ...filters]) {
    const value = url.searchParams.get(name);
    if (value === null) continue;
    if (name === 'party') {
      if (value.length > 32 || !partyParameter.test(value)) {
        throw new InputError('party must be a party name of at most 32 lowercase letters, digits and single hyphens.');
      }
    } else if (name === 'project') {
      // P2a: a present but empty or malformed project is invalid, never "every project".
      if (!isProjectSlug(value)) throw new InputError(projectSlugRule);
    } else if (!hexParameter.test(value)) {
      throw new InputError(`${name} must be a 64-character lowercase hex ID.`);
    }
    values[name] = value;
  }
  return values;
}

// A handler returns the JSON body of a 200 response, `sent` when it wrote the response
// itself, or undefined when the record is not there; the request then goes on down
// the table and, as no other entry matches, ends in 404.
export const sent = Symbol('sent');
const hexId = '([a-f0-9]{64})';
export const idPattern = (prefix, suffix = '') => new RegExp(`^${prefix}/${hexId}${suffix}$`, 'u');

/**
 * Card G12: an export is the node-link JSON itself, so a download loads straight into
 * Graphify, and it is escaped like any other export: controls, bidi and format
 * characters become \u escapes, which JSON reads back as the same text.
 */
export function sendExport(response, bundle) {
  if (!bundle) return undefined;
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(terminalJson(bundle) + '\n');
  return sent;
}
