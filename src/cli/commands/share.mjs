// Card H20c: the parcel commands (share, receive, receive --from), moved from cli.mjs
// without changes apart from relative import paths. The relay client, parcel and store
// modules stay lazy imports, as they were in cli.mjs. `relay serve` stays in cli.mjs: it
// is the one listener scripts/check.mjs lets bind beyond loopback, and only in that file.
import { open } from 'node:fs/promises';
import { ledgerDatabasePath } from '../../sign.mjs';
import { terminalLabel } from '../../text.mjs';
import { openCurrentStore, plural, readSmallFile } from '../common.mjs';

/**
 * Card R1 (ADR-19): write a parcel for one stored graph: the packet, the lines it cites
 * after the secret scanner, and its artifacts. The ledger is read on one read-only
 * connection, and the file is new and for its owner only.
 */
export async function shareCommand(graphId, out, relay) {
  // Card R2: the relay is asked first, so nothing is read for a relay that is not there.
  let client;
  let origin;
  if (relay !== undefined) {
    client = await import('../../relay-client.mjs');
    origin = client.relayOrigin(relay);
    await client.checkRelay(origin);
  }
  const store = await openCurrentStore(ledgerDatabasePath(), 'share');
  const { buildParcel } = await import('../../parcel.mjs');
  const { InputError } = await import('../../errors.mjs');
  let built;
  let total;
  try {
    let graph;
    let session;
    try {
      graph = store.getGraph(graphId);
      session = graph && store.get(graph.packet.sessionId);
    } catch {
      throw new Error('Cannot read the ledger database.');
    }
    if (!graph || !session) throw new Error('Graph not found.');
    total = session.messages.length;
    try {
      built = buildParcel(graph, session);
    } catch (error) {
      // The parcel's own messages are fixed sentences; anything else may carry content.
      throw error instanceof InputError ? error : new Error('Cannot build a parcel for this graph.');
    }
  } finally {
    store.close();
  }
  let secret;
  if (origin === undefined) {
    let file;
    try {
      // wx: never replace a file, and never write through a link someone left at the path.
      file = await open(out, 'wx', 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('The output file already exists. Choose a new file.');
      if (error.code === 'ENOENT') throw new Error('The folder of the output file does not exist.');
      throw new Error('Cannot create the output file.');
    }
    try {
      await file.writeFile(built.text);
      await file.sync();
    } catch {
      throw new Error('Cannot write the output file. Delete what was written and try again.');
    } finally {
      await file.close();
    }
  } else {
    // Card R2 (ADR-20): sealed here with a key the relay never gets.
    secret = client.newSecret();
    await client.sendSealed(origin, secret, client.sealParcel(secret, built.text));
  }
  const lines = built.parcel.session.messages.length;
  console.log(`${origin === undefined ? `Parcel written to ${terminalLabel(out)}` : `Parcel sent to the relay at ${terminalLabel(origin)}`}\nGraph: ${graphId}\n` +
    `It carries the ${plural(lines, 'line')} the graph cites, of ${total} in the session.`);
  if (built.redacted > 0) {
    console.log(`${plural(built.redacted, 'possible secret')} in what it carries ${built.redacted === 1 ? 'was' : 'were'} replaced by [REDACTED] markers.`);
  }
  if (built.links > 0) {
    console.log(`This graph links to ${plural(built.links, 'other graph')}. The receiving ledger needs ${built.links === 1 ? 'it' : 'them'} first.`);
  }
  if (origin === undefined) {
    console.log('On the other machine, run: ledger receive <this file>');
    return;
  }
  // The code is the last line, alone, so it can be copied whole.
  console.log('Give this code to the other person over a channel you trust. Anyone who has it can read the parcel, so keep it secret.\n' +
    'On the other machine, run: ledger receive --from <code>\n' + client.formatCode(origin, secret));
  if (client.isLoopback(origin)) console.error('Note: the relay address is a loopback address, so only this machine can use this code.');
}

/** Card R1 (ADR-19): check a parcel file and store its graph and lines, all or nothing. */
export async function receiveCommand(filePath) {
  const { parseParcel } = await import('../../parcel.mjs');
  await storeParcel(parseParcel(await readSmallFile(filePath, 'Parcel')));
}

/**
 * Card R2 (ADR-20): fetch the sealed parcel a code names, open it with the code's secret,
 * and store it as a parcel file is stored. The relay's copy is deleted only once the
 * parcel is stored, so a parcel this ledger refuses can be tried again.
 */
export async function receiveFromCommand(code) {
  const client = await import('../../relay-client.mjs');
  const { origin, secret } = client.parseCode(code);
  const sealed = await client.fetchSealed(origin, secret);
  const { parseParcel } = await import('../../parcel.mjs');
  await storeParcel(parseParcel(client.openParcel(secret, sealed)));
  console.log(await client.deleteSealed(origin, secret)
    ? 'The relay says it deleted its sealed copy.'
    : 'The relay did not confirm that it deleted its sealed copy. A Context Ledger relay deletes a copy after 24 hours; a relay that is not one may keep it.');
}

/** A checked parcel into the ledger database: all of it, or nothing. */
async function storeParcel(parcel) {
  const { GraphInputError } = await import('../../graph.mjs');
  const { openStore, InputError, ConflictError } = await import('../../store.mjs');
  let store;
  try {
    store = openStore(ledgerDatabasePath());
  } catch (error) {
    // A newer file is refused in words that name no path; any other error may name one.
    throw new Error(error?.code === 'LEDGER_SCHEMA' ? error.message : 'Cannot open the ledger database.');
  }
  try {
    const { graph, session, added } = store.receiveParcel(parcel);
    const party = typeof graph.packet.party === 'string' ? ` of party ${terminalLabel(graph.packet.party)}` : '';
    console.log(`Received graph ${graph.id}${party} into project ${terminalLabel(session.project)}.`);
    console.log(session.excerpts === true
      ? `Session ${session.id}: ${plural(added, 'line')} added; it holds ${plural(session.messageCount, 'excerpt line')} received from another machine.`
      : `Session ${session.id} was already imported here, so no line was added.`);
  } catch (error) {
    // Store, parcel and graph messages are fixed sentences; anything else may carry content.
    throw error instanceof InputError || error instanceof ConflictError || error instanceof GraphInputError ? error : new Error('The parcel was not stored.');
  } finally {
    try { store.close(); } catch { /* the result or error above is what matters */ }
  }
}
