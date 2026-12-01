// Card H20c: the parcel commands moved from src/cli.mjs to src/cli/commands/share.mjs.
// The relay client, parcel, graph and store modules stay lazy imports, so loading the
// command module loads none of them (nor node:sqlite), and it never imports cli.mjs.
// `relay serve` stays in cli.mjs, the one file whose listen scripts/check.mjs lets bind
// beyond loopback.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as share from '../../src/cli/commands/share.mjs';

const shareUrl = new URL('../../src/cli/commands/share.mjs', import.meta.url);

test('H20c: share.mjs exports the three parcel commands', () => {
  assert.deepEqual(Object.keys(share).sort(), ['receiveCommand', 'receiveFromCommand', 'shareCommand']);
});

test('H20c: the relay client, parcel, graph and store modules stay lazy imports', () => {
  const text = readFileSync(shareUrl, 'utf8');
  const staticImports = [...text.matchAll(/^import .* from '([^']+)';$/gmu)].map(match => match[1]);
  assert.deepEqual(staticImports, ['node:fs/promises', '../../sign.mjs', '../../text.mjs', '../common.mjs']);
  for (const name of ['relay-client', 'parcel', 'errors', 'graph', 'store']) {
    assert.match(text, new RegExp(`await import\\('\\.\\./\\.\\./${name}\\.mjs'\\)`, 'u'), name);
  }
  assert.doesNotMatch(text, /['"](?:\.\.\/)+cli\.mjs['"]/u);
  assert.doesNotMatch(text, /\.listen\(/u);
});

test('H20c: the relay listener is still in cli.mjs, where the loopback check allows it', () => {
  const cli = readFileSync(new URL('../../src/cli.mjs', import.meta.url), 'utf8');
  assert.match(cli, /server\.listen\(port, host, resolve\)/u);
});

test('H20c: loading share.mjs does not load node:sqlite', () => {
  const script = `await import(${JSON.stringify(shareUrl.href)});
    process.stdout.write(JSON.stringify(process.moduleLoadList.filter(name => /sqlite/u.test(name))));`;
  const loaded = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.deepEqual(loaded, []);
});
