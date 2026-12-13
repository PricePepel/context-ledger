import { parseArgs } from 'node:util';
import { handoffMarkdown } from './handoff.mjs';
import { setupAgents } from './install.mjs';
import { printWelcome } from './welcome.mjs';
import { redactSession } from './secrets.mjs';
import {
  buildBundle, generateSigningKey, ledgerDatabasePath, loadSigningKey, normalizeFingerprint, signingKeyPath,
  verifyBundle, writeBundle,
} from './sign.mjs';
import { inlineText, terminalJson, terminalLabel, terminalLine } from './text.mjs';
import { clientToken } from './token.mjs';
import { openCurrentStore, readSmallFile } from './cli/common.mjs';
import { receiveCommand, receiveFromCommand, shareCommand } from './cli/commands/share.mjs';
import { importFile, importT3 } from './cli/commands/import.mjs';
import { exposedToken, ledgerPort, noToken, refusedToken, serverProblem, tokenForOtherPort } from './cli/ledger.mjs';
import { usage } from './cli/usage.mjs';

// parseArgs errors quote the user's argument, so they are replaced by the usage text.
function options(args, spec) {
  try {
    return parseArgs({ args, options: spec, allowPositionals: true, strict: true });
  } catch {
    throw new Error(usage);
  }
}

function command(argv) {
  const [action, ...args] = argv;
  if (action === 'keygen' && args.length === 0) return { action };
  // Card P3: check the chain of review events in the ledger database.
  if (action === 'reviews' && args[0] === 'verify') {
    const { values, positionals } = options(args.slice(1), { head: { type: 'string' }, bundle: { type: 'string' }, fingerprint: { type: 'string' } });
    // Card P3b: the trusted head comes from a signed hand-off, or is given as it was kept.
    if (values.bundle !== undefined && values.head !== undefined) throw new Error('Give --head or --bundle, not both.');
    if (values.fingerprint !== undefined && values.bundle === undefined) throw new Error('--fingerprint goes with --bundle.');
    if (positionals.length === 0 && values.bundle !== undefined) {
      const fingerprint = values.fingerprint === undefined ? undefined : normalizeFingerprint(values.fingerprint);
      return { action: 'reviews-verify', dir: values.bundle, fingerprint };
    }
    if (positionals.length === 0 && (values.head === undefined || /^[a-f0-9]{64}$/u.test(values.head))) {
      return { action: 'reviews-verify', head: values.head };
    }
    if (values.head !== undefined) throw new Error('--head must be a 64-character lowercase hex hash.');
  }
  if (action === 'verify') {
    const { values, positionals } = options(args, { fingerprint: { type: 'string' } });
    if (positionals.length === 1) {
      const fingerprint = values.fingerprint === undefined ? undefined : normalizeFingerprint(values.fingerprint);
      return { action, dir: positionals[0], fingerprint };
    }
  }
  if (action === 'search') {
    const { values, positionals } = options(args, { provider: { type: 'string' }, project: { type: 'string', multiple: true } });
    if (values.provider && !['claude', 'codex'].includes(values.provider)) {
      throw new Error('Provider must be claude or codex.');
    }
    // The same rule as the server's, checked here so a bad slug sends no request.
    if (values.project?.length > 1) throw new Error('Give --project once.');
    const [project] = values.project ?? [];
    if (project !== undefined && (project.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(project))) {
      throw new Error('Project must be a slug of at most 64 lowercase letters, digits and single hyphens.');
    }
    const query = new URLSearchParams({ q: positionals.join(' ') });
    if (values.provider) query.set('provider', values.provider);
    if (project) query.set('project', project);
    return { action, path: '/api/sessions?' + query };
  }
  if (action === 'import') {
    let parsed;
    try {
      parsed = parseArgs({ args, options: { provider: { type: 'string' } }, allowPositionals: true });
    } catch {
      // parseArgs quotes the bad option in its message, so print the usage instead.
      throw new Error(usage);
    }
    const { values, positionals } = parsed;
    if (!['claude', 'codex'].includes(values.provider)) throw new Error('Provider must be claude or codex.');
    if (positionals.length !== 1) throw new Error(usage);
    return { action, provider: values.provider, filePath: positionals[0] };
  }
  if (action === 'login' && args.length === 0) return { action, path: '/api/login', login: true };
  // Card P4b: report what in a session looks like a secret, without showing any value.
  if (action === 'redact' && args.length >= 1 && args.length <= 2 && /^[a-f0-9]{64}$/.test(args[0])) {
    const format = args[1] === undefined ? 'report' : args[1] === '--json' ? 'json' : args[1] === '--text' ? 'text' : null;
    if (format) return { action, format, id: args[0], path: '/api/sessions/' + args[0] };
  }
  if (action === 'handoff') {
    const { values, positionals } = options(args, { sign: { type: 'string' } });
    if (positionals.length === 1 && /^[a-f0-9]{64}$/.test(positionals[0]) && values.sign !== '') {
      return { action, path: '/api/sessions/' + positionals[0], sessionId: positionals[0], signDir: values.sign };
    }
  }
  // Card R1: a parcel carries one graph and the lines it cites to another machine.
  if (action === 'share') {
    // Card R2: into a file, or through a relay; one of the two.
    const { values, positionals } = options(args, { out: { type: 'string' }, relay: { type: 'string' } });
    const target = values.out ?? values.relay;
    if (positionals.length === 1 && /^[a-f0-9]{64}$/u.test(positionals[0]) && target && (values.out === undefined) !== (values.relay === undefined)) {
      return { action, graphId: positionals[0], out: values.out, relay: values.relay };
    }
  }
  if (action === 'receive') {
    const { values, positionals } = options(args, { from: { type: 'string' } });
    if (values.from && positionals.length === 0) return { action, code: values.from };
    if (values.from === undefined && positionals.length === 1 && positionals[0] !== '') return { action, filePath: positionals[0] };
  }
  // Card R2: the relay is its own program; it never opens the ledger database.
  if (action === 'relay' && args[0] === 'serve') {
    const { values, positionals } = options(args.slice(1), { host: { type: 'string' }, port: { type: 'string' } });
    const port = values.port === undefined ? 4319 : /^(?:0|[1-9][0-9]{0,4})$/u.test(values.port) ? Number(values.port) : NaN;
    if (positionals.length === 0 && port <= 65535 && values.host !== '') {
      return { action: 'relay-serve', relayHost: values.host ?? '127.0.0.1', relayPort: port };
    }
  }
  // Card G12: one node-link file for one or more graphs, on stdout.
  if (action === 'graph' && args[0] === 'export' && args.length >= 2 && args.slice(1).every(id => /^[a-f0-9]{64}$/.test(id))) {
    return { action, path: '/api/export?' + new URLSearchParams(args.slice(1).map(id => ['graph', id])), raw: true };
  }
  // Card P2b: a person registers an artifact a version 3 graph can cite; the ledger checks it.
  if (action === 'artifact' && (args[0] === 'add' || args[0] === 'list')) {
    const { values, positionals } = options(args.slice(1), {
      project: { type: 'string', multiple: true }, limit: { type: 'string', multiple: true }, after: { type: 'string', multiple: true },
    });
    if (values.project?.length > 1 || values.limit?.length > 1 || values.after?.length > 1) throw new Error('Give each option once.');
    const [project] = values.project ?? [];
    if (project !== undefined && (project.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(project))) {
      throw new Error('Project must be a slug of at most 64 lowercase letters, digits and single hyphens.');
    }
    const [limit] = values.limit ?? [];
    const [after] = values.after ?? [];
    if (limit !== undefined && (!/^[1-9][0-9]{0,2}$/u.test(limit) || Number(limit) > 100)) throw new Error('Limit must be an integer from 1 to 100.');
    if (after !== undefined && !/^[a-f0-9]{64}$/u.test(after)) throw new Error('After must be an artifact ID from a previous list.');
    if (args[0] === 'list' && positionals.length === 0) {
      const query = new URLSearchParams({ ...(project ? { project } : {}), ...(limit ? { limit } : {}), ...(after ? { after } : {}) });
      return { action, path: '/api/artifacts' + (String(query) ? '?' + query : '') };
    }
    if (args[0] === 'add' && (limit !== undefined || after !== undefined)) throw new Error(usage);
    if (args[0] === 'add' && positionals.length === 3) {
      const [kind, repo, ref] = positionals;
      return { action, path: '/api/artifacts', body: JSON.stringify({ kind, repo, ref, ...(project ? { project } : {}) }) };
    }
  }
  if (action === 'delete' && args.length === 1 && /^[a-f0-9]{64}$/.test(args[0])) {
    return { action, path: '/api/sessions/' + args[0], sessionId: args[0] };
  }
  if (action === 'graph' && args.length === 2) {
    const [operation, value] = args;
    if (operation === 'publish') return { action, path: '/api/graphs', packetPath: value };
    if (operation === 'read' && /^[a-f0-9]{64}$/.test(value)) {
      return { action, path: '/api/graphs/' + value };
    }
  }
  throw new Error(usage);
}

const readGraphPacket = packetPath => readSmallFile(packetPath, 'Graph packet');
/** Card G8: install or uninstall the MCP server and instruction block for each agent. */
async function setup(mode, args) {
  const { values, positionals } = parseArgs({
    args,
    options: { agent: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  if (positionals.length || (values.agent !== undefined && !['claude', 'codex'].includes(values.agent))) throw new Error(usage);
  const agents = values.agent ? [values.agent] : ['claude', 'codex'];
  const { ok, sections } = setupAgents({ mode, agents, dryRun: values['dry-run'] });
  // Card U9: at a terminal the lines arrive inside the welcome; piped, they print as before.
  await printWelcome({
    title: mode === 'install' ? 'connecting your agents' : 'disconnecting your agents',
    // Each agent's first line carries its result (ok or !!); the lines under it are details.
    lines: sections.flatMap(section => section.lines.join('\n').split('\n')
      .map((text, index) => ({ text, state: index === 0 ? (section.ok ? 'ok' : 'failed') : 'detail' }))),
    footer: ok ? 'Done.' : 'Some steps did not finish. Fix what the lines above name, then run this again.',
  });
  if (!ok) process.exitCode = 1;
}

// Card P4d: version 1 and 2 bundles were signed before redaction; both verify commands say so.
const unredactedWarning = 'Warning: this bundle was signed before hand-offs were redacted. ' +
  'Its hand-off was not checked for secrets; read it with care before you pass it on.';

async function verifyCommand(dir, fingerprint) {
  const { problems, files, createdAt, session, fingerprint: signer, reviews, redaction, version } = await verifyBundle(dir, { fingerprint });
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    throw new Error('Verification failed.');
  }
  const listed = files.map(({ name, bytes }) => name + ' (' + bytes + ' bytes)').join(', ');
  // Card P3b: version 2 and later say what the review chain was when it was signed.
  const chain = reviews
    ? `Review chain at signing: ${reviews.events} ${reviews.events === 1 ? 'event' : 'events'}, head ${reviews.head}`
    : 'Review chain at signing: not recorded (a version 1 bundle)';
  // Card P4d: version 3 says what was redacted. The scanner name passed an exact check.
  const redacted = redaction === null ? `not recorded (a version ${version} bundle)`
    : `${redaction.findings} ${redaction.findings === 1 ? 'replacement' : 'replacements'}, by ${redaction.scanner}`;
  console.log('Verified: ' + listed + '.\nSession: ' + session + '\nSigned: ' + createdAt +
    '\nKey fingerprint: ' + signer + '\n' + chain + '\nRedaction: ' + redacted);
  if (redaction === null) console.error(unredactedWarning);
  if (fingerprint === undefined) {
    console.error('Warning: the key was not checked. Ask the sender for the key fingerprint ' +
      'and run verify again with --fingerprint.');
  }
}

/** Card P3b review: the review chain, read on the one read-only connection that checks the schema. */
async function readReviewChain(databasePath, trustedHead) {
  const store = await openCurrentStore(databasePath, 'verify');
  try {
    return store.verifyReviews(trustedHead);
  } catch {
    throw new Error('Cannot read the ledger database.');
  } finally {
    store.close();
  }
}

async function readLedgerSession(databasePath, sessionId) {
  const store = await openCurrentStore(databasePath, 'sign');
  try {
    let session;
    let reviews;
    try {
      session = store.get(sessionId);
      reviews = store.verifyReviews();
    } catch {
      throw new Error('Cannot read the ledger database.');
    }
    if (session?.id !== sessionId) throw new Error('Session not found.');
    // Card P3b: a signed head vouches for the chain, so a broken one is never signed.
    if (reviews.brokenAt !== undefined) {
      throw new Error(`Review chain broken at event ${reviews.brokenAt}: run reviews verify, and sign once the ledger is repaired.`);
    }
    return { session, reviews: { events: reviews.events, head: reviews.head } };
  } finally {
    store.close();
  }
}

// Card P3: recompute the chain of review events. A broken chain is an error, and its
// first bad event is named by number only, never by what it says.
async function reviewsVerifyCommand(trustedHead, bundleDir, fingerprint) {
  let signed;
  if (bundleDir !== undefined) {
    const bundle = await verifyBundle(bundleDir, { fingerprint });
    if (bundle.problems.length > 0) {
      for (const problem of bundle.problems) console.error(problem);
      throw new Error('The signed hand-off did not verify, so its review head is not trusted.');
    }
    // Card P4d review: an audit of a version 1 or 2 bundle also hears that its hand-off was
    // not redacted, before a version 1 bundle is refused for having no review head.
    if (bundle.redaction === null) console.error(unredactedWarning);
    if (!bundle.reviews) throw new Error('This signed hand-off is version 1 and records no review head.');
    signed = bundle.reviews;
    trustedHead = signed.head;
  }
  const result = await readReviewChain(ledgerDatabasePath(), trustedHead);
  if (result.brokenAt !== undefined) {
    throw new Error(`Review chain broken at event ${result.brokenAt}: it does not match the events before it.`);
  }
  if (trustedHead !== undefined && result.trustedAt === null) {
    throw new Error('The trusted head is not in this review chain: events up to it were removed or rewritten.');
  }
  // A signed head also fixes how many events led to it.
  if (signed !== undefined && result.trustedAt !== signed.events) {
    throw new Error(`The signed head is event ${signed.events} of its chain, but event ${result.trustedAt} here.`);
  }
  const count = `${result.events} ${result.events === 1 ? 'event' : 'events'}`;
  if (trustedHead === undefined) {
    console.log(`Review chain verified: ${count}.\nHead: ${result.head}`);
    // A chain cut short at its end still checks; only a head kept from earlier can show that.
    console.error('Note: events removed from the end would not show. Keep this head and run again with --head to check.');
    return;
  }
  if (signed !== undefined && fingerprint === undefined) {
    console.error('Warning: the key was not checked. Ask the sender for the key fingerprint and run again with --fingerprint.');
  }
  const since = result.events - result.trustedAt;
  console.log(`Review chain verified: ${count}, with the trusted head at event ${result.trustedAt} (${since} added since).\nHead: ${result.head}`);
}

/** Card R2: run the relay until the process is stopped. */
async function relayServeCommand(host, port) {
  const { createRelay, listeningNotice } = await import('./relay.mjs');
  const { server } = createRelay();
  await new Promise((resolve, reject) => {
    // The system's error names the address, which the person typed; a fixed sentence says enough.
    server.once('error', () => reject(new Error('The relay could not listen on that address and port. It may be in use.')));
    server.listen(port, host, resolve);
  });
  console.log(listeningNotice(server.address()));
}

async function signCommand(sessionId, signDir) {
  // Load the key first, so a missing key fails before anything is read or written.
  const privateKey = await loadSigningKey(signingKeyPath());
  const { session, reviews } = await readLedgerSession(ledgerDatabasePath(), sessionId);
  // Card P4d: what is signed is always the redacted hand-off; there is no way to opt out.
  const { session: redacted, findings } = redactSession(session);
  const bundle = buildBundle({
    sessionId, markdown: handoffMarkdown(redacted) + '\n', findings: findings.length, privateKey, reviews,
  });
  await writeBundle(signDir, bundle);
  console.log('Signed hand-off written to ' + terminalLabel(signDir) + '\n' + redactionLine(findings, sessionId) +
    '\nKey fingerprint: ' + bundle.fingerprint);
}

/** The sender's summary of what signing redacted: counts only, never a value or preview. */
function redactionLine(findings, sessionId) {
  if (findings.length === 0) {
    return 'Redacted: nothing; the secret checks found no value. They cannot find every secret, so read handoff.md before you send it.';
  }
  // Counted by transcript line (one message each), with the source name named apart.
  const lines = new Set(findings.filter(finding => finding.line !== null).map(finding => finding.line)).size;
  const source = findings.some(finding => finding.line === null);
  const where = [lines ? `${lines} transcript ${lines === 1 ? 'line' : 'lines'}` : '', source ? 'the source name' : '']
    .filter(Boolean).join(' and ');
  // A marker can cover several values that sat together, so the count is of replacements.
  return `Redacted: ${findings.length} ${findings.length === 1 ? 'replacement' : 'replacements'} in ${where}, ` +
    'each a [REDACTED <kind>] marker. ' +
    `Run npm run ledger -- redact ${sessionId} to see where. Read handoff.md before you send it.`;
}

// The hand-off renderer keeps ZWNJ, ZWJ and tabs; the redaction view escapes every format
// character and tab too, so nothing in it can be hidden or misaligned.
const strict = text => text.replace(/[\p{Cf}\t]/gu, character => Array.from({ length: character.length },
  (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join(''));

/** A session as the server returns it, checked before anything is scanned or printed. */
function sessionShape(data, id) {
  const session = data?.session;
  // Provider and role are printed as they are, so only the values the store writes pass.
  const ok = session && typeof session === 'object' && session.id === id && typeof session.source === 'string'
    && (session.provider === 'claude' || session.provider === 'codex') && Array.isArray(session.messages)
    && session.messages.every(message => message && typeof message.text === 'string'
      && ['user', 'assistant', 'agent'].includes(message.role)
      && (message.role !== 'agent' || (typeof message.author === 'string' && typeof message.recipient === 'string'))
      && Number.isSafeInteger(message.line) && message.line >= 1);
  if (!ok) throw new Error('Context Ledger returned an unexpected session response.');
  return session;
}

/** Card P4b: the redaction report, the findings as JSON, or the redacted hand-off. */
function redactionOutput(session, format) {
  const { session: redacted, findings } = redactSession(session);
  if (format === 'text') return strict(handoffMarkdown(redacted));
  const lines = new Set(findings.map(finding => finding.line ?? 'source')).size;
  if (format === 'json') return terminalJson({ sessionId: session.id, count: findings.length, lines, findings });
  const rows = findings.map(finding => `${finding.line === null ? 'source name' : `line ${finding.line}`}  ${finding.kind}  ${finding.length} characters  ${strict(inlineText(finding.preview))}`);
  const total = findings.length
    ? `${findings.length} possible ${findings.length === 1 ? 'secret' : 'secrets'} in ${lines} ${lines === 1 ? 'line' : 'lines'}. Values are not shown; use --text for the redacted hand-off.`
    : 'No findings from the checks below.';
  // Say what is checked (P4b key formats, P4c line tails), so a clean report is not read as "no secrets".
  return [...rows, total, 'Checked: known key formats, and the rest of the same line after an Authorization: Bearer header or a secret-like name followed by : or = (such as password=), unless the whole value is a placeholder. A value that continues onto the next line, and other free-text secrets, are not found.'].join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'import-t3') return importT3(argv.slice(1));
  if (argv[0] === 'room' && ['push', 'pull', 'status', 'forget', 'renew-origin'].includes(argv[1])) return (await import('./cli/commands/room.mjs')).roomSyncCommand(argv.slice(1));
  if (argv[0] === 'install' || argv[0] === 'uninstall') return setup(argv[0], argv.slice(1)); // Card G8: edits agent config, no server.
  if (argv[0] === 'corrections') return (await import('./cli/commands/corrections.mjs')).correctionsCommand(argv.slice(1)); // Card F1: read-only.
  if (argv[0] === 'doctor') return (await import('./cli/commands/doctor.mjs')).doctorCommand(argv.slice(1)); // Card E3: what is connected.
  const { action, path, packetPath, body, login, sessionId, provider, filePath, raw, signDir, dir, fingerprint, format, id, head, graphId, out, relay, code, relayHost, relayPort } = command(argv);
  // Card I1: a file import opens the database itself, so it needs no running server or token.
  if (action === 'import') return importFile(provider, filePath);
  // Card R1: parcels are read from and stored into the database in this process too.
  if (action === 'share') return shareCommand(graphId, out, relay);
  if (action === 'receive') return code === undefined ? receiveCommand(filePath) : receiveFromCommand(code);
  if (action === 'relay-serve') return relayServeCommand(relayHost, relayPort);
  // Card P4a: keys, signing and checking work on local files; signing reads the session
  // from the ledger database in this process, never from whatever answers on PORT.
  if (action === 'keygen') {
    console.log(await generateSigningKey(signingKeyPath()));
    return;
  }
  if (action === 'verify') {
    await verifyCommand(dir, fingerprint);
    return;
  }
  if (action === 'reviews-verify') {
    await reviewsVerifyCommand(head, dir, fingerprint);
    return;
  }
  if (action === 'handoff' && signDir !== undefined) {
    await signCommand(sessionId, signDir);
    return;
  }
  const port = ledgerPort();
  const origin = `http://127.0.0.1:${port}`;
  // The token goes only to the port its file names. Without it the request still goes
  // out, so a ledger that is not running gives the "Cannot reach" message.
  const { token, otherPort, exposed } = await clientToken(port);
  const headers = token === undefined ? {} : { Authorization: `Bearer ${token}` };
  // A token file others can read is not used, and nothing is sent.
  if (exposed) throw new Error(exposedToken);
  const withoutToken = otherPort !== undefined ? tokenForOtherPort(otherPort) : noToken;
  // A graph packet or a delete is not sent where the token does not go: the listener on
  // this port is not known to be the ledger.
  if ((packetPath !== undefined || body !== undefined || action === 'delete') && token === undefined) throw new Error(withoutToken);
  let write = login ? { method: 'POST' } : {};
  if (packetPath !== undefined || body !== undefined) {
    const sent = body ?? await readGraphPacket(packetPath);
    write = { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: sent };
  } else if (action === 'delete') {
    write = { method: 'DELETE', headers: { Origin: origin } };
  }
  let response;
  try {
    response = await fetch(origin + path, {
      ...write,
      headers: { ...write.headers, ...headers },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    if (action === 'delete' && error?.name === 'TimeoutError') {
      throw new Error('Context Ledger did not answer within 5 seconds. The session may or may not be deleted; search to check.');
    }
    throw new Error(`Cannot reach Context Ledger on port ${port}. Start it with npm start.`);
  }
  if (response.status === 401) throw new Error(token !== undefined ? refusedToken : withoutToken);
  if (login) {
    const data = response.ok ? await response.json().catch(() => null) : null;
    // Print only a link of the expected shape, so nothing else reaches the terminal.
    if (typeof data?.path !== 'string' || !/^\/login\?code=[A-Za-z0-9_-]{43}$/u.test(data.path)) {
      throw new Error(`Context Ledger returned HTTP ${response.status}.`);
    }
    console.log(`Open this link in your browser within a minute (it works once): ${origin}${data.path}`);
    return;
  }
  if (response.status === 404) throw new Error(action === 'graph' ? 'Graph not found.' : 'Session not found.');
  if (!response.ok) {
    if ((action === 'graph' || action === 'artifact') && (response.status === 400 || response.status === 413)) {
      const message = serverProblem(await response.json().catch(() => null));
      if (message) throw new Error(message);
    }
    if (action === 'delete' && response.status === 409) {
      // Built from the count alone, so no text from the server reaches the terminal.
      const problem = await response.json().catch(() => null);
      const graphs = problem?.graphs;
      if (Number.isSafeInteger(graphs) && graphs > 0) {
        throw new Error(`Session is cited by ${graphs} ${graphs === 1 ? 'graph' : 'graphs'}, so it was not deleted.`);
      }
      if (problem?.journalMode === 'wal' || problem?.journalMode === 'persist') {
        throw new Error('The ledger database does not use the default rollback journal, so the session was not deleted.');
      }
    }
    throw new Error(`Context Ledger returned HTTP ${response.status}.`);
  }
  if (action === 'redact') {
    let session;
    try {
      session = sessionShape(await response.json(), id);
    } catch {
      // The parser's message can quote response bytes, so it is never shown.
      throw new Error('Context Ledger returned an unexpected session response.');
    }
    console.log(redactionOutput(session, format));
    return;
  }
  // A JSON parse error quotes the body, which is the server's text: never print it.
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Context Ledger returned an unexpected response.');
  }
  if (action === 'delete') {
    if (data?.deleted !== sessionId) throw new Error('Context Ledger returned an unexpected response.');
    console.log(`Deleted session ${sessionId}.`);
    return;
  }
  // The export is the node-link JSON itself, escaped here as well as by the ledger.
  if (raw) {
    console.log(terminalJson(data));
    return;
  }
  if (action === 'graph' || action === 'artifact') {
    console.log(terminalJson(data));
    return;
  }
  console.log(action === 'search' ? terminalJson(data.sessions) : handoffMarkdown(data.session));
}

main().catch(error => {
  // The usage text is ours and spans lines; any other message is escaped onto one line, in
  // case it ever carries text from the command line or a file.
  console.error(error.message === usage ? usage : terminalLine(error.message));
  process.exitCode = 1;
});
