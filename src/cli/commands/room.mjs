// Card R3 (ADR-24): `ledger room push|pull|status|forget|renew-origin`. Push and status read
// the ledger on one read-only connection; pull, forget and renew-origin write in one
// transaction. Files and relays work as R1's share and R2's relay do. Errors are fixed
// sentences; output is escaped.
import { lstat, open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { InputError } from '../../errors.mjs';
import { serializeParcel } from '../../parcel.mjs';
import { parseRoomUpdate } from '../../room-update.mjs';
import { ledgerDatabasePath } from '../../sign.mjs';
import { terminalLabel } from '../../text.mjs';
import { openCurrentStore, plural, readSmallFile } from '../common.mjs';

const usage = 'Usage: npm run ledger -- room push <room-id> --out <new-file> | --relay <relay-url> [--full] [--as <party>]\n' +
  '       npm run ledger -- room pull <update-file> | --from <code> [--as <party>]\n' +
  '       npm run ledger -- room status <room-id>\n' +
  '       npm run ledger -- room forget <room-id> --origin <origin> | --own-party\n' +
  '       npm run ledger -- room renew-origin';
const hex = length => new RegExp(`^[a-f0-9]{${length}}$`, 'u');

/** The command a person typed after `room`, or an Error with the usage text. */
export function roomSyncArgs(args) {
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: true, strict: true, options: {
      out: { type: 'string' }, relay: { type: 'string' }, full: { type: 'boolean' }, from: { type: 'string' }, as: { type: 'string' }, origin: { type: 'string' }, 'own-party': { type: 'boolean' },
    } });
  } catch {
    throw new Error(usage);
  }
  const { values, positionals } = parsed;
  const only = (...names) => Object.keys(values).every(name => names.includes(name));
  const as = values.as;
  if (as === '') throw new Error(usage);
  if (args[0] === 'push' && only('out', 'relay', 'full', 'as') && positionals.length === 1 && hex(64).test(positionals[0])
    && (values.out === undefined) !== (values.relay === undefined) && (values.out ?? values.relay) !== '') {
    return { action: 'push', roomId: positionals[0], out: values.out, relay: values.relay, full: values.full === true, as };
  }
  if (args[0] === 'pull' && only('from', 'as')) {
    if (values.from && positionals.length === 0) return { action: 'pull', code: values.from, as };
    if (values.from === undefined && positionals.length === 1 && positionals[0] !== '') return { action: 'pull', filePath: positionals[0], as };
  }
  if (args[0] === 'status' && only() && positionals.length === 1 && hex(64).test(positionals[0])) return { action: 'status', roomId: positionals[0] };
  if (args[0] === 'forget' && only('origin') && positionals.length === 1 && hex(64).test(positionals[0]) && hex(32).test(values.origin ?? '')) {
    return { action: 'forget', roomId: positionals[0], origin: values.origin };
  }
  if (args[0] === 'forget' && only('own-party') && values['own-party'] === true && positionals.length === 1 && hex(64).test(positionals[0])) {
    return { action: 'forget-self', roomId: positionals[0] };
  }
  if (args[0] === 'renew-origin' && only() && positionals.length === 0) return { action: 'renew-origin' };
  throw new Error(usage);
}

/** The ledger opened for writing; it must already exist. */
async function openWritable() {
  const path = ledgerDatabasePath();
  try {
    await lstat(path);
  } catch {
    throw new Error('No ledger database. Import a session first, or set CONTEXT_LEDGER_DB.');
  }
  const { openStore } = await import('../../store.mjs');
  try {
    return openStore(path);
  } catch (error) {
    throw new Error(error?.code === 'LEDGER_SCHEMA' ? error.message : 'Cannot open the ledger database.');
  }
}

/** Runs `work` on a ledger and closes it; anything but a fixed sentence becomes `failed`. */
async function withLedger(ledger, work, failed) {
  try {
    return await work(ledger);
  } catch (error) {
    throw error instanceof InputError ? error : new Error(failed);
  } finally {
    ledger.close();
  }
}

async function writeNewFile(out, text) {
  let file;
  try {
    // wx: never replace a file, and never write through a link someone left at the path.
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
}

async function push({ roomId, out, relay, full, as }) {
  let client;
  let origin;
  if (relay !== undefined) {
    client = await import('../../relay-client.mjs');
    origin = client.relayOrigin(relay);
    await client.checkRelay(origin);
  }
  const ledger = await openCurrentStore(ledgerDatabasePath(), 'push');
  const built = await withLedger(ledger, store => store.buildRoomUpdate(roomId, { full, as }), 'Cannot build an update for this room.');
  const text = serializeParcel(built.update);
  let secret;
  if (origin === undefined) {
    await writeNewFile(out, text);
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
  if (withheld > 0) console.log(`${plural(withheld, 'review event')} whose label or reviewer looks like a credential ${withheld === 1 ? 'goes' : 'go'} as a hash only.`);
  if (origin === undefined) {
    console.log('On the other machine, run: ledger room pull <this file>');
    return;
  }
  console.log('Give this code to the other person over a channel you trust. Anyone who has it can read the update, so keep it secret.\n' +
    'On the other machine, run: ledger room pull --from <code>\n' + client.formatCode(origin, secret));
  if (client.isLoopback(origin)) console.error('Note: the relay address is a loopback address, so only this machine can use this code.');
}

async function store(update, as) {
  const { room, choices, reviews } = await withLedger(await openWritable(), ledger => ledger.receiveRoomUpdate(update, { as }), 'The room update was not stored.');
  const agreed = room.proposals.filter(proposal => proposal.state === 'agreed').length;
  const disputed = room.proposals.filter(proposal => proposal.state === 'disputed').length;
  console.log(`Room ${room.id}: ${plural(choices, 'choice')} and ${plural(reviews, 'review event')} from another machine added.\n` +
    `Agreed here: ${agreed} of ${plural(room.proposals.length, 'proposal')}${disputed > 0 ? `; ${disputed} disputed (the two machines recorded different choices for one party)` : ''}.`);
}

async function pull({ filePath, code, as }) {
  if (code === undefined) return store(parseRoomUpdate(await readSmallFile(filePath, 'Room update')), as);
  const client = await import('../../relay-client.mjs');
  const { origin, secret } = client.parseCode(code);
  const sealed = await client.fetchSealed(origin, secret);
  // The relay's copy is deleted only once the update is stored, so a refused one can be tried again.
  await store(parseRoomUpdate(client.openParcel(secret, sealed)), as);
  console.log(await client.deleteSealed(origin, secret)
    ? 'The relay says it deleted its sealed copy.'
    : 'The relay did not confirm that it deleted its sealed copy. A Context Ledger relay deletes a copy after 24 hours; a relay that is not one may keep it.');
}

async function status({ roomId }) {
  const found = await withLedger(await openCurrentStore(ledgerDatabasePath(), 'run room status'), ledger => ledger.roomSyncStatus(roomId), 'Cannot read the room.');
  const lines = [`This ledger's origin: ${found.origin}`,
    found.self === null ? 'This machine has not recorded its own party here yet.' : `This machine's own party here: ${terminalLabel(found.self)}`];
  if (found.peers.length === 0) lines.push('No updates from another machine yet.');
  for (const [index, peer] of found.peers.entries()) {
    lines.push(`${index === 0 ? 'Heard from last' : 'Earlier'}: origin ${peer.origin}, ${plural(peer.choices, 'choice')} and ${plural(peer.reviews, 'review event')}`);
  }
  for (const origin of found.forgotten) lines.push(`Forgotten: origin ${origin}`);
  console.log(lines.join('\n'));
}

/** Runs `ledger room ...`. */
export async function roomSyncCommand(args) {
  const command = roomSyncArgs(args);
  if (command.action === 'push') return push(command);
  if (command.action === 'pull') return pull(command);
  if (command.action === 'status') return status(command);
  if (command.action === 'forget-self') {
    const forgot = await withLedger(await openWritable(), ledger => ledger.forgetRoomSelf(command.roomId), 'Nothing was forgotten.');
    console.log(forgot ? 'This machine no longer records its own party in this room. The next pull records it again; name it with --as where the parcels cannot tell.'
      : 'This machine had not recorded its own party in this room.');
    return;
  }
  if (command.action === 'forget') {
    const dropped = await withLedger(await openWritable(), ledger => ledger.forgetRoomOrigin(command.roomId, command.origin), 'Nothing was forgotten.');
    console.log(`Forgot origin ${command.origin} in room ${command.roomId} (${plural(dropped, 'row')} removed). Updates from it are refused from now on.`);
    return;
  }
  const id = await withLedger(await openWritable(), ledger => ledger.renewOrigin(), 'The origin was not renewed.');
  console.log(`This ledger's new origin: ${id}\nOn the other machine, forget the old one: ledger room forget <room-id> --origin <old origin> (ledger room status shows it). Then push as usual.`);
}
