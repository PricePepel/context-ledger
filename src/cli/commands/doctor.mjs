// Card E3: `context-ledger doctor`, one screen that says what is connected. The ledger's
// own view comes from GET /api/status; when the ledger cannot be asked, this command
// probes from its own environment and says so. Every fix command is spelled by this copy
// (installedCommand), never taken from the ledger's answer, and every line goes through
// terminalLine (in printWelcome), so a model ID or a path cannot drive the terminal.
import { checkedStatus, collectStatus, localPaths, statusVersion } from '../../status.mjs';
import { terminalJson } from '../../text.mjs';
import { clientToken } from '../../token.mjs';
import { installedCommand, printWelcome } from '../../welcome.mjs';
import { exposedToken, ledgerPort, noToken, refusedToken, tokenForOtherPort } from '../ledger.mjs';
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
    vllm: runtime('bash runtime/serve-vllm.sh'),
    swarmOn: 'remove SWARM_URLS=off from the ledger\'s environment',
    swarmUrls: 'set SWARM_URLS to http://127.0.0.1:<port>/v1',
    hub: runtime('cd runtime && python -m latent_hub pull --model <ORG/NAME> --from <HTTPS_URL> --yes'),
  };
}

const agentNames = { claude: 'Claude Code', codex: 'Codex' };

/** The ledger's answer, or why there is none, as { status } or { problem }. */
async function askLedger(port, fetchImpl) {
  const { token, otherPort, exposed } = await clientToken(port);
  // A token goes only to the port its file names; an exposed one is not used at all.
  if (exposed) return { problem: exposedToken };
  if (otherPort !== undefined) return { problem: tokenForOtherPort(otherPort) };
  let response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/api/status`, {
      headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { problem: `No ledger answers on port ${port}.`, down: true };
  }
  if (response.status === 401) return { problem: token === undefined ? noToken : refusedToken };
  if (response.status === 404) return { problem: `The ledger on port ${port} has no status route; it is an older copy. Restart it.` };
  if (!response.ok) return { problem: `The ledger on port ${port} returned HTTP ${response.status}.` };
  // A parse error quotes the body: it is never shown.
  const status = checkedStatus(await response.json().catch(() => undefined));
  if (!status || status.server.port !== port) return { problem: `The ledger on port ${port} returned an unexpected status.` };
  return { status };
}

const reasonText = section => (section.reason ? `, ${section.reason}` : '');

/** The lines doctor prints, each { text, state }; failing and off lines end with their fix. */
export function doctorLines(status, { fix, checkedBy, problem, paths = {} }) {
  const lines = [];
  const { server } = status;
  if (server.state === 'ok') {
    lines.push({ text: `Ledger: ok, listening on port ${server.port} and signed in with the access token.`, state: 'ok' });
  } else {
    lines.push({ text: `Ledger: failed. ${problem} Run: ${fix.start}`, state: 'failed' });
  }
  if (checkedBy === 'doctor') lines.push({ text: 'The lines below were checked by this command, from its own environment, not by the ledger.', state: 'detail' });
  for (const key of ['claude', 'codex']) {
    const agent = status.agents[key];
    // The path is this command's own view: the status names no file.
    const where = paths[key] === undefined ? '' : ` in ${paths[key]}`;
    lines.push(agent.state === 'ok'
      ? { text: `${agentNames[key]}: ok, the context-ledger MCP server is registered${where}.`, state: 'ok' }
      : { text: `${agentNames[key]}: failed, the context-ledger MCP server is not registered${where}${reasonText(agent)}. Run: ${fix.install(key)}`, state: 'failed' });
  }
  const { latent } = status;
  if (latent.state === 'ok') {
    lines.push({ text: `Latent runtime: ok, answering at ${latent.url} with ${latent.mappers} ${latent.mappers === 1 ? 'mapper' : 'mappers'}.`, state: 'ok' });
  } else {
    const run = latent.reason === 'not a loopback address' ? fix.latentUrl : fix.latent;
    lines.push({ text: `Latent runtime: off${latent.url === null ? '' : ` at ${latent.url}`}${reasonText(latent)}. Run: ${run}`, state: 'off' });
  }
  const { modelServer } = status;
  if (modelServer.state === 'ok') {
    lines.push({ text: `Model server: ok, ${modelServer.servers.length} ${modelServer.servers.length === 1 ? 'server' : 'servers'} answering.`, state: 'ok' });
  } else {
    const run = modelServer.source === 'off' ? fix.swarmOn : modelServer.reason === 'SWARM_URLS is not valid' ? fix.swarmUrls : fix.vllm;
    lines.push({ text: `Model server: off${reasonText(modelServer)}. Run: ${run}`, state: 'off' });
  }
  for (const entry of modelServer.servers) {
    lines.push({ text: `${entry.url}: ${entry.models.length ? entry.models.join(', ') : entry.reason ?? 'no model listed'}`, state: 'detail' });
  }
  lines.push(status.swarm.mode === 'live'
    ? { text: 'Swarm: ok, live runs use the model server.', state: 'ok' }
    : { text: `Swarm: off, runs are simulated until a model server answers. Run: ${modelServer.source === 'off' ? fix.swarmOn : fix.vllm}`, state: 'off' });
  const { hub } = status;
  const folder = paths.hub === undefined ? '' : ` in ${paths.hub}`;
  lines.push(hub.state === 'ok'
    ? { text: `Hub library: ok, ${hub.parts} mapper ${hub.parts === 1 ? 'part' : 'parts'}${folder}.`, state: 'ok' }
    : { text: `Hub library: off${folder}${reasonText(hub)}. Run: ${fix.hub}`, state: 'off' });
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
  const lines = doctorLines(status, { fix: fixCommands(installedCommand(script)), checkedBy, problem: answer.problem, paths: localPaths({ env }) });
  await printWelcome({
    title: 'what is connected',
    lines,
    footer: failed ? 'Run the command at the end of each failed line, then run doctor again.' : 'Everything that must work does. Lines marked off are optional.',
  }, stream ? { stream, env } : { env });
}
