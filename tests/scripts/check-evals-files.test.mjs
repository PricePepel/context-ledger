// Card H17: the heading rule on the per-card evals files, and the two fence cases H16's
// last review left (moved here so tests/scripts/check.test.mjs stays inside its size budget).
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('card H17 (from H16 round 7): a top-level closer is indented three spaces at most, and a list fence ends with its item', async () => {
  const { repeatedHeadings } = await import('../../scripts/check.mjs');
  const none = new Map();
  // A two-space opener does not let a four-space run close it: that run is text, so the
  // example heading after it stays inside the fence.
  assert.deepEqual(repeatedHeadings('## A\n  ```\n    ```\n## A\n```\n', none), []);
  // An unclosed fence in a list item ends when a line leaves the item, so the real repeat
  // after the item is found.
  const text = '## A\n- ```md\n  example\n## A\n';
  assert.deepEqual(repeatedHeadings(text, none).map(repeat => repeat.index), [text.lastIndexOf('## A')]);
  assert.deepEqual(repeatedHeadings('## A\n- ```md\n  ## A\n  ```\n', none), [], 'inside the item it is still an example');
  // H17 round 2: a fence opened on an item's continuation line ends with the item too.
  const continued = '## A\n- item\n  ```md\n  example\n## A\n';
  assert.deepEqual(repeatedHeadings(continued, none).map(repeat => repeat.index), [continued.lastIndexOf('## A')]);
  assert.deepEqual(repeatedHeadings('## A\n- item\n  ```md\n  ## A\n  ```\n', none), [], 'an example inside the continued item stays hidden');
  assert.deepEqual(repeatedHeadings('## A\n10. item\n    ```\n    ## A\n    ```\n', none), [], 'a four-column item');
  // H17 round 3: a sibling item that ends an unclosed fence is an item too, so a fence on
  // its own continuation line ends with it, and the real repeat after the list is found.
  const sibling = '## A\n- one\n  ```\n  text\n- two\n  ```\n  more\n## A\n';
  assert.deepEqual(repeatedHeadings(sibling, none).map(repeat => repeat.index), [sibling.lastIndexOf('## A')]);
});

test('card H17 round 5: K1 reads sections with the same fence rule, so a checkpoint after a list fence is found', async () => {
  const { parseSections } = await import('../../scripts/project-context.mjs');
  const { sectionHeadings } = await import('../../scripts/check.mjs');
  const handoff = '## Old (2026-11-01)\n\n- step\n  ```md\n  ## Example (2026-12-31)\n## Newer (2026-11-02)\n\nText.\n';
  assert.deepEqual(parseSections(handoff, 'docs/handoff/A1.md', [2]).map(section => section.title), ['Old (2026-11-01)', 'Newer (2026-11-02)']);
  assert.deepEqual(sectionHeadings(handoff).map(found => found.heading), ['## Old (2026-11-01)', '## Newer (2026-11-02)']);
});

test('card H17: no evals file repeats a section heading, and the H16 baseline is gone', async () => {
  const { existsSync, readdirSync, readFileSync } = await import('node:fs');
  const { repeatedHeadings } = await import('../../scripts/check.mjs');
  // H17 removed the 24 word-for-word repeats H16 had listed, so the baseline file went too
  // and no repeat is allowed, in docs/evals.md or any card's docs/evals/<ID>.md.
  assert.equal(existsSync(join(repo, 'scripts', 'evals-duplicate-headings.json')), false);
  const files = ['docs/evals.md', ...readdirSync(join(repo, 'docs', 'evals')).filter(name => name.endsWith('.md')).map(name => `docs/evals/${name}`)];
  assert.ok(files.length > 50, 'the per-card evals files are there');
  for (const path of files) assert.deepEqual(repeatedHeadings(readFileSync(join(repo, path), 'utf8')), [], path);
});
