// Card H24: every ADR number in docs/architecture.md names one decision, so a citation
// such as "ADR-19" points at exactly one place.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const architecture = readFileSync(new URL('../docs/architecture.md', import.meta.url), 'utf8');

// A decision is defined by a list item that opens with its bold number and a comma, as in
// "- **ADR-19, the parcel: ...**". Items such as "**ADR-7c in practice**" or
// "**ADR-9a against ADR-8**" discuss a decision already defined, so they are not counted.
export function adrDefinitions(text) {
  const found = [];
  for (const [index, line] of text.split('\n').entries()) {
    const match = /^\s*[-*] \*\*ADR-(\d+[a-z]?),/u.exec(line);
    if (match) found.push({ number: match[1], line: index + 1 });
  }
  return found;
}

export function repeatedAdrs(text) {
  const lines = new Map();
  for (const { number, line } of adrDefinitions(text)) lines.set(number, [...(lines.get(number) ?? []), line]);
  return [...lines].filter(([, at]) => at.length > 1).map(([number, at]) => ({ number, lines: at }));
}

test('H24: no ADR number in docs/architecture.md is defined twice', () => {
  assert.deepEqual(repeatedAdrs(architecture), []);
});

test('H24: the renumbered decisions keep their place', () => {
  const byNumber = new Map(adrDefinitions(architecture).map(({ number, line }) => [number, architecture.split('\n')[line - 1]]));
  assert.match(byNumber.get('19'), /the parcel/u);
  assert.match(byNumber.get('22'), /mappers for more model pairs/u);
  assert.match(byNumber.get('10a'), /origin-scoped browser session/u);
  assert.match(byNumber.get('10b'), /Windows token write/u);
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
});
