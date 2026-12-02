// Card H28: pull requests leave the generated parts alone, the check tells a stale part from an
// edited one, and the merge driver settles the generated parts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeTexts, settle } from '../../scripts/docs-index-merge.mjs';
import { acceptedAt, partBody, run } from '../../scripts/docs-index.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const board = rows => `# Board\n\nHand-written top.\n\n<!-- BEGIN GENERATED: board (node scripts/docs-index.mjs; do not edit by hand) -->\n${rows}\n<!-- END GENERATED: board -->\n\nNotes.\n`;

test('card H28: partBody reads one part and ignores a part with a longer name', () => {
  assert.equal(partBody(board('a\nb'), 'board'), 'a\nb');
  assert.equal(partBody('<!-- BEGIN GENERATED: board-backup -->\nx\n<!-- END GENERATED: board-backup -->\n', 'board'), null);
  assert.equal(partBody('no markers\n', 'board'), null);
});

test('card H28: the driver keeps the side that changed the generated part, and merges the rest as text', () => {
  const base = board('row A');
  // Main rebuilt the part; the branch left it alone: main's part wins, with no conflict.
  assert.equal(partBody(mergeTexts(base, base, board('row A\nrow B'), 'docs/delivery-board.md').text, 'board'), 'row A\nrow B');
  // A rebase swaps the sides: the side that changed it still wins.
  assert.equal(partBody(mergeTexts(base, board('row A\nrow C'), base, 'docs/delivery-board.md').text, 'board'), 'row A\nrow C');
  // Both changed it: theirs, and still no conflict, since the part is rebuilt on main.
  const both = mergeTexts(base, board('ours'), board('theirs'), 'docs/delivery-board.md');
  assert.deepEqual([partBody(both.text, 'board'), both.conflicts], ['theirs', 0]);
  // Hand-written lines changed on both sides still conflict, as Git would report them.
  const prose = mergeTexts(base, base.replace('Notes.', 'Ours.'), base.replace('Notes.', 'Theirs.'), 'docs/delivery-board.md');
  assert.ok(prose.conflicts > 0);
  assert.match(prose.text, /<<<<<<< ours/u);
  // A file without the markers merges as plain text.
  assert.equal(settle('x\n', 'y\n', 'x\n', 'board'), null);
  assert.deepEqual(mergeTexts('a\nb\n', 'a\nB\n', 'a\nb\n', 'README.md'), { text: 'a\nB\n', conflicts: 0 });
});

test('card H28: with accepted bodies, a stale part passes and an edited one fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-h28-'));
  const write = (path, text) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    write('docs/cards/A1.md', '| A1 One | A | - | S | Ready |\n');
    write('docs/evals.md', '# Evals\n\n<!-- BEGIN GENERATED: evals -->\n<!-- END GENERATED: evals -->\n');
    write('docs/handoff.md', '# Handoff\n\n<!-- BEGIN GENERATED: handoff -->\n<!-- END GENERATED: handoff -->\n');
    write('docs/delivery-board.md', board('| Card | Owner | Branch or PR | Scope | State |\n| --- | --- | --- | --- | --- |'));
    const baseBody = partBody(readFileSync(join(root, 'docs/delivery-board.md'), 'utf8'), 'board');
    const accepted = path => (path === 'docs/delivery-board.md' ? [baseBody] : ['']);
    // The new card is not on the board yet: stale, which is fine against the base.
    assert.deepEqual(run(root, { check: true, accepted }), { problems: [], stale: ['docs/delivery-board.md'], edited: [] });
    // Without a base the old rule holds: stale is reported for the caller to fail on.
    assert.deepEqual(run(root, { check: true }).stale, ['docs/delivery-board.md']);
    // A hand edit inside the part matches neither the fresh build nor the base.
    write('docs/delivery-board.md', board('| Card | Owner | Branch or PR | Scope | State |\n| --- | --- | --- | --- | --- |\n| A1 Typed by hand | A | - | S | Ready |'));
    assert.deepEqual(run(root, { check: true, accepted }).edited, ['docs/delivery-board.md']);
    // A rebuilt part is fresh, so it passes either way.
    run(root);
    assert.deepEqual(run(root, { check: true, accepted }), { problems: [], stale: [], edited: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H28: a push that creates a branch (base all zeros) is checked against origin/main', () => {
  // CI passes github.event.before, which is all zeros for a new branch; this repository's
  // generated parts match origin/main's or the fresh build, so the check passes.
  const out = execFileSync(process.execPath, ['scripts/docs-index.mjs', '--check', '--base', '0'.repeat(40)], { cwd: repo, encoding: 'utf8' });
  assert.doesNotMatch(out, /cannot read/u);
  assert.match(out, /docs-index: (?:card files are fine|up to date)/u);
});

test('card H28 review: in a real repository, untouched, merged and rebased branches pass and a hand edit fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-h28-git-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (path, text) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const header = '| Card | Owner | Branch or PR | Scope | State |\n| --- | --- | --- | --- | --- |';
  const check = () => run(root, { check: true, accepted: acceptedAt(root, 'main') });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    write('docs/cards/A1.md', '| A1 One | A | - | S | Ready |\n');
    write('docs/evals.md', '# Evals\n\n<!-- BEGIN GENERATED: evals -->\n<!-- END GENERATED: evals -->\n');
    write('docs/handoff.md', '# Handoff\n\n<!-- BEGIN GENERATED: handoff -->\n<!-- END GENERATED: handoff -->\n');
    write('docs/delivery-board.md', board(`${header}\n| A1 One | A | - | S | Ready |`));
    git('add', '-A'); git('commit', '-q', '-m', 'main');
    git('switch', '-q', '-c', 'feature');
    write('docs/cards/B1.md', '| B1 Two | A | - | S | Ready |\n');
    git('add', '-A'); git('commit', '-q', '-m', 'B1, board untouched');
    git('switch', '-q', 'main');
    write('docs/cards/C1.md', '| C1 Three | A | - | S | Ready |\n');
    run(root);
    git('add', '-A'); git('commit', '-q', '-m', 'C1 and a refresh');
    git('switch', '-q', 'feature');
    // Untouched since it was cut: the board matches the merge base.
    assert.deepEqual(check().edited, []);
    // Merged main, which took main's newer board: it matches main.
    git('merge', '-q', '--no-edit', 'main');
    assert.deepEqual(check().edited, []);
    assert.deepEqual(check().problems, []);
    // Typed by hand: matches nothing.
    const path = join(root, 'docs/delivery-board.md');
    writeFileSync(path, readFileSync(path, 'utf8').replace('| C1 Three', '| C1 Typed'));
    assert.deepEqual(check().edited, ['docs/delivery-board.md']);
    git('checkout', '--', 'docs/delivery-board.md');
    // Rebased onto main instead: the same.
    git('reset', '-q', '--hard', 'HEAD~1');
    git('rebase', '-q', 'main');
    assert.deepEqual(check().edited, []);
    // A ref that does not exist gives no accepted bodies, and the caller checks freshness only.
    assert.equal(acceptedAt(root, 'no-such-ref'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H28 review: the driver keeps each file\'s own line endings', () => {
  const crlf = text => text.replace(/\n/gu, '\r\n');
  const merged = mergeTexts(crlf(board('a')), crlf(board('a')), board('a\nb'), 'docs/delivery-board.md');
  assert.equal(partBody(merged.text, 'board'), 'a\nb');
  assert.equal(merged.conflicts, 0);
});

test('card H28: the three files use the driver, and CI checks against the base branch', () => {
  const attributes = readFileSync(join(repo, '.gitattributes'), 'utf8');
  for (const path of ['docs/delivery-board.md', 'docs/evals.md', 'docs/handoff.md']) {
    assert.equal(execFileSync('git', ['check-attr', 'merge', '--', path], { cwd: repo, encoding: 'utf8' }).trim(), `${path}: merge: docs-index`);
  }
  assert.match(attributes, /merge=docs-index/u);
  const workflow = readFileSync(join(repo, '.github', 'workflows', 'e2e.yml'), 'utf8');
  // H28 review: the live base branch, not the event's base.sha or the push's `before`.
  assert.match(workflow, /node scripts\/docs-index\.mjs --check --base "origin\/\$\{\{ github\.base_ref \|\| 'main' \}\}"/u);
  assert.doesNotMatch(workflow, /docs-index\.mjs[^\n]*(?:base\.sha|event\.before)/u);
  assert.match(workflow, /fetch-depth: 0/u);
});
