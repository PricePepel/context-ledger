// Card F5: a browser feature's eval lists what the user sees (docs/evals/F5.md).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, run } from '../../scripts/docs-index.mjs';
import { baselinePath, hasUsersView, readLists, usersViewProblem, usersViewProblems, visibleLines } from '../../scripts/users-view.mjs';

// The repository root, from this file's place in it, not from the working directory.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// The baseline as F5 committed it: the lists may shrink, never grow (Codex round 1).
const originalEvals = ["A0.md","A1.md","A4.md","C3.md","C10.md","C11.md","C12.md","C15.md","D2.md","D3.md","D4.md","D4b.md","E0.md","E1.md","G7.md","G11.md","G12.md","H9.md","H11.md","H12.md","H14.md","H18.md","H19.md","H23.md","I1.md","I2.md","I3.md","K1.md","K2.md","L2.md","L3.md","L4.md","L5.md","O1.md","P1b.md","P1c.md","P1d.md","P1e.md","P1f.md","P2a.md","P2b.md","P2c.md","P3.md","P3b.md","P4b.md","P4e.md","P5a.md","P5b.md","P5e.md","R1.md","R2.md","R3.md","S1.md","S1b.md","T1a.md","U1.md","U2.md","U3.md","U4.md","U4b.md","U6.md","U7.md","U8.md","U9.md","U10.md","U11.md","V0.md"];
const originalPending = ['A6.md', 'CR1.md', 'W2.md'];
const committed = readLists(repoRoot);
const fence = '`'.repeat(3);
const generated = Object.fromEntries([['delivery-board', 'board'], ['evals', 'evals'], ['handoff', 'handoff']].map(([file, name]) => [
  `docs/${file}.md`, `# ${file}\n\n<!-- BEGIN GENERATED: ${name} (node scripts/docs-index.mjs; do not edit by hand) -->\n<!-- END GENERATED: ${name} -->\n`,
]));
function tree(t, files) {
  // The real path: on macOS the temporary folder is reached through a link (/var is /private/var),
  // and docs-index.mjs runs only when argv[1] is its own resolved path (CI, macOS).
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ledger-f5-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const evalText = body => `## X1 — A feature (defined 2026-12-05)\n\nThe Playwright journey opens the page.\n\n${body}\n\n| # | What | Result |\n`;
const states = "### User's view\n\n- Empty: the page says no sessions yet.\n- Loaded: a list of sessions, newest first.";

test('E1: an eval that does not name the browser needs nothing', () => {
  assert.equal(usersViewProblem('X1.md', '## X1\n\nA CLI flag.'), null);
  assert.equal(usersViewProblem('X1.md', '## X1\n\nWords that only contain them: browserish, playwrighting.'), null);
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
  // The list starts right under the heading, so only the next heading can stop the count at one (Codex round 4).
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n- Empty\n### Next\n- Loaded")), problem, 'the next heading ends the list');
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n- Empty\n- Loaded")), null, 'the same list without the heading passes');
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

test('E6: the repository passes docs-index --check --base, and the baseline only shrinks', () => {
  assert.deepEqual(build(process.cwd()).problems, []);
  // The CI command; an all-zero base compares with origin/main (H28).
  const out = execFileSync(process.execPath, ['scripts/docs-index.mjs', '--check', '--base', '0'.repeat(40)], { encoding: 'utf8' });
  assert.doesNotMatch(out, /User's view|users-view-baseline/u);
  assert.equal(committed.problem, undefined);
  // pending empties as its pull requests close, so only evals shows the file was found.
  assert.ok(committed.evals.length > 0, 'the lists were read from the repository root');
  assert.ok(committed.evals.every(name => originalEvals.includes(name)), 'no eval was added to the baseline');
  assert.ok(committed.pending.every(name => originalPending.includes(name)), 'no eval was added to pending');
  assert.ok(!committed.evals.includes('F5.md'), 'F5 follows its own rule');
});

test('E6b: docs-index reports a new browser eval without the section, in a tree with its own (or no) baseline', t => {
  const root = tree(t, {
    ...generated,
    'docs/cards/X1.md': '| X1 Ex | A | - | S | In progress |\n',
    'docs/evals/X1.md': '## X1 — Ex (defined 2026-12-05)\n\nThe Playwright journey opens the page.\n',
  });
  const { problems } = run(root, { check: true });
  assert.deepEqual(problems, [
    `docs/evals/X1.md: a browser feature's eval needs a "User's view" heading with one list item per state the user sees (at least two), or "User's view: none" and a reason (card F5)`,
  ], 'nothing inherited from this checkout\'s baseline');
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
});

// Codex round 1 regressions.
test('R1: fenced examples neither satisfy nor break the section', () => {
  assert.match(usersViewProblem('X1.md', evalText(`${fence}md\n### User's view\n- a\n- b\n${fence}`)), /needs a "User's view" heading/u);
  assert.match(usersViewProblem('X1.md', evalText(`${fence}\nUser's view: none. Example reason.\n${fence}`)), /needs a "User's view" heading/u);
  assert.equal(usersViewProblem('X1.md', evalText(`### User's view\n\n${fence}\n### Example\n${fence}\n\n- Empty: nothing.\n- Loaded: a list.`)), null);
});

test('R2: plus bullets count, a setext heading ends the section, and nested bullets are one state', () => {
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n\n+ Empty\n+ Loaded")), null);
  // A setext heading ends the list, after a blank line or run straight on from an item (Codex round 4: the
  // old fixture put prose under the heading, so it failed before reaching the setext heading).
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n\nOther checks\n------------\n\n- Loaded")), /needs/u, 'after a blank line');
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n- Empty\nOther checks\n------------\n- Loaded")), /needs/u, 'run straight on');
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n- Empty\nOther checks\n============\n- Loaded")), /needs/u, 'level 1 underline');
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n  - Retry button")), /needs/u);
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n  - Retry button\n- Loaded")), null);
});

test('R3: none-of-the-above is not an opt-out', () => {
  assert.match(usersViewProblem('X1.md', evalText("User's view: none-of-the-above")), /needs a "User's view" heading/u);
});

test('R4: a broken baseline file gives one fixed, escaped message', t => {
  const bidi = String.fromCodePoint(0x202e);
  const cases = [
    [`{"evals": ["${bidi}`, 'is not valid JSON'],
    ['{"evals": null}', 'evals must be a list of eval file names'],
    ['[]', 'must be a JSON object'],
    [`{"evals": ["${bidi}A1.md"]}`, 'evals must be a list of eval file names'],
    ['{"evals": ["A1.md", "A1.md"]}', 'evals names a file twice'],
    ['{"evals": ["A1.md"], "pending": ["A1.md"]}', 'a name is in both evals and pending'],
  ];
  for (const [text, message] of cases) {
    const root = tree(t, { 'scripts/users-view-baseline.json': text });
    assert.deepEqual(readLists(root), { problem: `scripts/users-view-baseline.json: ${message}` }, text);
  }
  assert.deepEqual(readLists(tree(t, {})), { evals: [], pending: [] }, 'no file, empty lists');
});

// Codex round 2 regressions.
test('R5: an opt-out needs a visible reason, and a section with states wins over a bare opt-out', () => {
  assert.match(usersViewProblem('X1.md', evalText("User's view: none <!-- -->")), /needs a reason/u);
  assert.equal(usersViewProblem('X1.md', evalText(`User's view: none\n\n${states}`)), null);
});

test('R6: indented code, thematic breaks and comment-only items are not states', () => {
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n    - Empty\n    - Loaded")), /needs/u);
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n\n- - -")), /needs/u);
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- <!-- one -->\n- <!-- two -->")), /needs/u);
});

test('R7: in the fixed format, the list starts right under the heading, and indented lines belong to the item above', () => {
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n---\n- Empty\n- Loaded")), /needs/u, 'a rule line is not a list item');
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n  #### Details\n- Loaded")), null);
});

test('R8: the browser named only in a comment or a fence does not make it a browser feature', () => {
  assert.equal(usersViewProblem('X1.md', '## X1\n\nA CLI flag.\n<!-- browser -->\n'), null);
  assert.equal(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n${fence}\nplaywright test\n${fence}\n`), null);
});

test('R9: an explicit null pending list is an error, an omitted one is empty', t => {
  assert.deepEqual(readLists(tree(t, { 'scripts/users-view-baseline.json': '{"evals": [], "pending": null}' })), { problem: 'scripts/users-view-baseline.json: pending must be a list of eval file names' });
  assert.deepEqual(readLists(tree(t, { 'scripts/users-view-baseline.json': '{"evals": []}' })), { evals: [], pending: [] });
});

// The docs-index command checks the tree it sits in, so it runs from a copy of the scripts
// it needs, without this checkout's baseline (Codex round 3: nothing else may fail it).
function docsIndexIn(t, evals, { validCards = true } = {}) {
  const cards = Object.fromEntries(Object.keys(evals).map(name => [`docs/cards/${name}`, `| ${name.slice(0, -3)} Ex | A | - | S | In progress |\n`]));
  const evalFiles = Object.fromEntries(Object.entries(evals).map(([name, text]) => [`docs/evals/${name}`, text]));
  // Built first with an opt-out in each eval, so the generated indexes are fresh; then the eval under test goes in.
  const optedOut = Object.fromEntries(Object.entries(evalFiles).map(([path, text]) => [path, `${text}\nUser's view: none. Fixture.\n`]));
  const root = tree(t, { ...generated, ...cards, ...optedOut });
  for (const folder of ['scripts', 'src']) cpSync(folder, join(root, folder), { recursive: true });
  rmSync(join(root, 'scripts/users-view-baseline.json'));
  const script = join(root, 'scripts/docs-index.mjs');
  const docsIndex = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const first = docsIndex();
  // The bidi fixture's card ID is not valid, so its rebuild fails; that case checks only the escaping.
  if (validCards) assert.equal(first.status, 0, `the opted-out tree rebuilds: ${first.stdout}`);
  for (const [path, text] of Object.entries(evalFiles)) writeFileSync(join(root, path), text);
  const check = docsIndex('--check');
  // Then a plain rebuild of stale views (the empty generated parts): it writes them only when
  // there is no problem (Codex round 4: the rebuild refusal had no test of its own).
  for (const [path, text] of Object.entries(generated)) writeFileSync(join(root, path), text);
  const rebuild = docsIndex();
  const unchanged = Object.entries(generated).every(([path, text]) => readFileSync(join(root, path), 'utf8') === text);
  return { status: check.status, stdout: check.stdout, rebuild: { status: rebuild.status, stdout: rebuild.stdout, stderr: rebuild.stderr, unchanged } };
}

test('R10: the docs-index command exits 1 on the F5 problem alone, refuses to rebuild, and prints stored names escaped', t => {
  const browser = '\n\nThe Playwright journey opens the page.\n';
  const message = `docs-index: docs/evals/X1.md: a browser feature's eval needs a "User's view" heading with one list item per state the user sees (at least two), or "User's view: none" and a reason (card F5)`;
  const only = docsIndexIn(t, { 'X1.md': `## X1 — Ex (defined 2026-12-05)${browser}` });
  assert.equal(only.status, 1);
  assert.deepEqual(only.stdout.split(/\r?\n/u).filter(line => line.startsWith('docs-index: docs/')), [message], 'the F5 problem is the only problem');
  assert.equal(only.rebuild.status, 1, 'a plain rebuild exits 1');
  // Its whole output is the F5 problem: no other problem, stale notice or error (Codex round 5).
  assert.deepEqual(only.rebuild.stdout.split(/\r?\n/u).filter(Boolean), [message], 'and prints the F5 problem alone');
  assert.equal(only.rebuild.stderr, '', 'and nothing on stderr');
  assert.ok(only.rebuild.unchanged, 'and leaves the generated parts as they were');
  const passing = docsIndexIn(t, { 'X1.md': `## X1 — Ex (defined 2026-12-05)${browser}\nUser's view: none. A test-only change.\n` });
  assert.equal(passing.status, 0, `the same tree with an opt-out passes: ${passing.stdout}`);
  assert.doesNotMatch(passing.stdout, /User's view|card F5/u);
  assert.equal(passing.rebuild.status, 0, 'and rebuilds');
  assert.ok(!passing.rebuild.unchanged, 'so the stale generated parts are written');
  const bidi = String.fromCodePoint(0x202e);
  const escaped = docsIndexIn(t, { [`X${bidi}1.md`]: `## X1 — Ex (defined 2026-12-05)${browser}` }, { validCards: false });
  assert.ok(escaped.stdout.includes(`docs-index: docs/evals/X\\u202e1.md: a browser feature's eval needs`), 'the exact escaped name');
  assert.doesNotMatch(escaped.stdout, /\p{Cf}/u);
});

// Codex round 3 regressions: the fixed format (eval clarification).
test('R11: a section or keyword inside a multi-line comment or an indented block does not count', () => {
  assert.match(usersViewProblem('X1.md', evalText("Notes <!--\n### User's view\n- Empty\n- Loaded\n-->")), /needs/u);
  assert.equal(usersViewProblem('X1.md', '## X1\n\nA CLI flag.\n\n    browser\n'), null);
});

test('R12: a paragraph between the heading and the list means no states', () => {
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\nNotes follow\n2. Empty\n3. Loaded")), /needs/u);
});

test('R13: only column-0 items are states, setext lines inside an item stay in it, and a heading inside an item is not the section', () => {
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n - Loaded")), /needs/u, 'an indented line is part of the item above');
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n\n  Details\n  -------\n- Loaded")), null);
  assert.match(usersViewProblem('X1.md', evalText("- Notes\n  ### User's view\n\n- Unrelated one\n- Unrelated two")), /needs/u);
});

test('R14: any opt-out with a reason passes, and punctuation is not a reason', () => {
  assert.equal(usersViewProblem('X1.md', evalText("User's view: none\n\nUser's view: none. CLI only.")), null);
  assert.match(usersViewProblem('X1.md', evalText("User's view: none ()")), /needs a reason/u);
});

// Claude code-reviewer round regressions (commit 93428a7).
test('R15: an unclosed "<!--" in inline code or a fence does not hide the section after it', () => {
  assert.equal(usersViewProblem('X1.md', evalText(`The check ignores \`<!--\` comments.\n\n${states}`)), null, 'inline code');
  assert.equal(usersViewProblem('X1.md', evalText(`${fence}html\n<!-- x\n${fence}\n\n${states}`)), null, 'fenced block');
  assert.match(usersViewProblem('X1.md', evalText(`<!-- an unclosed comment block\n\n${states}`)), /needs/u, 'one that starts a line still hides the rest');
});

test('R16: "browsers" names the browser too', () => {
  assert.match(usersViewProblem('X1.md', '## X1\n\nWorks in all browsers.\n'), /needs a "User's view" heading/u);
  assert.match(usersViewProblem('X1.md', '## X1\n\nBROWSERS differ.\n'), /needs/u);
});

test('R17: "User\'s view-based" and "User\'s view_x" are not the section heading', () => {
  const items = '\n\n- Empty: nothing.\n- Loaded: a list.';
  assert.match(usersViewProblem('X1.md', evalText(`### User's view-based checks${items}`)), /needs/u);
  assert.match(usersViewProblem('X1.md', evalText(`### User's view_x${items}`)), /needs/u);
  assert.equal(usersViewProblem('X1.md', evalText(`### User's view: the panel${items}`)), null, 'punctuation after it is fine');
});

test('R18: the baseline lists have no name that origin/main does not have', t => {
  let text;
  try {
    text = execFileSync('git', ['show', `origin/main:${baselinePath}`], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    t.skip(`git or ${baselinePath} at origin/main is unavailable (before F5 merges, the hard-coded lists in E6 are the check)`);
    return;
  }
  const main = JSON.parse(text);
  const added = field => committed[field].filter(name => !(main[field] ?? []).includes(name));
  assert.deepEqual(added('evals'), [], 'no eval was added to the baseline');
  assert.deepEqual(added('pending'), [], 'no eval was added to pending');
});

// Codex round 4 regressions (commit 58d1f68): one scan for fences, comments and inline code.
test('R19: a fence inside a closed comment neither reveals a fenced example nor hides a later section', () => {
  const example = `browser\nNotes <!--\n${fence}\n-->\n${fence}\n## User's view\n- Empty\n- Loaded\n${fence}\n`;
  assert.match(usersViewProblem('X1.md', example), /needs a "User's view" heading/u, 'the example stays in its fence');
  assert.equal(usersViewProblem('X1.md', evalText(`Notes <!--\n${fence}\n-->\n\n${states}`)), null, 'the section after the comment counts');
  assert.equal(usersViewProblem('X1.md', evalText(`${fence}\n<!--\n${fence}\n\n${states}\n\n-->`)), null, 'a "<!--" inside a fence opens nothing');
});

test('R20: inline code "<!--" does not pair with a later comment\'s "-->"', () => {
  assert.equal(usersViewProblem('X1.md', evalText(`Example \`<!--\`\n\n${states}\n\nNotes <!-- hidden -->`)), null, 'a one-line comment later');
  assert.equal(usersViewProblem('X1.md', evalText(`Example \`\`<!--\`\`\n\n${states}\n\nNotes <!--\nhidden\n-->`)), null, 'a multi-line comment later');
  assert.match(usersViewProblem('X1.md', evalText(`Notes <!-- \`\n### User's view\n- Empty\n- Loaded\n\` -->`)), /needs/u, 'a backtick inside a comment opens no code');
});

test('R21: tabs expand to the next multiple of four columns before indentation is measured', () => {
  assert.equal(usersViewProblem('X1.md', '## X1\n\nA CLI flag.\n\n   \tbrowser\n'), null, 'three spaces and a tab reach column four');
  assert.equal(usersViewProblem('X1.md', '## X1\n\nA CLI flag.\n\n\tbrowser\n'), null, 'a tab alone');
  assert.match(usersViewProblem('X1.md', '## X1\n\nA CLI flag.\n\n  browser\n'), /needs/u, 'two spaces are not indented code');
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n\n- Empty\n\t- Retry button\n- Loaded")), null, 'a tab-indented line belongs to the item above');
});

test('R22: list items are -, *, + or a number and a dot, and a numbered list starts at 1', () => {
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n1) Empty\n2) Loaded")), /needs/u, 'a parenthesis is not a marker');
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n2. Empty\n3. Loaded")), /needs/u, 'a list starting at 2');
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n\n1. Empty\n1. Loaded")), null, 'later numbers are free');
});

test('R23: a state label may be a non-ASCII symbol; an opt-out reason still needs a letter or digit', () => {
  const check = String.fromCodePoint(0x2705);
  const cross = String.fromCodePoint(0x274c);
  assert.equal(usersViewProblem('X1.md', evalText(`### User's view\n\n- ${check}\n- ${cross}`)), null, 'check marks are visible labels');
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- ...\n- ?!")), /needs/u, 'punctuation is not a label');
  assert.match(usersViewProblem('X1.md', evalText("### User's view\n\n- +\n- =")), /needs/u, 'ASCII symbols are not a label');
  assert.match(usersViewProblem('X1.md', evalText(`User's view: none ${check}`)), /needs a reason/u, 'a symbol is not a reason');
});

test('R24: the scan keeps line numbers, drops fence lines and blanks comment text', () => {
  assert.deepEqual(visibleLines(`a <!-- b -->\n${fence}\nc\n${fence}\nd\tx`), [
    { number: 0, text: 'a           ' },
    { number: 4, text: 'd   x' },
  ]);
  assert.deepEqual(visibleLines(`- ${fence}md\n  hidden\n  ${fence}\ne`), [{ number: 3, text: 'e' }], 'a fence may open on a list item line');
  assert.deepEqual(visibleLines(`${fence}\nnever closed`), [], 'an unclosed fence hides the rest');
});

// Codex round 5 regressions (commit 3327cfe).
test('R25: a line four or more columns in neither opens nor closes a fence, except relative to a list item', () => {
  assert.match(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n    ${fence}\nThe browser displays results\n`), /needs a "User's view" heading/u, 'indented code opens no fence');
  assert.match(usersViewProblem('X1.md', evalText(`${fence}\n    ${fence}\n### User's view\n- Empty\n- Loaded\n${fence}`)), /needs/u, 'nor closes one');
  assert.deepEqual(visibleLines(`    ${fence}\nshown`), [{ number: 0, text: `    ${fence}` }, { number: 1, text: 'shown' }]);
  assert.deepEqual(visibleLines(`- a\n     ${fence}\n  hidden\n     ${fence}\nb`), [{ number: 0, text: '- a' }, { number: 4, text: 'b' }], 'three columns past the item content opens and closes');
  assert.deepEqual(visibleLines(`- a\n      ${fence}\n  shown`), [{ number: 0, text: '- a' }, { number: 1, text: `      ${fence}` }, { number: 2, text: '  shown' }], 'four columns past it is indented code');
});

test('R26: a fence opened in a list item ends when the item ends', () => {
  assert.equal(usersViewProblem('X1.md', evalText(`- ${fence}md\n  example\n${states}`)), null, 'opened on the item line');
  assert.equal(usersViewProblem('X1.md', evalText(`- Notes\n  ${fence}\n  example\n\n${states}`)), null, 'opened on a continuation line');
  assert.match(usersViewProblem('X1.md', evalText(`- Notes\n  ${fence}\n  ### User's view\n\n  - Empty\n  - Loaded\n  ${fence}`)), /needs/u, 'indented lines stay in the fence');
});

test('R27: a boundary line is one rule character repeated, or an all-= or all-- underline', () => {
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n- Empty\n-=*\n- Loaded")), null, 'mixed characters run on in the item');
  assert.equal(usersViewProblem('X1.md', evalText("### User's view\n- Empty\n=-=\n- Loaded")), null);
  for (const rule of ['* * *', '___', '- - -', '===', '--']) {
    assert.match(usersViewProblem('X1.md', evalText(`### User's view\n- Empty\n${rule}\n- Loaded`)), /needs/u, rule);
  }
});

// Codex round 6 regressions (R28 and R29).
test('R28: leaving a nested list item returns to the item around it', () => {
  const text = `- Notes\n  - Detail\n    ${fence}\n    nested example\n  Back in parent\n     ${fence}\n  browser\n     ${fence}\nafter`;
  assert.deepEqual(visibleLines(text).map(line => line.number), [0, 1, 4, 8], 'the second fence is three columns past the parent item content, so it hides "browser"');
  assert.equal(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n${text}\n`), null, "a browser named only inside the fence asks for no User's view");
});

test('R29: a thematic break such as "- - -" is not a list item', () => {
  for (const rule of ['- - -', '* * *', '---', ' - - - ']) {
    assert.deepEqual(visibleLines(`${rule}\n    ${fence}\n  The browser displays results`).map(line => line.number), [0, 1, 2], rule);
    assert.match(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n${rule}\n    ${fence}\n  The browser displays results\n`) ?? '', /needs a "User's view" heading/u, rule);
  }
});

// Codex round 7 regressions (R30 and R31).
test('R30: a dedented line that starts inside a comment still ends the list item', () => {
  const body = `- Notes <!--\n-->\n    ${fence}\n  The browser displays results\n`;
  assert.deepEqual(visibleLines(body).map(line => line.number), [0, 1, 2, 3, 4]);
  assert.match(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n${body}`) ?? '', /needs a "User's view" heading/u);
});

test('R31: a thematic break with a comment after it is not a list item', () => {
  for (const rule of ['- - - <!-- divider -->', '* * *<!-- x -->', '___ <!-- a --> <!-- b -->']) {
    const body = `${rule}\n    ${fence}\n  The browser displays results\n`;
    assert.match(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n${body}`) ?? '', /needs a "User's view" heading/u, rule);
  }
});

// Codex round 8 regression (R32).
test('R32: an unclosed "<!--" after a thematic break is text, so the line is a list item', () => {
  const body = `- - - <!-- unfinished\n    ${fence}\n  The browser displays results\n    ${fence}\n`;
  assert.deepEqual(visibleLines(body).map(line => line.number), [0, 4], 'the fence belongs to the list item and hides the line');
  assert.equal(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n${body}`), null);
  const closedLater = `- - - <!-- note\n-->\n    ${fence}\n  The browser displays results\n`;
  assert.match(usersViewProblem('X1.md', `## X1\n\nA CLI flag.\n\n${closedLater}`) ?? '', /needs a "User's view" heading/u, 'closed later, it is a comment and the line a thematic break');
});

// Codex round 9 regression (R33).
test('R33: a non-breaking space is text, not indentation, so it cannot close a fence', () => {
  const nbsp = String.fromCodePoint(0xa0);
  assert.match(usersViewProblem('X1.md', evalText(`${fence}md\n${nbsp}${fence}\n${states}\n${fence}`)) ?? '', /needs/u, 'the example stays inside the fence');
  assert.deepEqual(visibleLines(`${fence}\n${nbsp}${fence}\nhidden\n${fence}\nshown`).map(line => line.number), [4]);
});

// Codex round 10 regression (R34).
test('R34: a line or paragraph separator inside a line does not stop a fence opener or a comment', () => {
  for (const code of [0x2028, 0x2029]) {
    const sep = String.fromCodePoint(code);
    assert.match(usersViewProblem('X1.md', evalText(`${fence}md${sep}example\n${states}\n${fence}`)) ?? '', /needs/u, `${code.toString(16)}: the example stays inside the fence`);
    assert.deepEqual(visibleLines(`${fence}md${sep}x\nhidden\n${fence}\nshown`).map(line => line.number), [3], code.toString(16));
    assert.deepEqual(visibleLines(`<!-- a${sep}b -->shown`).map(line => line.text.trim()), ['shown'], `${code.toString(16)}: a closed comment`);
  }
});
