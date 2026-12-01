// Card R3 (ADR-24): `ledger room push` and `ledger room pull`. Push reads the ledger on one
// read-only connection; pull stores an update in one transaction. Files and relays work as
// R1's share and R2's relay do. Errors are fixed sentences; output is escaped.
import { constants, lstat, open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { InputError } from '../../errors.mjs';
import { serializeParcel } from '../../parcel.mjs';
import { maxUpdateBytes, parseRoomUpdate } from '../../room-sync.mjs';
import { ledgerDatabasePath } from '../../sign.mjs';
import { terminalLabel } from '../../text.mjs';

const usage = 'Usage: npm run ledger -- room push <room-id> --out <new-file> | --relay <relay-url> [--full]\n' +
  '       npm run ledger -- room pull <update-file> | --from <code> [--replace]';
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The command a person typed after `room`, or an Error with the usage text. */
export function roomSyncArgs(args) {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: true, strict: true,
      options: { out: { type: 'string' }, relay: { type: 'string' }, full: { type: 'boolean' }, from: { type: 'string' }, replace: { type: 'boolean' } } });
  } catch {
    throw new Error(usage);
  }
  const { values, positionals } = parsed;
  if (args[0] === 'push' && positionals.length === 1 && /^[a-f0-9]{64}$/u.test(positionals[0]) && values.from === undefined && values.replace === undefined
    && (values.out === undefined) !== (values.relay === undefined) && (values.out ?? values.relay) !== '') {
    return { action: 'push', roomId: positionals[0], out: values.out, relay: values.relay, full: values.full === true };
  }
  if (args[0] === 'pull' && values.out === undefined && values.relay === undefined && values.full === undefined) {
    const replace = values.replace === true;
    if (values.from && positionals.length === 0) return { action: 'pull', code: values.from, replace };
    if (values.from === undefined && positionals.length === 1 && positionals[0] !== '') return { action: 'pull', filePath: positionals[0], replace };
  }
  throw new Error(usage);
}

async function openLedger(readOnly) {
  const path = ledgerDatabasePath();
  try {
    await lstat(path);
  } catch {
    throw new Error('No ledger database. Import a session first, or set CONTEXT_LEDGER_DB.');
  }
  const { openStore } = await import('../../store.mjs');
  try {
    return openStore(path, { readOnly });
  } catch (error) {
    if (error?.code === 'LEDGER_SCHEMA' && error.message.includes('newer')) throw new Error(error.message);
    if (error?.code === 'LEDGER_SCHEMA') throw new Error('This ledger database has an older schema. Start Context Ledger once with npm start to upgrade it, then push again.');
    throw new Error('Cannot open the ledger database.');
  }
}

async function readUpdateFile(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    if (!(await file.stat()).isFile()) throw new InputError('A room update must be a regular file.');
    const buffer = Buffer.allocUnsafe(maxUpdateBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    return buffer.subarray(0, size);
  } catch (error) {
    if (error.code) throw new Error('Cannot read the room update file.');
    throw error;
  } finally {
    await file?.close();
  }
}

async function push(roomId, out, relay, full) {
  let client;
  let origin;
  if (relay !== undefined) {
    client = await import('../../relay-client.mjs');
    origin = client.relayOrigin(relay);
    await client.checkRelay(origin);
  }
  const store = await openLedger(true);
  let built;
  try {
    built = store.buildRoomUpdate(roomId, { full });
  } catch (error) {
    throw error instanceof InputError ? error : new Error('Cannot build an update for this room.');
  } finally {
    store.close();
  }
  const text = serializeParcel(built.update);
  let secret;
  if (origin === undefined) {
    let file;
    try {
      file = await open(out, 'wx', 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('The output file already exists. Choose a new file.');
      throw new Error('Cannot create the output file.');
    }
    try {
      await file.writeFile(text);
      await file.sync();
    } catch {
      throw new Error('Cannot write the output file. Delete what was written and try again.');
    } finally {
      await file.close();
    }
  } else {
    secret = client.newSecret();
    await client.sendSealed(origin, secret, client.sealParcel(secret, text));
  }
  const { update, withheld, more } = built;
  console.log(`${origin === undefined ? `Room update written to ${terminalLabel(out)}` : `Room update sent to the relay at ${terminalLabel(origin)}`}\n` +
    `Room: ${roomId}\nIt carries ${plural(update.choices.length, 'choice')} of party ${terminalLabel(update.party)} and ${plural(update.reviews.length, 'review event')}.`);
  if (update.since.choices > 0 || update.since.reviews > 0) {
    console.log('It starts after what the other machine said it holds. To send everything, push with --full.');
  }
  if (more) console.log('There is more to send: push again once the other machine has pulled this update and pushed back to this one.');
  if (withheld > 0) console.log(`${plural(withheld, 'review event')} whose label or reviewer looks like a credential ${withheld === 1 ? 'was' : 'were'} left out.`);
  if (origin === undefined) {
    console.log('On the other machine, run: ledger room pull <this file>');
    return;
  }
  console.log('Give this code to the other person over a channel you trust. Anyone who has it can read the update, so keep it secret.\n' +
    'On the other machine, run: ledger room pull --from <code>\n' + client.formatCode(origin, secret));
  if (client.isLoopback(origin)) console.error('Note: the relay address is a loopback address, so only this machine can use this code.');
}

async function store(update, replace) {
  const ledger = await openLedger(false);
  try {
    const { room, choices, reviews } = ledger.receiveRoomUpdate(update, { replace });
    const agreed = room.proposals.filter(proposal => proposal.state === 'agreed').length;
    const disputed = room.proposals.filter(proposal => proposal.state === 'disputed').length;
    console.log(`Room ${room.id}: ${plural(choices, 'choice')} and ${plural(reviews, 'review event')} from another machine added.\n` +
      `Agreed here: ${agreed} of ${plural(room.proposals.length, 'proposal')}${disputed > 0 ? `; ${disputed} disputed (the two machines recorded different choices for one party)` : ''}.`);
  } catch (error) {
    throw error instanceof InputError ? error : new Error('The room update was not stored.');
  } finally {
    ledger.close();
  }
}

async function pull(filePath, code, replace) {
  if (code === undefined) return store(parseRoomUpdate(await readUpdateFile(filePath)), replace);
  const client = await import('../../relay-client.mjs');
  const { origin, secret } = client.parseCode(code);
  const sealed = await client.fetchSealed(origin, secret);
  await store(parseRoomUpdate(client.openParcel(secret, sealed)), replace);
  console.log(await client.deleteSealed(origin, secret)
    ? 'The relay says it deleted its sealed copy.'
    : 'The relay did not confirm that it deleted its sealed copy. A Context Ledger relay deletes a copy after 24 hours; a relay that is not one may keep it.');
}

/** Runs `ledger room push|pull ...`. */
export async function roomSyncCommand(args) {
  const command = roomSyncArgs(args);
  return command.action === 'push' ? push(command.roomId, command.out, command.relay, command.full) : pull(command.filePath, command.code, command.replace);
}
