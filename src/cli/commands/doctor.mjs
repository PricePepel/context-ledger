// Card E3: `context-ledger doctor`, one screen that says what is connected. The ledger's
// own view comes from GET /api/status; when the ledger cannot be asked, this command
// probes from its own environment and says so. Every fix command is spelled by this copy
// (installedCommand), never taken from the ledger's answer, and every line goes through
// terminalLine (in printWelcome), so a model ID or a path cannot drive the terminal.
import { cappedText, checkedStatus, collectStatus, localPaths, statusVersion } from '../../status.mjs';
import { terminalJson } from '../../text.mjs';
import { clientToken } from '../../token.mjs';
import { installedCommand, printWelcome } from '../../welcome.mjs';
import { ledgerPort, refusedToken, tokenForOtherPort } from '../ledger.mjs';
import { usage } from '../usage.mjs';

/** The commands that fix each line, as the running copy spells them. */
export function fixCommands(installed) {
  const cli = installed ? 'context-ledger' : 'npm run ledger --';
  // The runtime is not in the npm package, so an installed copy points at a checkout.
  const runtime = command => (installed ? `in a context-ledger checkout, ${command}` : command);
  return {
    start: installed ? 'context-ledger start' : 'npm start',
    install: key => `${cli} install --agent ${key}`,
    latent: runtime('cd runtime && python -m latent_pool.server'),
    latentUrl: 'set LATENT_URL to http://127.0.0.1:4320',
    hubPath: 'set LATENT_HUB to an absolute path',
    vllm: runtime('bash runtime/serve-vllm.sh'),
    swarmOn: 'remove SWARM_URLS=off from the ledger\'s environment',
    swarmUrls: 'set SWARM_URLS to http://127.0.0.1:<port>/v1',
    hub: runtime('cd runtime && python -m latent_hub pull --model <ORG/NAME> --from <HTTPS_URL> --yes'),
  };
}

const agentNames = { claude: 'Claude Code', codex: 'Codex' };

/**
 * The ledger's answer, or why there is none, as { status } or { problem, then }: `then` is
 * 'start' when nothing listens, 'restart' when a running ledger must be restarted, and
 * undefined when no command fixes it (the sentence says what to change). Review round 1:
 * a fix that would fail (npm start on a port in use) is never printed.
 */
export async function askLedger(port, fetchImpl = fetch) {
  const { token, otherPort, exposed } = await clientToken(port);
  // A token goes only to the port its file names; an exposed one is not used at all.
  if (exposed) return { problem: 'The access token file can be read by other users, so it was not used; a restart writes a private one.', then: 'restart' };
  if (otherPort !== undefined) return { problem: tokenForOtherPort(otherPort) };
  let response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/api/status`, {
      headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { problem: `No ledger answers on port ${port}.`, then: 'start' };
  }
  if (response.status === 401 && token === undefined) {
    return { problem: `The ledger on port ${port} asks for the access token, and this command found none for that port. Run doctor with the PORT and CONTEXT_LEDGER_DB the ledger was started with.` };
  }
  if (response.status === 401) return { problem: refusedToken };
  if (response.status === 404) return { problem: `The ledger on port ${port} is an older copy with no status route.`, then: 'restart' };
  if (!response.ok) return { problem: `The ledger on port ${port} returned HTTP ${response.status}.` };
  // A parse error quotes the body: it is never shown. The body is capped (review round 2),
  // and an answer to the token must say it was read as the token.
  const status = checkedStatus(await cappedText(response).then(JSON.parse).catch(() => undefined));
  if (!status || status.server.port !== port || status.server.via !== 'token') return { problem: `The ledger on port ${port} returned an unexpected status.` };
  return { status };
}

const reasonText = section => (section.reason ? `, ${section.reason}` : '');
const ledgerFix = (then, fix) => (then === 'start' ? ` Run: ${fix.start}` : then === 'restart' ? ` Stop it, then run: ${fix.start}` : '');

/**
 * The lines doctor prints, each { text, state }; failing and off lines end with their fix.
 * Paths are this command's own view, so they are shown only when this command did the
 * probing (review round 1: the ledger's view may come from another CODEX_HOME).
 */
export function doctorLines(status, { fix, checkedBy, problem, then, paths: own = {} }) {
  const lines = [];
  const { server } = status;
  const paths = checkedBy === 'doctor' ? own : {};
  if (server.state === 'ok') {
    lines.push({ text: `Ledger: ok, listening on port ${server.port} and signed in with the access token.`, state: 'ok' });
  } else {
    lines.push({ text: `Ledger: failed. ${problem}${ledgerFix(then, fix)}`, state: 'failed' });
  }
  if (checkedBy === 'doctor') lines.push({ text: 'The lines below were checked by this command, from its own environment, not by the ledger.', state: 'detail' });
  for (const key of ['claude', 'codex']) {
    const agent = status.agents[key];
    // The path is this command's own view: the status names no file.
    const where = paths[key] === undefined ? '' : ` in ${paths[key]}`;
    lines.push(agent.state === 'ok'
      ? { text: `${agentNames[key]}: ok, the context-ledger MCP server is registered${where}.`, state: 'ok' }
      : { text: `${agentNames[key]}: failed, the context-ledger MCP server is not registered${where}${agent.reason === 'not registered' ? '' : reasonText(agent)}. Run: ${fix.install(key)}`, state: 'failed' });
  }
  const { latent } = status;
  if (latent.state === 'ok') {
    lines.push({ text: `Latent runtime: ok, answering at ${latent.url} with ${latent.mappers} ${latent.mappers === 1 ? 'mapper' : 'mappers'}.`, state: 'ok' });
  } else {
    const run = latent.reason === 'not a loopback address' ? `Fix: ${fix.latentUrl}` : `Run: ${fix.latent}`;
    lines.push({ text: `Latent runtime: off${latent.url === null ? '' : ` at ${latent.url}`}${reasonText(latent)}. ${run}`, state: 'off' });
  }
  const { modelServer } = status;
  if (modelServer.state === 'ok') {
    lines.push({ text: `Model server: ok, ${modelServer.servers.length} ${modelServer.servers.length === 1 ? 'server' : 'servers'} answering.`, state: 'ok' });
  } else {
    const run = modelServer.source === 'off' ? `Fix: ${fix.swarmOn}` : modelServer.reason === 'SWARM_URLS is not valid' ? `Fix: ${fix.swarmUrls}` : `Run: ${fix.vllm}`;
    lines.push({ text: `Model server: off${reasonText(modelServer)}. ${run}`, state: 'off' });
  }
  const swarmRun = modelServer.source === 'off' ? `Fix: ${fix.swarmOn}` : modelServer.reason === 'SWARM_URLS is not valid' ? `Fix: ${fix.swarmUrls}` : `Run: ${fix.vllm}`;
  for (const entry of modelServer.servers) {
    lines.push({ text: `${entry.url}: ${entry.models.length ? entry.models.join(', ') : entry.reason ?? 'no model listed'}`, state: 'detail' });
  }
  lines.push(status.swarm.mode === 'live'
    ? { text: 'Swarm: ok, live runs use the model server.', state: 'ok' }
    : { text: `Swarm: off, runs are simulated until a model server answers. ${swarmRun}`, state: 'off' });
  const { hub } = status;
  const folder = paths.hub === undefined ? '' : ` in ${paths.hub}`;
  lines.push(hub.state === 'ok'
    ? { text: `Hub library: ok, ${hub.parts} mapper ${hub.parts === 1 ? 'part' : 'parts'}${folder}.`, state: 'ok' }
    : { text: `Hub library: off${folder}${reasonText(hub)}. ${hub.reason === 'LATENT_HUB is not an absolute path' ? `Fix: ${fix.hubPath}` : `Run: ${fix.hub}`}`, state: 'off' });
  return lines;
}

/** True when a line that must work does not: the ledger or an agent. */
export const doctorFailed = status => status.server.state !== 'ok' || Object.values(status.agents).some(agent => agent.state !== 'ok');

/**
 * The command. `env`, `fetchImpl` and `script` are for tests; the script path tells the
 * installed command from a checkout's script.
 */
export async function doctorCommand(args, { env = process.env, fetchImpl = fetch, script = process.argv[1], stream } = {}) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--json')) throw new Error(usage);
  const port = ledgerPort();
  const answer = await askLedger(port, fetchImpl);
  const checkedBy = answer.status ? 'ledger' : 'doctor';
  const status = answer.status
    ?? { version: statusVersion, server: { state: 'failed', port, problem: answer.problem }, ...await collectStatus({ env, fetchImpl }) };
  const failed = doctorFailed(status);
  if (failed) process.exitCode = 1;
  if (args[0] === '--json') {
    (stream ?? process.stdout).write(`${terminalJson({ ...status, checkedBy })}\n`);
    return;
  }
  const lines = doctorLines(status, { fix: fixCommands(installedCommand(script)), checkedBy, problem: answer.problem, then: answer.then, paths: localPaths({ env }) });
  const footer = failed ? 'Fix each failed line as it says, then run doctor again.' : 'Everything that must work does. Lines marked off are optional.';
  // Review round 1: a pipe gets the footer too, as a plain line (the welcome adds it at a terminal).
  await printWelcome({ title: 'what is connected', lines: [...lines, { text: footer, plainOnly: true }], footer }, stream ? { stream, env } : { env });
}
