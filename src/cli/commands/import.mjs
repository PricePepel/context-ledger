// Card H20e: the import commands (`import --provider`, `import-t3`), moved from cli.mjs
// without edits apart from the relative paths of the lazy imports. The store and the T3
// reader stay lazy imports, so loading this module does not load node:sqlite.
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { terminalJson } from '../../text.mjs';
import { clientDeadlineMs } from '../../lock-wait.mjs';
import { clientToken } from '../../token.mjs';
import { exposedToken, ledgerPort, noToken, refusedToken, tokenForOtherPort } from '../ledger.mjs';
import { usage } from '../usage.mjs';

/**
 * Card I1: import a transcript file straight into the ledger database, read as a stream,
 * so files over the 8 MiB HTTP limit can be imported. The server need not be running.
 */
export async function importFile(provider, filePath) {
  const { openStore, InputError } = await import('../../store.mjs');
  let store;
  try {
    store = openStore(process.env.CONTEXT_LEDGER_DB ?? '.context-ledger/ledger.sqlite');
  } catch {
    // The underlying error names the database path, so it is not shown.
    throw new Error('Cannot open the ledger database.');
  }
  try {
    const { skipped, ...session } = await store.importTranscriptFile({ provider, path: filePath });
    console.log(terminalJson(skipped ? { session, skipped } : { session }));
  } catch (error) {
    // Store messages are fixed sentences; anything else may carry a path, so it is not shown.
    throw error instanceof InputError ? error : new Error('Import failed.');
  } finally {
    try { store.close(); } catch { /* the import result or error above is what matters */ }
  }
}

// Messages the store can give for an import (src/store.mjs). Any other text from the
// server is replaced by a fixed sentence, so the CLI never prints what it did not write.
const knownImportProblems = new Set([
  'No supported conversation messages found.',
  'Invalid transcript file name.',
  'Transcript must be JSONL text.',
]);

/** One import request. Returns { session }, { refused }, or { lost, reached } when the outcome is unknown. */
async function postImport(port, request, maxBytes, auth) {
  const origin = `http://127.0.0.1:${port}`;
  const body = JSON.stringify(request);
  if (Buffer.byteLength(body) > maxBytes) return { refused: 'This T3 thread is larger than the 8 MiB import limit.' };
  let response;
  let text;
  try {
    response = await fetch(origin + '/api/import', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json', Origin: origin },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(clientDeadlineMs),
    });
    // Reading the body is part of the exchange: a drop here leaves the outcome unknown.
    text = await response.text();
  } catch {
    return { lost: true, reached: response !== undefined };
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Handled below as an unexpected response.
  }
  if (response.status === 401) return { refused: refusedToken };
  if (response.status === 413) return { refused: 'This T3 thread is larger than the 8 MiB import limit.' };
  if (response.status === 400) {
    const problem = data?.error;
    return { refused: knownImportProblems.has(problem) ? problem : 'Context Ledger refused this T3 thread.' };
  }
  if (!response.ok) return { refused: `Context Ledger returned HTTP ${response.status}.` };
  // The store names a session by this hash (src/store.mjs). It keeps the source of the first
  // import of the same transcript, so the source is not compared.
  const expectedId = createHash('sha256').update(`${request.provider}\0`).update(request.transcript).digest('hex');
  const session = data?.session;
  if (session?.id !== expectedId || session.provider !== request.provider || typeof session.source !== 'string') {
    return { refused: 'Context Ledger returned an unexpected response.' };
  }
  return { session };
}

// Imports T3 Code threads from a copy of T3's database that the person names. Read-only;
// the copy is never looked for (src/t3code.mjs, docs/evals/D3.md D3).
export async function importT3(args) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: { thread: { type: 'string' }, list: { type: 'boolean' } },
      allowPositionals: true,
    });
  } catch {
    throw new Error(usage);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) throw new Error(usage);
  // Loaded here so the other commands do not load node:sqlite and print its warning.
  const { maxImportBytes, openT3Copy, threadIdPattern } = await import('../../t3code.mjs');
  if (values.thread !== undefined && !threadIdPattern.test(values.thread)) {
    throw new Error('A T3 thread ID is 1 to 128 letters, digits, hyphens or underscores.');
  }
  const port = values.list ? undefined : ledgerPort();
  const unreachable = `Cannot reach Context Ledger on port ${port}. Start it with npm start.`;
  // P1e: transcripts go only to the port the token file names, so they never reach a
  // listener that is not known to be the ledger. The token is read before the first send.
  let auth;
  const tokenAuth = async () => {
    const { token, otherPort, exposed } = await clientToken(port);
    if (exposed) throw new Error(exposedToken);
    if (token === undefined) throw new Error(otherPort !== undefined ? tokenForOtherPort(otherPort) : noToken);
    return { Authorization: `Bearer ${token}` };
  };

  const copy = openT3Copy(positionals[0]);
  try {
    const threads = copy.threads(values.thread);
    if (values.list) {
      console.log(terminalJson(threads.map(thread => copy.summary(thread))));
      return;
    }
    const imported = [];
    const refused = [];
    const unknown = [];
    let answered = false;
    for (const [index, thread] of threads.entries()) {
      const request = copy.importRequest(thread);
      if (!request.refusal) auth ??= await tokenAuth();
      const result = request.refusal ? { refused: request.refusal } : await postImport(port, request, maxImportBytes, auth);
      if (result.lost) {
        if (!answered && !result.reached) throw new Error(unreachable);
        // The server may have stored it before the connection dropped. Importing again is
        // safe: the same thread gives the same session.
        unknown.push({ thread: thread.id, unknown: 'The connection to Context Ledger was lost; this thread may not be imported.' });
        for (const rest of threads.slice(index + 1)) unknown.push({ thread: rest.id, unknown: 'Not tried after the connection was lost.' });
        break;
      }
      if (!request.refusal) answered = true;
      if (result.session) imported.push({ thread: thread.id, agent: request.provider, session: result.session });
      else refused.push({ thread: thread.id, refused: result.refused });
    }
    if (values.thread !== undefined && refused.length > 0) throw new Error(refused[0].refused);
    console.log(terminalJson({ imported, refused, ...(unknown.length ? { unknown } : {}) }));
    if (unknown.length > 0) console.error(unreachable + ' Run the same import again to finish; it does not import a thread twice.');
    if (refused.length > 0 || unknown.length > 0) process.exitCode = 1;
  } finally {
    copy.close();
  }
}
