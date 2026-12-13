// Card E3: what is connected, for `context-ledger doctor` and GET /api/status. Every probe
// here reads a file or asks a loopback address; none starts a program. Probed servers'
// text never reaches a reason: reasons are fixed phrases, and model IDs are kept only when
// they are short strings (they are escaped wherever they are printed). The status names
// no file or folder (the coordinator's rule for status output): `doctor` prints the paths
// it works out from its own environment (localPaths).
import { readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { homeOf } from './install/common.mjs';
import { swarmSetting } from './swarm.mjs';

export const statusVersion = 1;
export const serverName = 'context-ledger';
export const defaultLatentUrl = 'http://127.0.0.1:4320';
export const maxModelIds = 20;
export const maxModelIdLength = 200;
const maxConfigBytes = 64 * 1024 * 1024;
const maxAnswerBytes = 256 * 1024;
const probeMs = 2500;
export const partFile = /^[0-9a-f]{64}\.part$/u;

/** Fixed reasons, the only ones a status may give. */
export const reasons = Object.freeze({
  notRegistered: 'not registered',
  noConfig: 'no config file',
  unreadableConfig: 'config not readable',
  noHome: 'no home folder',
  notAnswering: 'not answering',
  unexpected: 'unexpected answer',
  notLoopback: 'not a loopback address',
  turnedOff: 'turned off (SWARM_URLS=off)',
  badSetting: 'SWARM_URLS is not valid',
  noModels: 'no model listed',
  noFolder: 'no folder',
  noParts: 'no mapper parts',
  unreadableFolder: 'folder not readable',
  relativeHub: 'LATENT_HUB is not an absolute path',
});

/** The body of a response as text, refused past `limit` bytes, before anything parses it. */
export async function cappedText(response, limit = maxAnswerBytes) {
  if (Number(response.headers.get('content-length')) > limit) throw new Error('too large');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error('too large');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks.map(chunk => Buffer.from(chunk)), size));
}

/** GET a loopback URL as JSON: no redirect (it could leave this machine), a timeout and a size cap. */
async function getJson(url, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(probeMs) });
  } catch {
    return { answered: false };
  }
  try {
    if (!response.ok) {
      await response.body?.cancel();
      return { answered: true, ok: false };
    }
    return { answered: true, ok: true, body: JSON.parse(await cappedText(response)) };
  } catch {
    return { answered: true, ok: false };
  }
}

/** True for http://127.0.0.1, http://localhost or http://[::1] with no credentials. */
export function loopbackUrl(text) {
  let url;
  try { url = new URL(text); } catch { return undefined; }
  // A query or fragment would swallow the probe's path (review round 1), so neither is taken.
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password
    || url.search || url.hash || text.includes('#') || text.includes('?')) return undefined;
  return url.href.replace(/\/+$/u, '');
}

/** The home folder, or undefined when the environment names none. */
function homeFolder(env, platform) {
  try { return homeOf(env, platform); } catch { return undefined; }
}

async function readSmall(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > maxConfigBytes) throw Object.assign(new Error('not readable'), { code: 'EREAD' });
  return readFile(path, 'utf8');
}

/** Claude Code's user config: CLAUDE_CONFIG_DIR/.claude.json, else ~/.claude.json. */
export function claudeConfigPath(env, home) {
  if (env.CLAUDE_CONFIG_DIR) return join(resolve(env.CLAUDE_CONFIG_DIR), '.claude.json');
  return home === undefined ? undefined : join(home, '.claude.json');
}

/** Codex's config: CODEX_HOME/config.toml, else ~/.codex/config.toml. */
export function codexConfigPath(env, home) {
  if (env.CODEX_HOME) return join(resolve(env.CODEX_HOME), 'config.toml');
  return home === undefined ? undefined : join(home, '.codex', 'config.toml');
}

const bom = String.fromCodePoint(0xfeff);
const withoutBom = text => (text.startsWith(bom) ? text.slice(1) : text);
const name = String.raw`(?:context-ledger|"context-ledger"|'context-ledger')`;
const serverTable = new RegExp(String.raw`^\[\s*mcp_servers\s*\.\s*${name}\s*\]\s*(?:#.*)?$`, 'u');
const anyTable = /^\[\[?\s*([^\]]*?)\s*\]\]?\s*(?:#.*)?$/u;
const inlineEntry = new RegExp(String.raw`^${name}\s*(?:=\s*\{|\.)`, 'u');
const dottedEntry = new RegExp(String.raw`^mcp_servers\s*\.\s*${name}\s*(?:=\s*\{|\.)`, 'u');
const occurrences = (line, quote) => line.split(quote).length - 1;
const multiLineValue = /^[^#]*?=\s*("{3}|'{3})(.*)$/u;

/**
 * Whether Codex's config.toml registers the server: as a [mcp_servers.context-ledger]
 * table (what install writes), an inline table under [mcp_servers], or dotted keys. Lines
 * inside multi-line strings are skipped (review round 1). Not a TOML parser: a line
 * reader for the three forms.
 */
function codexRegistered(text) {
  let table = '';
  let open = null;
  for (const raw of withoutBom(text).split(/\r?\n/u)) {
    const line = raw.trim();
    if (open) {
      if (occurrences(line, open) % 2 === 1) open = null;
      continue;
    }
    if (serverTable.test(line)) return true;
    const header = anyTable.exec(line);
    if (header) { table = header[1].replace(/\s+/gu, ''); continue; }
    if (table === 'mcp_servers' && inlineEntry.test(line)) return true;
    if (table === '' && dottedEntry.test(line)) return true;
    // Only a value that starts a multi-line string opens one; a comment or a one-line
    // string holding three quotes does not (review round 2).
    const opened = multiLineValue.exec(line);
    open = opened && !opened[2].includes(opened[1]) ? opened[1] : null;
  }
  return false;
}

/** Whether a config file's text registers the server, for each agent. */
export const registered = {
  claude(text) {
    let data;
    try { data = JSON.parse(withoutBom(text)); } catch { return false; }
    const servers = data?.mcpServers;
    return Boolean(servers) && typeof servers === 'object' && Object.hasOwn(servers, serverName)
      && Boolean(servers[serverName]) && typeof servers[serverName] === 'object';
  },
  codex: codexRegistered,
};

async function agentStatus(key, path) {
  if (path === undefined) return { state: 'failed', reason: reasons.noHome };
  let text;
  try {
    text = await readSmall(path);
  } catch (error) {
    return { state: 'failed', reason: error?.code === 'ENOENT' ? reasons.noConfig : reasons.unreadableConfig };
  }
  return registered[key](text) ? { state: 'ok' } : { state: 'failed', reason: reasons.notRegistered };
}

async function latentStatus(env, fetchImpl) {
  const setting = env.LATENT_URL ?? defaultLatentUrl;
  const url = loopbackUrl(setting);
  // The setting is not echoed: it could hold credentials (http://user:pass@host).
  if (url === undefined) return { state: 'off', url: null, reason: reasons.notLoopback };
  const answer = await getJson(`${url}/latent/mappers`, fetchImpl);
  if (!answer.answered) return { state: 'off', url, reason: reasons.notAnswering };
  if (!answer.ok || !Array.isArray(answer.body?.pairs)) return { state: 'off', url, reason: reasons.unexpected };
  return { state: 'ok', url, mappers: answer.body.pairs.length };
}

/** The model IDs a /models answer lists, kept only when each is a short non-empty string. */
export function modelIds(body) {
  const data = Array.isArray(body?.data) ? body.data : [];
  return data.map(entry => entry?.id)
    .filter(id => typeof id === 'string' && id.length > 0 && id.length <= maxModelIdLength)
    .slice(0, maxModelIds);
}

async function modelServerStatus(env, fetchImpl) {
  let setting;
  try {
    setting = swarmSetting(env.SWARM_URLS);
  } catch {
    return { state: 'off', source: 'set', servers: [], reason: reasons.badSetting };
  }
  if (setting.source === 'off') return { state: 'off', source: 'off', servers: [], reason: reasons.turnedOff };
  const servers = await Promise.all(setting.urls.map(async url => {
    const answer = await getJson(`${url}/models`, fetchImpl);
    if (!answer.answered) return { url, state: 'off', models: [], reason: reasons.notAnswering };
    if (!answer.ok) return { url, state: 'off', models: [], reason: reasons.unexpected };
    const models = modelIds(answer.body);
    // Live as the swarm decides it: the first model listed (src/swarm.mjs models(); review round 2).
    const first = answer.body?.data?.[0]?.id;
    const usable = typeof first === 'string' && first.length > 0 && first.length <= maxModelIdLength;
    return usable ? { url, state: 'ok', models } : { url, state: 'off', models, reason: reasons.noModels };
  }));
  const ok = servers.length > 0 && servers.every(server => server.state === 'ok');
  return ok ? { state: 'ok', source: setting.source, servers }
    : { state: 'off', source: setting.source, servers, reason: servers.find(server => server.state !== 'ok')?.reason ?? reasons.notAnswering };
}

/** The mapper library folder, as latent_hub pull finds it: LATENT_HUB, else ~/.context-ledger/mappers. */
export function hubFolder(env, home) {
  const named = env.LATENT_HUB;
  if (named) {
    const expanded = home !== undefined && (named === '~' || /^~[\\/]/u.test(named)) ? join(home, named.slice(1)) : named;
    return resolve(expanded);
  }
  return home === undefined ? undefined : join(home, '.context-ledger', 'mappers');
}

async function hubStatus(folder) {
  if (folder === undefined) return { state: 'off', parts: 0, reason: reasons.noHome };
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    return { state: 'off', parts: 0, reason: error?.code === 'ENOENT' ? reasons.noFolder : reasons.unreadableFolder };
  }
  const parts = entries.filter(entry => entry.isFile() && partFile.test(entry.name)).length;
  return parts ? { state: 'ok', parts } : { state: 'off', parts, reason: reasons.noParts };
}

/** The files and folder the probes read, for `doctor` to print; never sent by the route. */
export function localPaths({ env = process.env, platform = process.platform } = {}) {
  const home = homeFolder(env, platform);
  return { claude: claudeConfigPath(env, home), codex: codexConfigPath(env, home), hub: hubFolder(env, home) };
}

/**
 * Everything but the ledger line, probed at once. `fetchImpl` and `platform` are for tests.
 */
export async function collectStatus({ env = process.env, fetchImpl = fetch, platform = process.platform } = {}) {
  const paths = localPaths({ env, platform });
  // A relative LATENT_HUB means one folder to the ledger and another to latent_hub pull,
  // which runs in runtime/ (review round 1), so it is not read.
  const relativeHub = Boolean(env.LATENT_HUB) && !/^~(?:[\\/]|$)/u.test(env.LATENT_HUB) && !isAbsolute(env.LATENT_HUB);
  const [claude, codex, latent, modelServer, hub] = await Promise.all([
    agentStatus('claude', paths.claude),
    agentStatus('codex', paths.codex),
    latentStatus(env, fetchImpl),
    modelServerStatus(env, fetchImpl),
    relativeHub ? { state: 'off', parts: 0, reason: reasons.relativeHub } : hubStatus(paths.hub),
  ]);
  const swarm = modelServer.state === 'ok' ? { state: 'ok', mode: 'live' } : { state: 'off', mode: 'simulated' };
  return { agents: { claude, codex }, latent, modelServer, swarm, hub };
}

// The shape a ledger's answer must have before `doctor` prints anything from it.
const states = new Set(['ok', 'failed', 'off']);
const optional = new Set(['ok', 'off']);
const reasonSet = new Set(Object.values(reasons));
const isText = (value, max = 4096) => typeof value === 'string' && value.length <= max;
const reasonOk = (section, ok) => (section.state === 'ok' ? section.reason === undefined : ok.has(section.state) && reasonSet.has(section.reason));
const count = value => Number.isSafeInteger(value) && value >= 0;

/** The status as a ledger sent it, checked field by field; undefined when anything is off. */
export function checkedStatus(data) {
  const { version, server, agents, latent, modelServer, swarm, hub } = data ?? {};
  if (version !== statusVersion || server?.state !== 'ok' || !['token', 'browser'].includes(server.via) || !count(server.port)) return undefined;
  for (const key of ['claude', 'codex']) {
    const agent = agents?.[key];
    if (!agent || !states.has(agent.state) || !reasonOk(agent, states)) return undefined;
  }
  if (!latent || !optional.has(latent.state) || !(latent.url === null || isText(latent.url)) || !reasonOk(latent, optional)) return undefined;
  if (latent.state === 'ok' && latent.url === null) return undefined;
  if (latent.state === 'ok' && !count(latent.mappers)) return undefined;
  if (!modelServer || !optional.has(modelServer.state) || !['default', 'set', 'off'].includes(modelServer.source)
    || !Array.isArray(modelServer.servers) || modelServer.servers.length > 64 || !reasonOk(modelServer, optional)) return undefined;
  for (const entry of modelServer.servers) {
    if (!entry || !optional.has(entry.state) || !isText(entry.url) || !reasonOk(entry, optional) || !Array.isArray(entry.models)
      || entry.models.length > maxModelIds || !entry.models.every(id => isText(id, maxModelIdLength))) return undefined;
  }
  if (!swarm || !(swarm.state === 'ok' ? swarm.mode === 'live' : swarm.state === 'off' && swarm.mode === 'simulated')) return undefined;
  if (!hub || !optional.has(hub.state) || !count(hub.parts) || !reasonOk(hub, optional)) return undefined;
  // Rebuilt from the checked fields only, so nothing else a ledger sent is passed on (review round 1).
  const pick = (section, keys) => Object.fromEntries(keys.filter(key => section[key] !== undefined).map(key => [key, section[key]]));
  return {
    version,
    server: pick(server, ['state', 'port', 'via']),
    agents: { claude: pick(agents.claude, ['state', 'reason']), codex: pick(agents.codex, ['state', 'reason']) },
    latent: pick(latent, ['state', 'url', 'mappers', 'reason']),
    modelServer: { ...pick(modelServer, ['state', 'source', 'reason']), servers: modelServer.servers.map(entry => ({ ...pick(entry, ['url', 'state', 'reason']), models: [...entry.models] })) },
    swarm: pick(swarm, ['state', 'mode']),
    hub: pick(hub, ['state', 'parts', 'reason']),
  };
}
