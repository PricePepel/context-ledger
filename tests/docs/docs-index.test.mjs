// Card H17: one file per card, and the board, evals index and handoff list built from them.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, readCards, run, withPart } from '../../scripts/docs-index.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const marker = name => `<!-- BEGIN GENERATED: ${name} (node scripts/docs-index.mjs; do not edit by hand) -->\n<!-- END GENERATED: ${name} -->\n`;

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-docs-index-'));
  const base = {
    'docs/delivery-board.md': `# Delivery board\n\n${marker('board')}\nA note under the table.\n`,
    'docs/evals.md': `# Acceptance evals\n\n${marker('evals')}`,
    'docs/handoff.md': `# Project handoff\n\n${marker('handoff')}`,
  };
  for (const [path, text] of Object.entries({ ...base, ...files })) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('card H17: this repository is up to date, and every card file is well formed', () => {
  const { problems, stale } = run(repo, { check: true });
  assert.deepEqual(problems, []);
  assert.deepEqual(stale, []);
  assert.ok(readCards(repo).cards.length > 100, 'the cards moved to docs/cards/');
});

test('card H17: the board is built in state order, then natural ID order, keeping the hand-written text', () => {
  const root = tree({
    'docs/cards/C10.md': '| C10 Ten | A | - | S | Done |\n',
    'docs/cards/C3.md': '| C3 Three | A | - | S | Done (merged) |\n',
    'docs/cards/H18b.md': '| H18b Bee | A | - | S | Backlog |\n',
    'docs/cards/H18.md': '| H18 Guards | A | PR #142 | S | In progress |\n',
    'docs/evals/H18.md': '## H18 — Guards (defined 2026-11-30)\n\nText.\n',
    'docs/evals/history.md': '# Evals history\n\n## Cycle 1\n',
    'docs/handoff/H18.md': '## Current checkpoint — H18 guards (2026-11-30)\n\nText.\n',
    'docs/handoff/C3.md': '## Checkpoint — C3 (2026-11-06)\n\nText.\n',
  });
  try {
    assert.deepEqual(run(root), { problems: [], stale: [] });
    const board = readFileSync(join(root, 'docs/delivery-board.md'), 'utf8');
    const rows = board.split('\n').filter(line => /^\| [A-Z]\d/u.test(line)).map(line => line.split(' ')[1]);
    assert.deepEqual(rows, ['H18', 'H18b', 'C3', 'C10']);
    assert.match(board, /^# Delivery board\n/u);
    assert.match(board, /A note under the table\.\n$/u, 'text outside the markers is kept');
    const evals = readFileSync(join(root, 'docs/evals.md'), 'utf8');
    assert.match(evals, /- \[H18\]\(evals\/H18\.md\): H18 — Guards \(defined 2026-11-30\)\n- \[history\]\(evals\/history\.md\): Evals history\n/u);
    const handoff = readFileSync(join(root, 'docs/handoff.md'), 'utf8');
    assert.match(handoff, /- 2026-11-30 \[H18\]\(handoff\/H18\.md\): .*\n- 2026-11-06 \[C3\]\(handoff\/C3\.md\): /u, 'newest first');
    assert.deepEqual(run(root, { check: true }), { problems: [], stale: [] }, 'a second run changes nothing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H17: --check reports a stale part, and a conflict inside the markers is fixed by a rerun', () => {
  const root = tree({ 'docs/cards/A1.md': '| A1 One | A | - | S | Ready |\n' });
  try {
    assert.deepEqual(run(root, { check: true }).stale.sort(), ['docs/delivery-board.md', 'docs/evals.md', 'docs/handoff.md']);
    run(root);
    const path = join(root, 'docs/delivery-board.md');
    const conflicted = readFileSync(path, 'utf8').replace('| A1 One', '<<<<<<< ours\n| A1 One | A | - | S | Ready |\n=======\n| A1 Uno');
    writeFileSync(path, conflicted.replace('| A1 Uno | A | - | S | Ready |', '| A1 Uno | A | - | S | Ready |\n>>>>>>> theirs'));
    assert.deepEqual(run(root, { check: true }).stale, ['docs/delivery-board.md']);
    run(root);
    assert.doesNotMatch(readFileSync(path, 'utf8'), /<<<<<<<|>>>>>>>|=======/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H17: a wrong card file is reported, not built', () => {
  const root = tree({
    'docs/cards/A1.md': '| A2 Wrong ID | A | - | S | Ready |\n',
    'docs/cards/A3.md': '| A3 Odd state | A | - | S | Review |\n',
    'docs/cards/A4.md': '| A4 One | A | - | S | Ready |\n| A4 Two | A | - | S | Ready |\n',
    'docs/cards/notes.md': '| notes | A | - | S | Ready |\n',
    'docs/cards/A5.md': '| A5 Short | A | Ready |\n',
    'docs/evals/Z9.md': '## Z9\n',
    'docs/handoff/a1.md': '## a1\n',
  });
  try {
    const { problems } = build(root);
    const has = pattern => assert.ok(problems.some(problem => pattern.test(problem)), `${pattern}\n${problems.join('\n')}`);
    has(/docs\/cards\/A1\.md: the row starts with A2, not A1/u);
    has(/docs\/cards\/A3\.md: the state is not one of/u);
    has(/docs\/cards\/A4\.md: holds exactly one board row/u);
    has(/docs\/cards\/notes\.md: the file name is not a card ID/u);
    has(/docs\/cards\/A5\.md: the row has fewer than five cells/u);
    has(/docs\/evals\/Z9\.md: no card Z9/u);
    has(/docs\/handoff\/a1\.md: no card a1 .*case included/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H17: only the text between the markers is replaced, and missing markers are reported', () => {
  assert.equal(withPart('no markers here', 'board', 'x'), null, 'missing markers are not guessed');
  assert.equal(withPart(`a\n${marker('board')}b`, 'board', 'X'), `a\n<!-- BEGIN GENERATED: board (node scripts/docs-index.mjs; do not edit by hand) -->\nX\n<!-- END GENERATED: board -->\nb`);
});
