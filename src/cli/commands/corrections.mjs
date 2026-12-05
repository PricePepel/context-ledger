// Card F1: `ledger corrections [--project <slug>] [--json]`. Reads the ledger database
// read-only (as handoff --sign does, P3c), so it needs no running ledger and writes nothing.
import { parseArgs } from 'node:util';
import { correctionsReport, findCorrections, loadCatalogue } from '../../corrections.mjs';
import { ledgerDatabasePath } from '../../sign.mjs';
import { terminalJson } from '../../text.mjs';
import { openCurrentStore } from '../common.mjs';
import { usage } from '../usage.mjs';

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
  // One transcript at a time (Codex round 4): what stays in memory is the list of summaries,
  // one session's messages and the citations found so far.
  function* sessions() {
    for (const summary of store.list('', undefined, values.project)) {
      // A session received in a parcel holds only cited lines (R1), so two stored messages next to
      // each other need not have been next to each other: skip it, or a gap reads as a reply (Codex round 5).
      if (summary.excerpts) continue;
      const session = store.get(summary.id);
      if (!session) continue;
      // Valid JSON of the wrong type (null, an object) is a broken row too, not a message to skip (Codex round 2).
      if (!Array.isArray(session.messages) || !session.messages.every(message => typeof message.text === 'string')) {
        throw new Error('broken row');
      }
      yield session;
    }
  }
  let result;
  try {
    result = findCorrections(sessions(), catalogue);
  } catch {
    // A fixed message, as handoff --sign gives: a broken row's error could quote stored text (Codex round 1).
    throw new Error('Cannot read the ledger database.');
  } finally {
    store.close();
  }
  console.log(values.json ? terminalJson(result) : correctionsReport(result));
}
