// Card F5: regressions from Codex rounds 6 to 10 on the eval scan (docs/evals/F5.md, R28 to R34).
// Earlier rounds are in users-view.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usersViewProblem, visibleLines } from '../../scripts/users-view.mjs';

const fence = '`'.repeat(3);
const evalText = body => `## X1 — A feature (defined 2026-12-05)\n\nThe Playwright journey opens the page.\n\n${body}\n\n| # | What | Result |\n`;
const states = "### User's view\n\n- Empty: the page says no sessions yet.\n- Loaded: a list of sessions, newest first.";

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
  // The closer is indented, so it does not end a list item by itself (Codex round 12).
  const closedLater = `- - - <!-- note\n  -->\n    ${fence}\n  The browser displays results\n`;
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

// Codex round 11: R34 caught only the fence opener; each other pattern gets its own case.
test('R35: a line or paragraph separator inside a line keeps a state, an opt-out and a thematic break', () => {
  for (const code of [0x2028, 0x2029]) {
    const sep = String.fromCodePoint(code);
    const label = code.toString(16);
    const sepStates = `### User's view\n\n- Empty:${sep}the page says no sessions yet.\n- Loaded: a list of sessions, newest first.`;
    assert.equal(usersViewProblem('X1.md', evalText(sepStates)), null, `${label}: a state label with a separator still counts`);
    assert.equal(usersViewProblem('X1.md', evalText(`User's view: none${sep}it is a CLI flag.`)), null, `${label}: an opt-out reason after a separator still counts`);
    assert.deepEqual(visibleLines(`- - - <!-- a${sep}b -->\n    ${fence}\n  The browser displays results`).map(line => line.number), [0, 1, 2], `${label}: a closed comment after a thematic break`);
    assert.deepEqual(visibleLines(`- - - <!-- a${sep}b\n  c -->\n    ${fence}\n  The browser displays results`).map(line => line.number), [0, 1, 2, 3], `${label}: an open comment after a thematic break`);
  }
});

// Codex round 13 regression (R36).
test('R36: a tab expands by code points, so a character outside the BMP is one column', () => {
  const astral = String.fromCodePoint(0x10400);
  assert.equal(visibleLines(`ab${astral}\tx`)[0].text, `ab${astral} x`, 'three columns, then a tab to column four');
  // Codex round 14: a comment blanks it to one space, so the columns after it stay put.
  assert.equal(visibleLines(`<!--${astral}-->\tx`)[0].text, `${' '.repeat(12)}x`, 'nine columns of comment, then a tab to column twelve');
});
