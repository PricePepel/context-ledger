// Card H20f: the signing, verifying and redaction commands moved from src/cli.mjs to
// src/cli/commands/sign.mjs. The module imports only what it did inside cli.mjs, and no
// module it reaches imports cli.mjs, which runs the CLI when it is loaded.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { lineCount, sizeBudget } from '../../scripts/check-structure.mjs';
import * as sign from '../../src/cli/commands/sign.mjs';

const signUrl = new URL('../../src/cli/commands/sign.mjs', import.meta.url);
const cliUrl = new URL('../../src/cli.mjs', import.meta.url);
// Every relative module a file imports: static, side-effect or dynamic.
const localImports = text => [...text.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*['"](\.{1,2}\/[^'"]+)['"]/gu)].map(match => match[1]).sort();

function reachable(start) {
  const seen = new Set();
  const queue = localImports(readFileSync(start, 'utf8')).map(spec => new URL(spec, start).href);
  while (queue.length) {
    const href = queue.shift();
    if (seen.has(href)) continue;
    seen.add(href);
    const url = new URL(href);
    if (url.pathname.endsWith('.mjs')) queue.push(...localImports(readFileSync(url, 'utf8')).map(spec => new URL(spec, url).href));
  }
  return seen;
}

test('H20f: sign.mjs exports exactly what cli.mjs calls', () => {
  assert.deepEqual(Object.keys(sign).sort(), ['redactionOutput', 'reviewsVerifyCommand', 'sessionShape', 'signCommand', 'verifyCommand']);
  const cli = readFileSync(cliUrl, 'utf8');
  assert.match(cli, /^import \{ redactionOutput, reviewsVerifyCommand, sessionShape, signCommand, verifyCommand \} from '\.\/cli\/commands\/sign\.mjs';$/mu);
});

test('H20f: sign.mjs imports only the modules listed for it, and reaches neither cli.mjs nor itself', () => {
  const text = readFileSync(signUrl, 'utf8');
  const staticImports = [...text.matchAll(/^import .* from '([^']+)';$/gmu)].map(match => match[1]);
  // W2 moved redactSession from secrets.mjs to redact-session.mjs (H18 budget).
  assert.deepEqual(staticImports, ['../../handoff.mjs', '../../redact-session.mjs', '../../sign.mjs', '../../text.mjs', '../common.mjs']);
  assert.deepEqual(localImports(text), ['../../handoff.mjs', '../../redact-session.mjs', '../../sign.mjs', '../../text.mjs', '../common.mjs']);
  const reached = reachable(signUrl);
  assert.ok(!reached.has(cliUrl.href), 'reaches cli.mjs');
  assert.ok(!reached.has(signUrl.href), 'in a cycle');
  // The walk itself works: the store is reached through common.mjs's lazy import.
  assert.ok(reached.has(new URL('../../src/store.mjs', import.meta.url).href));
});

test('H20f: cli.mjs keeps only the signing imports keygen and argument parsing need', () => {
  const cli = readFileSync(cliUrl, 'utf8');
  assert.match(cli, /^import \{ generateSigningKey, normalizeFingerprint, signingKeyPath \} from '\.\/sign\.mjs';$/mu);
  assert.doesNotMatch(cli, /from '\.\/secrets\.mjs'/u);
  assert.doesNotMatch(cli, /\b(?:buildBundle|loadSigningKey|verifyBundle|writeBundle|redactSession|openCurrentStore)\b/u);
});

test('H20f: both files are within the size budget, and cli.mjs left the baseline', () => {
  assert.ok(lineCount(readFileSync(signUrl, 'utf8')) <= sizeBudget);
  assert.ok(lineCount(readFileSync(cliUrl, 'utf8')) <= sizeBudget);
  const baseline = JSON.parse(readFileSync(new URL('../../scripts/file-size-baseline.json', import.meta.url), 'utf8')).files;
  assert.equal(baseline['src/cli.mjs'], undefined);
});
