// Card F2: shared synthetic fixtures for the ledger corrections --draft tests (AGENTS.md section 5).
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { cp } from './corrections-fixtures.mjs';

export const execute = promisify(execFile);
export const marker = 'SECRET-EXCERPT-TEXT';
export const kindOf = (id, home, extra = {}) => ({
  id, label: 'Unsafe text output', home, repeated: true, corrections: 3, sessions: 2,
  citations: [
    { sessionId: 'abcdef0123456789', key: 'k1', line: 4, excerpt: `${marker} one` },
    { sessionId: 'fedcba9876543210', key: 'k2', line: 9, excerpt: `${marker} two` },
    { sessionId: `bad${cp(0x1b)}id;rm`, key: 'k3', line: 2, excerpt: `${marker} three` },
  ],
  ...extra,
});
export const terms = ['innerhtml', 'escape'];
// A nested node --test reports to the parent runner unless this is cleared.
const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
export const childEnv = env;
export const scratch = t => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-f2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
export const writeAll = (root, files) => {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
