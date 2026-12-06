// Card F1: `ledger corrections [--project <slug>] [--json]`. Reads the ledger database
// read-only (as handoff --sign does, P3c), so it needs no running ledger and writes nothing.
import { parseArgs } from 'node:util';
import { correctionsReport, findCorrections, loadCatalogue } from '../../corrections.mjs';
import { ledgerDatabasePath } from '../../sign.mjs';
import { terminalJson } from '../../text.mjs';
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

export async function correctionsCommand(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { project: { type: 'string' }, json: { type: 'boolean', default: false } },
      allowPositionals: false,
      strict: true,
    }));
  } catch {
    throw new Error(usage);
  }
  const { isProjectSlug, projectSlugRule } = await import('../../store.mjs');
  if (values.project !== undefined && !isProjectSlug(values.project)) throw new Error('P' + projectSlugRule.slice(1));
  const catalogue = await loadCatalogue();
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
  console.log(values.json ? terminalJson(result) : correctionsReport(result));
}
