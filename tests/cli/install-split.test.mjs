// Card H20d: the install helpers moved from src/install.mjs to src/install/common.mjs,
// agent-cli.mjs and instructions.mjs. install.mjs still exports every name it exported on
// main, each the same value as in the module it now comes from, and each new module imports
// only the local modules listed for it, so there is no import cycle.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { lineCount, sizeBudget } from '../../scripts/check-structure.mjs';
import * as install from '../../src/install.mjs';
import * as agentCli from '../../src/install/agent-cli.mjs';
import * as common from '../../src/install/common.mjs';
import * as instructions from '../../src/install/instructions.mjs';

// The names src/install.mjs exported on main at 3cd04ae, before the move.
const exportedOnMain = [
  'InstallError', 'agentTargets', 'blockLines', 'endMarker', 'findCommand', 'homeOf', 'mcpPath', 'mcpServerCommand',
  'refusedByCmd', 'runAgent', 'serverName', 'setupAgents', 'startMarker', 'unsafeSpecLine', 'withBlock', 'withoutBlock',
  'writableSpec',
  // Card A10 added one name after the move.
  'sessionStartCommand',
].sort();
const modules = { 'common.mjs': common, 'agent-cli.mjs': agentCli, 'instructions.mjs': instructions };

test('H20d: install.mjs exports the same names as before the move', () => {
  assert.deepEqual(Object.keys(install).sort(), exportedOnMain);
});

test('H20d: each moved name is the same value as in its new module', () => {
  const moved = { 'common.mjs': ['InstallError', 'homeOf'], 'agent-cli.mjs': ['findCommand', 'refusedByCmd', 'runAgent'],
    'instructions.mjs': ['blockLines', 'endMarker', 'startMarker', 'withBlock', 'withoutBlock'] };
  for (const [file, names] of Object.entries(moved)) {
    for (const name of names) assert.equal(install[name], modules[file][name], `${name} from ${file}`);
  }
});

test('H20d: mcpPath still names src/mcp.mjs', () => {
  assert.equal(install.mcpPath, fileURLToPath(new URL('../../src/mcp.mjs', import.meta.url)));
});

// Every relative module each file imports, statically, dynamically or for side effects. Only
// common.mjs is shared, and it imports no local module, so the graph has no cycle (H20d
// review round 1: checking for install.mjs alone missed a cycle between the new modules).
const localImports = text => [...text.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*['"](\.{1,2}\/[^'"]+)['"]/gu)].map(match => match[1]).sort();

test('H20d: the new modules are within the size budget and import only the modules listed for them', () => {
  const expected = { 'common.mjs': ['../text.mjs'], 'agent-cli.mjs': ['./common.mjs'], 'instructions.mjs': ['./common.mjs'] };
  for (const file of Object.keys(modules)) {
    const text = readFileSync(new URL(`../../src/install/${file}`, import.meta.url), 'utf8');
    assert.ok(lineCount(text) <= sizeBudget, `${file}: ${lineCount(text)} lines`);
    assert.deepEqual(localImports(text), expected[file], file);
  }
  assert.deepEqual(localImports("import './agent-cli.mjs';\nconst x = await import('./common.mjs');"), ['./agent-cli.mjs', './common.mjs']);
  assert.ok(lineCount(readFileSync(new URL('../../src/install.mjs', import.meta.url), 'utf8')) <= sizeBudget);
});
