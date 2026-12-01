// Card H24: every ADR number in docs/architecture.md names one decision, so a citation
// such as "ADR-19" points at exactly one place.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const architecture = read('docs/architecture.md');

// A decision is defined by a list item that opens with its bold number and a comma, as in
// "- **ADR-19, the parcel: ...**". Items such as "**ADR-7c in practice**" or
// "**ADR-9a against ADR-8**" discuss a decision already defined, so they are not counted.
const definition = /^\s*[-*] \*\*ADR-(\d+[a-z]?),/u;
const boldAdrItem = /^\s*[-*] \*\*ADR-\d+[a-z]?\b/u;
// Bold ADR list items that discuss a decision instead of defining one (H24 review, round 1:
// a definition written another way must not slip past the repeat check unseen).
const discussions = [/^\s*[-*] \*\*ADR-7c in practice\b/u, /^\s*[-*] \*\*ADR-9a against ADR-8\b/u];

function adrDefinitions(text) {
  const found = [];
  for (const [index, line] of text.split('\n').entries()) {
    const match = definition.exec(line);
    if (match) found.push({ number: match[1], line: index + 1 });
  }
  return found;
}

function repeatedAdrs(text) {
  const lines = new Map();
  for (const { number, line } of adrDefinitions(text)) lines.set(number, [...(lines.get(number) ?? []), line]);
  return [...lines].filter(([, at]) => at.length > 1).map(([number, at]) => ({ number, lines: at }));
}

// Bold ADR list items that are neither a definition nor a known discussion item.
function unreadItems(text) {
  return text.split('\n').filter(line => boldAdrItem.test(line) && !definition.test(line)
    && !discussions.some(pattern => pattern.test(line)));
}

test('H24: no ADR number in docs/architecture.md is defined twice', () => {
  assert.deepEqual(repeatedAdrs(architecture), []);
});

test('H24: every bold ADR list item is a definition or a known discussion item', () => {
  assert.deepEqual(unreadItems(architecture), []);
  assert.deepEqual(unreadItems('- **ADR-99. A new decision.** Text.'), ['- **ADR-99. A new decision.** Text.']);
  assert.deepEqual(unreadItems('- **ADR-99 (X), a new decision.** Text.'), ['- **ADR-99 (X), a new decision.** Text.']);
});

test('H24: the renumbered decisions keep their place', () => {
  const byNumber = new Map(adrDefinitions(architecture).map(({ number, line }) => [number, architecture.split('\n')[line - 1]]));
  assert.match(byNumber.get('19'), /the parcel/u);
  assert.match(byNumber.get('22'), /mappers for more model pairs/u);
  assert.match(byNumber.get('10a'), /origin-scoped browser session/u);
  assert.match(byNumber.get('10b'), /Windows token write/u);
});

test('H24 review round 1: the H15 token-write handoff cites ADR-10b, not P1f\'s ADR-10a', () => {
  // Card H17 moved H15's checkpoint to docs/handoff/H15.md.
  const h15 = read('docs/handoff/H15.md').split('\n').filter(line => line.includes('writeTokenFile'));
  assert.ok(h15.length > 0);
  for (const line of h15) {
    assert.doesNotMatch(line, /ADR-10a/u);
    assert.match(line, /ADR-10b/u);
  }
});

test('H24: a repeated number is reported with both lines, and a discussion item is not a definition', () => {
  const text = [
    '- **ADR-19, one decision.** Text.',
    '- **ADR-7c in practice (P2c).** Discussion, not a definition.',
    '- **ADR-9a against ADR-8.** Discussion.',
    '- **ADR-19, another decision.** Text.',
  ].join('\n');
  assert.deepEqual(repeatedAdrs(text), [{ number: '19', lines: [1, 4] }]);
  assert.deepEqual(adrDefinitions(text).map(({ number }) => number), ['19', '19']);
  assert.deepEqual(unreadItems(text), []);
});
