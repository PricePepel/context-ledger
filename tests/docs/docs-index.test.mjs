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

test('card H17: every card file in this repository is well formed', () => {
  // Card H28: a branch leaves the generated parts as main has them, so they may be stale here;
  // CI's `--check --base` tells stale from edited.
  const { problems, stale } = run(repo, { check: true });
  assert.deepEqual(problems, []);
  for (const path of stale) assert.ok(['docs/delivery-board.md', 'docs/evals.md', 'docs/handoff.md'].includes(path), path);
  assert.ok(readCards(repo).cards.length > 100, 'the cards moved to docs/cards/');
});

test('card H17 follow-up: CI runs the doc-links check, so a broken link or an unmapped page fails the build', () => {
  const workflow = readFileSync(join(repo, '.github', 'workflows', 'e2e.yml'), 'utf8');
  assert.match(workflow, /^[ \t]*- run: node scripts\/doc-links\.mjs --self-test[ \t]*\r?$/mu);
  assert.match(workflow, /^[ \t]*- run: node scripts\/doc-links\.mjs[ \t]*\r?$/mu);
});

test('card H17: the board is built in state order, then natural ID order, keeping the hand-written text', () => {
  const root = tree({
    'docs/cards/C10.md': '| C10 Ten | A | - | S | Done |\n',
    'docs/cards/C3.md': '| C3 Three | A | - | S | Done (merged) |\n',
    'docs/cards/H18b.md': '| H18b Bee | A | - | S | In progress |\n',
    'docs/cards/H18.md': '| H18 Guards | A | PR #142 | S | In progress |\n',
    'docs/cards/H9.md': '| H9 Nine | A | - | S | In progress |\n',
    'docs/evals/H18.md': '## H18 — Guards (defined 2026-11-30)\n\nText.\n',
    'docs/evals/history.md': '# Evals history\n\n## Cycle 1\n',
    'docs/handoff/H18.md': '## Current checkpoint — H18 guards (2026-11-30)\n\nText.\n',
    'docs/handoff/C3.md': '## Checkpoint — C3 (2026-11-06)\n\nText.\n',
  });
  try {
    assert.deepEqual(run(root), { problems: [], stale: [], edited: [] });
    const board = readFileSync(join(root, 'docs/delivery-board.md'), 'utf8');
    const rows = board.split('\n').filter(line => /^\| [A-Z]\d/u.test(line)).map(line => line.split(' ')[1]);
    // H17 round 1: H9, H18 and H18b share a state, so their order is the natural ID order.
    assert.deepEqual(rows, ['H9', 'H18', 'H18b', 'C3', 'C10']);
    assert.match(board, /^# Delivery board\n/u);
    assert.match(board, /A note under the table\.\n$/u, 'text outside the markers is kept');
    const evals = readFileSync(join(root, 'docs/evals.md'), 'utf8');
    assert.match(evals, /- \[H18\]\(evals\/H18\.md\): H18 — Guards \(defined 2026-11-30\)\n- \[history\]\(evals\/history\.md\): Evals history\n/u);
    const handoff = readFileSync(join(root, 'docs/handoff.md'), 'utf8');
    assert.match(handoff, /- 2026-11-30 \[H18\]\(handoff\/H18\.md\): .*\n- 2026-11-06 \[C3\]\(handoff\/C3\.md\): /u, 'newest first');
    assert.doesNotMatch(handoff, /handoff\/history\.md/u, 'H17 round 6: no history link without the file');
    assert.match(readFileSync(join(repo, 'docs/handoff.md'), 'utf8'), /- \[history\]\(handoff\/history\.md\)/u, 'the link stays while the file is there');
    assert.deepEqual(run(root, { check: true }), { problems: [], stale: [], edited: [] }, 'a second run changes nothing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H17: --check reports a stale part, and a conflict inside the markers is fixed by a rerun', () => {
  const root = tree({ 'docs/cards/A1.md': '| A1 One | A | - | S | Ready |\n' });
  try {
    // With no evals or handoff files (no history file either, H17 round 6) both lists are
    // empty, as the files already are, so only the board is stale.
    assert.deepEqual(run(root, { check: true }).stale.sort(), ['docs/delivery-board.md']);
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
    'docs/cards/A6.md': '| A6 Links | A | - | See [notes](notes.md) and [up](../x.md) | Ready |\n',
    'docs/cards/A7.md': '| A7 Links | A | - | See [root](/docs/x.md), [web](https://example.com/x) and [mail](mailto:a@example.com) | Ready |\n',
    'docs/cards/A8.md': '| A8 Links | A | - | See [anchor](#x) and [protocol-relative](//host/x) | Ready |\n',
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
    has(/docs\/cards\/A5\.md: the row has 3 cells, not five/u);
    has(/docs\/evals\/Z9\.md: no card Z9/u);
    has(/docs\/handoff\/a1\.md: no card a1 .*case included/u);
    // H17 follow-up: a row is shown in docs/cards/ and on the board, a folder apart, so only
    // root-relative and web links are right in both.
    has(/docs\/cards\/A6\.md: the link notes\.md is relative/u);
    has(/docs\/cards\/A6\.md: the link \.\.\/x\.md is relative/u);
    has(/docs\/cards\/A8\.md: the link #x is relative/u);
    has(/docs\/cards\/A8\.md: the link \/\/host\/x is relative/u);
    assert.ok(!problems.some(problem => problem.startsWith('docs/cards/A7.md')), problems.join('\n'));  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H17 round 1: exact states and five cells only, and nothing is written while a card file is wrong', () => {
  const root = tree({
    'docs/cards/A1.md': '| A1 One | A | - | S | Donezo |\n',
    'docs/cards/A2.md': '| A2 Two | A | - | S | extra | Ready |\n',
    'docs/cards/A3.md': '| A3 Three | A | - | a \\| b | Done (merged 2026-12-01) |\n',
    'docs/cards/A4.md': '| A4 Four | A | - | S | Done (merged |\n',
    'docs/cards/A5.md': '| A5 Five | A | - | S | Done (merged 2026-11-30, #127): gate failed |\n',
    'docs/cards/A6.md': '| A6 Six | A | - | S | In review: PR #160, waiting for Ruslan |\n',
  });
  try {
    const before = readFileSync(join(root, 'docs/delivery-board.md'), 'utf8');
    const { problems } = run(root);
    assert.ok(problems.some(problem => /A1\.md: the state is not one of/u.test(problem)), problems.join('\n'));
    assert.ok(problems.some(problem => /A2\.md: the row has 6 cells, not five/u.test(problem)), problems.join('\n'));
    assert.ok(!problems.some(problem => /A3\.md/u.test(problem)), 'an escaped pipe and a note in brackets are fine');
    // H17 round 2: an unclosed note is refused; a closed note with a remark after it is fine.
    assert.ok(problems.some(problem => /A4\.md: the state is not one of/u.test(problem)), problems.join('\n'));
    assert.ok(!problems.some(problem => /A5\.md/u.test(problem)), problems.join('\n'));
    // H17 round 4: a remark after a colon, without a note, is fine too (X1's row).
    assert.ok(!problems.some(problem => /A6\.md/u.test(problem)), problems.join('\n'));
    assert.equal(readFileSync(join(root, 'docs/delivery-board.md'), 'utf8'), before, 'nothing written');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H17 round 1: line endings are kept, a second marker pair is refused, and the newest checkpoint is found by date', () => {
  const crlf = '# Board\r\n\r\n<!-- BEGIN GENERATED: board (x) -->\r\nold\r\n<!-- END GENERATED: board -->\r\nNote.\r\n';
  assert.equal(withPart(crlf, 'board', 'a\nb'), '# Board\r\n\r\n<!-- BEGIN GENERATED: board (x) -->\r\na\r\nb\r\n<!-- END GENERATED: board -->\r\nNote.\r\n');
  const twice = `${marker('board')}${marker('board')}`;
  assert.equal(withPart(twice, 'board', 'x'), null, 'two pairs are refused');
  assert.equal(withPart(`x <!-- BEGIN GENERATED: board -->\n${marker('board')}`, 'board', 'y'), null, 'a marker inside a line counts as a mention');
  // H17 round 2: BEGIN and END on one line, plus a real END later, is refused.
  assert.equal(withPart('<!-- BEGIN GENERATED: board --> <!-- END GENERATED: board -->\nx\n<!-- END GENERATED: board -->\n', 'board', 'y'), null);
  // H17 round 4: a BEGIN for another part ("board-backup") does not pair with END board.
  assert.equal(withPart('<!-- BEGIN GENERATED: board-backup -->\nx\n<!-- END GENERATED: board -->\n', 'board', 'y'), null);
  // H17 round 5: a valid board pair still works beside a longer marker name.
  assert.equal(withPart(`${marker('board')}<!-- BEGIN GENERATED: board-backup -->\n`, 'board', 'y'), `<!-- BEGIN GENERATED: board (node scripts/docs-index.mjs; do not edit by hand) -->\ny\n<!-- END GENERATED: board -->\n<!-- BEGIN GENERATED: board-backup -->\n`);
  // H17 round 3: prose that names the part is not a marker.
  assert.equal(withPart(`${marker('board')}See GENERATED: board.\n`, 'board', 'y'), `<!-- BEGIN GENERATED: board (node scripts/docs-index.mjs; do not edit by hand) -->\ny\n<!-- END GENERATED: board -->\nSee GENERATED: board.\n`);
  const root = tree({
    'docs/cards/P3.md': '| P3 Review | A | - | S | Done |\n',
    'docs/handoff/P3.md': '## Checkpoint — P3 (2026-11-18)\n\nOld.\n\n## Checkpoint — P3 review (2026-11-21)\n\nNewer, but second.\n\n```md\n## Example (2026-12-31)\n```\n',
  });
  try {
    run(root);
    assert.match(readFileSync(join(root, 'docs/handoff.md'), 'utf8'), /- 2026-11-21 \[P3\]\(handoff\/P3\.md\): Checkpoint — P3 review \(2026-11-21\)/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('card H17: only the text between the markers is replaced, and missing markers are reported', () => {
  assert.equal(withPart('no markers here', 'board', 'x'), null, 'missing markers are not guessed');
  assert.equal(withPart(`a\n${marker('board')}b`, 'board', 'X'), `a\n<!-- BEGIN GENERATED: board (node scripts/docs-index.mjs; do not edit by hand) -->\nX\n<!-- END GENERATED: board -->\nb`);
});
