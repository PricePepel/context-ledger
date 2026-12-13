// Card F1: shared synthetic fixtures for the ledger corrections tests (AGENTS.md section 5).
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadCatalogue } from '../../src/corrections.mjs';
import { openStore } from '../../src/store.mjs';

export const execute = promisify(execFile);
export const cp = (...points) => String.fromCodePoint(...points);
export const catalogue = await loadCatalogue();

export const claudeLines = turns => turns.map(([role, text]) => JSON.stringify({ type: role, message: { role, content: text } })).join('\n');

export function ledgerWith(sessions) {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-f1-'));
  const path = join(dir, 'ledger.sqlite');
  const store = openStore(path);
  sessions.forEach(({ turns, project }, index) => store.importTranscript({ provider: 'claude', source: `s${index}.jsonl`, transcript: claudeLines(turns), project }));
  store.close();
  return { dir, path };
}

export const run = (path, args = []) => execute(process.execPath, ['src/cli.mjs', 'corrections', ...args], { env: { ...process.env, CONTEXT_LEDGER_DB: path } });

// Each message gets its own key, as imports give one (card F6 counts a key seen in two sessions once).
let keys = 0;
export const user = text => ({ role: 'user', text, line: 1, key: `k${(keys += 1)}` });
export const assistant = { role: 'assistant', text: 'Done.', line: 0, key: 'a' };
