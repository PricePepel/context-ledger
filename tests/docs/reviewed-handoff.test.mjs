// Card E2 (review round 2): the docs check asks for a hand-off note once a card's eval
// holds a review, since the note was missed in H20g and again in E2.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, handoffProblems } from '../../scripts/docs-index.mjs';

test('E2: a reviewed card without a hand-off note is a problem', () => {
  const evals = [
    { id: 'Z1', text: '## Z1\n\n### Review\n\nRound 1' },
    { id: 'Z2', text: '## Z2\n\n### Review of Z2 (2026-12-24)\n' },
    { id: 'Z3', text: '## Z3\n\nNo review yet. ### Review\n### Reviewers\n' },
    { id: 'H24', text: '### Review of H24\n' },
    { id: 'history', text: '### Review\n' },
  ];
  const problems = handoffProblems(evals, [{ id: 'Z2' }]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^docs\/evals\/Z1\.md: .* write docs\/handoff\/Z1\.md/u);
});

test('E2: the check runs on this repository and every reviewed card has its note', () => {
  const { problems } = build(fileURLToPath(new URL('../..', import.meta.url)));
  assert.deepEqual(problems.filter(problem => problem.includes('hand-off note')), []);
});
