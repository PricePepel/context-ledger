// Card F5: a browser feature's eval lists what the user sees (docs/evals/F5.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from '../../scripts/docs-index.mjs';
import { hasUsersView, readBaseline, readPending, usersViewProblem, usersViewProblems } from '../../scripts/users-view.mjs';

const evalText = body => `## X1 — A feature (defined 2026-12-05)\n\nThe Playwright journey opens the page.\n\n${body}\n\n| # | What | Result |\n`;
const states = "### User's view\n\n- Empty: the page says no sessions yet.\n- Loaded: a list of sessions, newest first.";

test('E1: an eval that does not name the browser needs nothing', () => {
  assert.equal(usersViewProblem('X1.md', '## X1\n\nA CLI flag.'), null);
  assert.equal(usersViewProblem('X1.md', '## X1\n\nbrowsers and playwrights are words inside other words? no: browserish, playwrighting.'), null);
});

test('E2: a heading with two or more states passes, with either apostrophe', () => {
  assert.equal(usersViewProblem('X1.md', evalText(states)), null);
  assert.equal(usersViewProblem('X1.md', evalText(states.replace("'", String.fromCodePoint(0x2019)))), null);
  assert.equal(usersViewProblem('X1.md', evalText("## User's view\n\n1. Closed: nothing shows.\n2. Open: the panel shows the graph.")), null, 'numbered items, level 2');
  assert.ok(hasUsersView("#### User's view of the panel\n* one\n* two"), 'level 4, starred items');
});

test('E3: no section, one state, or states after the next heading is a problem that says what to add', () => {
  const problem = /^docs\/evals\/X1\.md: a browser feature's eval needs a "User's view" heading with one list item per state/u;
  assert.match(usersViewProblem('X1.md', evalText('')), problem);
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- Only one state.")), problem);
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\nSome prose.\n\n### Next\n\n- a\n- b")), problem);
  assert.match(usersViewProblem('X1.md', evalText("##### User's view\n- a\n- b")), problem, 'level 5 is not a section heading here');
});

test('E4: "none" passes with a reason and fails without one', () => {
  assert.equal(usersViewProblem('X1.md', evalText("User's view: none. The change only adds a CLI flag.")), null);
  assert.equal(usersViewProblem('X1.md', evalText("User's view: none — no screen changes")), null);
  assert.match(usersViewProblem('X1.md', evalText("User's view: none")), /needs a reason/u);
  assert.match(usersViewProblem('X1.md', evalText("User's view: none.")), /needs a reason/u);
});

test('E5: the baseline lets old evals pass and only shrinks', () => {
  const evals = [
    { id: 'A1', name: 'A1.md', text: evalText('') },
    { id: 'A2', name: 'A2.md', text: evalText(states) },
    { id: 'B1', name: 'B1.md', text: evalText('') },
    { id: 'history', name: 'history.md', text: evalText('') },
  ];
  assert.deepEqual(usersViewProblems(evals, ['A1.md', 'A2.md', 'Z9.md'], []), [
    'scripts/users-view-baseline.json: A2.md passes now; remove it from the baseline',
    'scripts/users-view-baseline.json: Z9.md has no eval file; remove it from the baseline',
    `docs/evals/B1.md: a browser feature's eval needs a "User's view" heading with one list item per state the user sees (at least two), or "User's view: none" and a reason (card F5)`,
  ]);
});

test('E6: the repository passes, and the committed baseline is exactly the old browser evals that lack the section', () => {
  // build() is what docs-index --check reports problems from; stale generated parts are H28's concern.
  assert.deepEqual(build(process.cwd()).problems, []);
  const baseline = readBaseline();
  assert.ok(baseline.length > 0 && baseline.every(name => /^[A-Z][A-Za-z0-9]*\.md$/u.test(name)));
  assert.deepEqual([...baseline].sort(), [...new Set(baseline)].sort(), 'no name twice');
  assert.ok(!baseline.includes('F5.md'), 'F5 follows its own rule');
});

test('E7: AGENTS.md and the PR template ask for the user\'s view', () => {
  const agents = readFileSync('AGENTS.md', 'utf8');
  const stepOne = agents.split(/\r?\n/u).find(line => line.startsWith('1. Write the acceptance eval first'));
  assert.match(stepOne, /For a browser feature, add a `User's view` section/u);
  assert.match(readFileSync('.github/pull_request_template.md', 'utf8'), /for a browser feature a `User's view` section listing what the user sees in each state/u);
});

test('E5b: a pending eval from an open pull request may be missing, passes as it is, and leaves once it passes', () => {
  assert.deepEqual(usersViewProblems([], [], ['P1.md']), [], 'not on this branch yet');
  assert.deepEqual(usersViewProblems([{ id: 'P1', name: 'P1.md', text: evalText('') }], [], ['P1.md']), [], 'landed without the section');
  assert.deepEqual(usersViewProblems([{ id: 'P1', name: 'P1.md', text: evalText(states) }], [], ['P1.md']), [
    'scripts/users-view-baseline.json: P1.md passes now; remove it from the baseline',
  ]);
  assert.deepEqual([...readPending()].sort(), ['A6.md', 'CR1.md', 'W2.md']);
  assert.ok(readPending().every(name => !readBaseline().includes(name)), 'a name is in one list only');
});
