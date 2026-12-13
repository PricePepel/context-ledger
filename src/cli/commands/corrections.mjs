// Card F1: `ledger corrections [--project <slug>] [--json]`. Reads the ledger database
// read-only (as handoff --sign does, P3c), so it needs no running ledger and writes nothing.
// Card F2: `--draft <kind> --out <new folder>` writes drafts for one repeated kind there.
// Card F4: `--effect [--routes <file>]` reports whether each routed kind stopped coming back.
import { lstatSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { draftFiles, markerIn, unfinished, writeDraft } from '../../corrections-draft.mjs';
import { customRoutes, effectOf, effectReport, loadRoutes, shippedRoutes } from '../../corrections-effect.mjs';
import { correctionsReport, findCorrections, loadCatalogue } from '../../corrections.mjs';
import { ledgerDatabasePath } from '../../sign.mjs';
import { terminalJson, terminalLine } from '../../text.mjs';
import { openCurrentStore } from '../common.mjs';
import { usage } from '../usage.mjs';

/**
 * The sessions to scan, newest first, one transcript at a time (Codex round 4): what stays in
 * memory is the list of summaries, one session's messages and the citations found so far.
 * Throws on a broken row; the command turns that into a fixed message.
 */
export function* storedSessions(store, project, summaries = store.list('', undefined, project)) {
  // A session to skip is skipped before its messages are decoded, so its rows cannot fail the scan
  // (Codex round 8); the same checks run again on the detail read below.
  const skipped = session => (project !== undefined && session.project !== project) || session.excerpts;
  for (const summary of summaries) {
    if (skipped(summary)) continue;
    const session = store.get(summary.id);
    if (!session) continue;
    // Judged on the detail row, not the list: a session deleted and imported again into another
    // project between the two reads keeps its ID, and a parcel can arrive for it (Codex round 6).
    // A session received in a parcel holds only cited lines (R1), so two stored messages next to
    // each other need not have been next to each other: skip it, or a gap reads as a reply (Codex round 5).
    if (skipped(session)) continue;
    // Valid JSON of the wrong type (null, an object) is a broken row too, not a message to skip (Codex round 2).
    if (!Array.isArray(session.messages) || !session.messages.every(message => typeof message.text === 'string')) {
      throw new Error('broken row');
    }
    yield session;
  }
}

/**
 * Card F4 (Codex round 1 after merge): one read of the session list gives the scan its order
 * and eligibility and gives the report its full order and newest ID, so an import, or a delete
 * and import again, by another process during the scan cannot put a session in two places or
 * name a newest session the scan never saw. A session read after the list is the transcript it
 * was listed as (an imported session's ID is the hash of its transcript), one deleted since is
 * skipped, and one moved to another project or completed from a parcel is judged on the detail
 * read (storedSessions). The store has no read transaction across calls, so this is the snapshot.
 * Returns findCorrections's result, every session ID newest import first, and the IDs scanned.
 * Only --effect needs the whole ledger's order (Codex round 2): without whole, the list is the
 * project's alone, as F1 reads it, so a scoped report or draft does not sort the whole ledger,
 * and order is then the scoped list.
 */
export function scanLedger(store, catalogue, project, { whole = true } = {}) {
  const listed = store.list('', undefined, whole ? undefined : project);
  const counted = new Set();
  const scanned = (function* () {
    for (const session of storedSessions(store, project, listed)) {
      counted.add(session.id);
      yield session;
    }
  })();
  const result = findCorrections(scanned, catalogue);
  return { result, order: listed.map(summary => summary.id), counted };
}

// What a stat finds at path, or undefined when nothing is there, including when a folder on
// the way is a file (ENOTDIR), so the command can say which in its own words.
function entryAt(stat, path) {
  try {
    return stat(path, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/** open is the store opener, replaceable only so a test can watch the reads (Codex round 2); the default is the read-only one. */
export async function correctionsCommand(args, { open } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { project: { type: 'string' }, json: { type: 'boolean', default: false }, draft: { type: 'string' }, out: { type: 'string' }, effect: { type: 'boolean', default: false }, routes: { type: 'string' } },
      allowPositionals: false,
      strict: true,
    }));
  } catch {
    throw new Error(usage);
  }
  const { isProjectSlug, projectSlugRule } = await import('../../store.mjs');
  if (values.project !== undefined && !isProjectSlug(values.project)) throw new Error('P' + projectSlugRule.slice(1));
  // --draft and --out come together, and a draft prints a file list, not JSON.
  if ((values.draft === undefined) !== (values.out === undefined) || (values.draft !== undefined && values.json)) throw new Error(usage);
  // --effect reads; it does not combine with a draft, and --routes needs it.
  if ((values.effect && values.draft !== undefined) || (values.effect && values.out !== undefined) || (!values.effect && values.routes !== undefined)) throw new Error(usage);
  const catalogue = await loadCatalogue();
  const routesName = values.routes === undefined ? shippedRoutes : customRoutes;
  const routes = values.effect ? await loadRoutes(new Set(catalogue.kinds.map(kind => kind.id)), values.routes === undefined ? undefined : pathToFileURL(resolve(values.routes)), routesName) : undefined;
  const catalogueKind = values.draft === undefined ? undefined : catalogue.kinds.find(kind => kind.id === values.draft);
  let out;
  if (values.draft !== undefined) {
    // Everything that can be refused is refused before the ledger is read.
    if (!catalogueKind) throw new Error(`No kind ${terminalLine(values.draft)} in the correction catalogue.`);
    out = resolve(values.out);
    // lstat, not exists: a link whose target is missing is still something at out (code-reviewer round).
    const existing = entryAt(lstatSync, out);
    if (existing) {
      // A folder a killed draft left behind says so; it is never removed for the person (Codex round 3).
      if (existing.isDirectory() && markerIn(out)) throw new Error(`${terminalLine(out)} holds a draft that was not finished (${unfinished}); move out any file of your own, then delete that folder and run the command again, or choose a new folder.`);
      throw new Error(`${terminalLine(out)} already exists; choose a new folder.`);
    }
    const parent = entryAt(statSync, dirname(out));
    if (!parent) throw new Error(`The parent folder does not exist: ${terminalLine(dirname(out))}`);
    if (!parent.isDirectory()) throw new Error(`The parent of the output folder is not a folder: ${terminalLine(dirname(out))}`);
  }
  const store = open ? await open(ledgerDatabasePath()) : await openCurrentStore(ledgerDatabasePath(), 'run ledger corrections');
  // order is every session ID in the ledger, newest import first: a marker may name a session
  // the scan skips (another project, a parcel), and the newest ID printed must be valid without
  // a filter. counted is the IDs scanned, the only ones counted (card F4).
  let result, order, counted;
  try {
    ({ result, order, counted } = scanLedger(store, catalogue, values.project, { whole: values.effect }));
  } catch {
    // A fixed message, as handoff --sign gives: a broken row's error could quote stored text (Codex round 1).
    throw new Error('Cannot read the ledger database.');
  } finally {
    store.close();
  }
  if (values.effect) {
    const effects = effectOf(order, result, routes, counted);
    console.log(values.json ? terminalJson({ sessions: result.sessions, effects, newest: order[0] ?? null }) : effectReport(effects, order[0], routesName));
    return;
  }
  if (values.draft === undefined) {
    console.log(values.json ? terminalJson(result) : correctionsReport(result));
    return;
  }
  const kind = result.kinds.find(entry => entry.id === values.draft);
  if (!kind) throw new Error(`No correction of kind ${values.draft} was found.`);
  const sessions = `${kind.sessions} session${kind.sessions === 1 ? '' : 's'}`;
  if (!kind.repeated) throw new Error(`Kind ${values.draft} was seen in ${sessions} only; only a kind seen in two or more can be drafted.`);
  // A kind's own signals sort corrections into it as its terms do, so the draft names and matches both (Codex round 9).
  const files = draftFiles(kind, [...new Set([...catalogueKind.terms, ...catalogueKind.signals])]);
  writeDraft(out, files);
  console.log(terminalLine(`corrections: drafted ${kind.id} (${kind.corrections} correction${kind.corrections === 1 ? '' : 's'} in ${sessions}) in ${out}`));
  for (const path of files.keys()) console.log(terminalLine(`  ${path}`));
}
