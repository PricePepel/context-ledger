// Card F1: `ledger corrections [--project <slug>] [--json]`. Reads the ledger database
// read-only (as handoff --sign does, P3c), so it needs no running ledger and writes nothing.
// Card F2: `--draft <kind> --out <new folder>` writes drafts for one repeated kind there.
import { lstatSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { draftFiles, writeDraft } from '../../corrections-draft.mjs';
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
export function* storedSessions(store, project) {
  // A session to skip is skipped before its messages are decoded, so its rows cannot fail the scan
  // (Codex round 8); the same checks run again on the detail read below.
  const skipped = session => (project !== undefined && session.project !== project) || session.excerpts;
  for (const summary of store.list('', undefined, project)) {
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

export async function correctionsCommand(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { project: { type: 'string' }, json: { type: 'boolean', default: false }, draft: { type: 'string' }, out: { type: 'string' } },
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
  const catalogue = await loadCatalogue();
  const catalogueKind = values.draft === undefined ? undefined : catalogue.kinds.find(kind => kind.id === values.draft);
  let out;
  if (values.draft !== undefined) {
    // Everything that can be refused is refused before the ledger is read.
    if (!catalogueKind) throw new Error(`No kind ${terminalLine(values.draft)} in the correction catalogue.`);
    out = resolve(values.out);
    // lstat, not exists: a link whose target is missing is still something at out (code-reviewer round).
    if (entryAt(lstatSync, out)) throw new Error(`${terminalLine(out)} already exists; choose a new folder.`);
    const parent = entryAt(statSync, dirname(out));
    if (!parent) throw new Error(`The parent folder does not exist: ${terminalLine(dirname(out))}`);
    if (!parent.isDirectory()) throw new Error(`The parent of the output folder is not a folder: ${terminalLine(dirname(out))}`);
  }
  const store = await openCurrentStore(ledgerDatabasePath(), 'run ledger corrections');
  let result;
  try {
    result = findCorrections(storedSessions(store, values.project), catalogue);
  } catch {
    // A fixed message, as handoff --sign gives: a broken row's error could quote stored text (Codex round 1).
    throw new Error('Cannot read the ledger database.');
  } finally {
    store.close();
  }
  if (values.draft === undefined) {
    console.log(values.json ? terminalJson(result) : correctionsReport(result));
    return;
  }
  const kind = result.kinds.find(entry => entry.id === values.draft);
  if (!kind) throw new Error(`No correction of kind ${values.draft} was found.`);
  const sessions = `${kind.sessions} session${kind.sessions === 1 ? '' : 's'}`;
  if (!kind.repeated) throw new Error(`Kind ${values.draft} was seen in ${sessions} only; only a kind seen in two or more can be drafted.`);
  const files = draftFiles(kind, catalogueKind.terms);
  writeDraft(out, files);
  console.log(terminalLine(`corrections: drafted ${kind.id} (${kind.corrections} correction${kind.corrections === 1 ? '' : 's'} in ${sessions}) in ${out}`));
  for (const path of files.keys()) console.log(terminalLine(`  ${path}`));
}
