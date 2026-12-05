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
  let sessions;
  try {
    sessions = store.list('', undefined, values.project).map(summary => store.get(summary.id)).filter(Boolean);
    // Valid JSON of the wrong type (null, an object) is a broken row too, not a message to skip (Codex round 2).
    if (!sessions.every(session => Array.isArray(session.messages) && session.messages.every(message => typeof message.text === 'string'))) {
      throw new Error('broken row');
    }
  } catch {
    // A fixed message, as handoff --sign gives: a broken row's error could quote stored text (Codex round 1).
    throw new Error('Cannot read the ledger database.');
  } finally {
    store.close();
  }
  const result = findCorrections(sessions, catalogue);
  console.log(values.json ? terminalJson(result) : correctionsReport(result));
}
