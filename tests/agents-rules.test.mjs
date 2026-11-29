// Card H13: the rule that a repeated review finding becomes a check stays written down.
// The checks look for the rule's parts, not its exact wording.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('AGENTS.md section 4 defines a repeat and turns it into a check', () => {
  const step = read('AGENTS.md').split('## 4.')[1].split('## 5.')[0].split(/\n5\. /u)[1].split(/\n6\. /u)[0];
  assert.match(step, /repeat/iu, 'names a repeated finding');
  assert.match(step, /same rule|same misuse/iu, 'says what makes it a repeat');
  assert.match(step, /cite/iu, 'asks for the earlier entry');
  assert.match(step, /scripts\/check\.mjs/u, 'the fix adds a check rule');
  assert.match(step, /changes the API|API change/u, 'or an API change');
  assert.match(step, /why[^.]*docs\/evals\.md|docs\/evals\.md[^.]*why/iu, 'and records the exception in docs/evals.md');
});

test('the PR template runs the check and asks about repeated findings', () => {
  const template = read('.github/pull_request_template.md');
  assert.match(template, /node scripts\/check\.mjs/u);
  const line = template.split('\n').find(text => /repeat/iu.test(text));
  assert.ok(line, 'a checklist line about repeated findings');
  assert.match(line, /scripts\/check\.mjs/u);
  assert.match(line, /docs\/evals\.md/u, 'the exception is recorded in docs/evals.md');
});

// Card H12: a rule the check enforces is named once, beside the check, not restated as a
// manual step that drifts from it.
// One bullet names the check, its four rules and where a new rule goes. No other bullet
// names a rule only the check enforces (listen, HTML sinks, code points) or asks for a scan.
// A bullet runs on over indented or wrapped lines until the next bullet or a blank line.
export function sectionSixProblems(agents) {
  const section = agents.match(/^## 6\.[^\n]*\n([\s\S]*?)^## 7\./mu)?.[1];
  if (!section) return ['no section 6'];
  const bullets = [];
  for (const line of section.split(/\r?\n/u)) {
    if (line.startsWith('- ')) bullets.push(line);
    else if (line.trim() && bullets.length) bullets[bullets.length - 1] += ` ${line.trim()}`;
    else if (!line.trim()) bullets.push('');
  }
  const named = bullets.filter(Boolean);
  const checker = named.filter(line => /node scripts\/check\.mjs/u.test(line));
  const problems = [];
  if (checker.length !== 1) problems.push(`${checker.length} bullets name the check`);
  const [line = ''] = checker;
  for (const [name, pattern] of [['loopback', /loopback/iu], ['HTML sinks', /innerHTML|HTML sink/u], ['raw characters', /raw control/iu], ['code points', /code points/iu], ['add to the check', /add to the check/iu]]) {
    if (!pattern.test(line)) problems.push(`the check bullet does not name ${name}`);
  }
  for (const other of named.filter(bullet => !checker.includes(bullet))) {
    const restates = /innerHTML|textContent|HTML sink|\blisten\b|loopback|code points/iu.test(other)
      || /\b(?:scan|check that|make sure|verify)\b[^.]*\b(?:raw|control|format|bidi)\b/iu.test(other);
    if (restates) problems.push(`restated: ${other.slice(0, 60)}`);
  }
  return problems;
}

test('AGENTS.md section 6 points to the check instead of restating its rules', () => {
  assert.deepEqual(sectionSixProblems(read('AGENTS.md')), []);
});

test('the section 6 rule fails on a removed rule list, a second copy, or a manual scan', () => {
  const agents = read('AGENTS.md');
  const checkerLine = agents.split(/\r?\n/u).find(line => line.startsWith('- ') && line.includes('node scripts/check.mjs'));
  assert.notEqual(sectionSixProblems(agents.replace(checkerLine, '- Run `node scripts/check.mjs`.')).length, 0, 'rule list removed');
  assert.notEqual(sectionSixProblems(agents.replace(checkerLine, `${checkerLine}\n${checkerLine}`)).length, 0, 'duplicated');
  assert.notEqual(sectionSixProblems(agents.replace(checkerLine, `${checkerLine}\n- Scan the tests and source for raw control characters.`)).length, 0, 'manual scan');
  assert.notEqual(sectionSixProblems(agents.replace(checkerLine, `${checkerLine}\n- Browser rendering uses \`textContent\`, never \`innerHTML\`.`)).length, 0, 'a rule restated without a scan verb');
  assert.notEqual(sectionSixProblems(agents.replace(checkerLine, `${checkerLine}\n- Before a PR, look through the changed files\n  and scan them for raw bidi characters.`)).length, 0, 'a scan on a wrapped line');
  assert.notEqual(sectionSixProblems(agents.replace(checkerLine, `${checkerLine}\n- The server binds to loopback only.`)).length, 0, 'the listen rule restated');
});

// Card H16: practices from spec-kit (clarify), superpowers (spec then code review, fresh
// evidence), the Google review guide (severity labels) and the OpenAI harness post (short map).
// The checks look for each part, and for the stop rule staying as strong as before.
const sectionFour = agents => agents.split('## 4.')[1].split('## 5.')[0];

test('AGENTS.md section 4 asks for clarifications, two-part reviews and fresh evidence', () => {
  const four = sectionFour(read('AGENTS.md'));
  const one = four.split(/\n1\. /u)[1].split(/\n2\. /u)[0];
  assert.match(one, /Clarifications:/u, 'a clarifications list under the eval');
  assert.match(one, /up to five/iu, 'capped, so it stays cheap');
  assert.match(one, /Q: .*A: /u, 'recorded as question and answer');
  assert.match(one, /Clarifications: none/u, 'or says there are none');
  const three = four.split(/\n3\. /u)[1].split(/\n4\. /u)[0];
  assert.match(three, /after your last change/iu, 'evidence is fresh');
  const review = four.split(/\n4\. /u)[1].split(/\n5\. /u)[0];
  assert.match(review, /different agent or model/u, 'still independent');
  assert.match(review, /human[^.]*security, export or signing/u, 'still a human for security');
  assert.match(review, /- Spec:[^\n]*eval/u, 'a spec part against the eval');
  assert.match(review, /support every claim/u, 'claims checked against results');
  assert.match(review, /- Code:[^\n]*tests that would fail/u, 'a code part that checks the tests');
  assert.match(review, /not your chat history/u, 'the reviewer is not anchored');
  assert.match(review, /never tell it what not to flag/u, 'the reviewer is not muzzled');
  assert.match(review, /High and medium findings block/u, 'the stop rule is unchanged');
  assert.match(review, /`Nit`, `Optional` or `FYI`: they do not block[^.]*never dropped silently/u, 'minor items are kept, and do not block');
  const five = four.split(/\n5\. /u)[1].split(/\n6\. /u)[0];
  assert.match(five, /Fix the high and medium findings, each with a regression test/u, 'blocking findings are fixed with tests');
  assert.match(five, /review the fixed diff again until a round, on the final diff, has none/u, 'the last review covers the final diff');
  assert.doesNotMatch(four, /\b(?:may|can) (?:skip|merge with)\b[^.]*\b(?:high|medium)\b/iu, 'no later sentence lets a blocking finding through');
});

test('the rules file stays a short map', () => {
  assert.ok(read('AGENTS.md').split('\n').length <= 90, 'AGENTS.md at most 90 lines');
  assert.ok(read('.github/pull_request_template.md').split('\n').length <= 40, 'PR template at most 40 lines');
});

test('the PR template asks for a walkthrough, evidence and both review parts', () => {
  const template = read('.github/pull_request_template.md');
  assert.match(template, /^## Walkthrough\r?$/mu);
  assert.match(template, /^## Evidence\r?$/mu);
  assert.match(template, /Clarifications:/u);
  assert.match(template, /both parts \(spec, then code\)/u);
});

test('the review-rounds guard reads each card once and averages the last ones', async () => {
  const { reviewRounds, meanRounds, cohort } = await import('../scripts/review-rounds.mjs');
  const text = [
    '# Evals',
    '## A1 — card',
    '- **Codex review, round 1:** two medium.',
    'Codex round 3 had none. Round 7 of the bench ran long.',
    '```',
    '## A1 — card',
    'Codex round 9 in an example',
    '```',
    '## B2 — no review',
    'The bench ran round 4 of 5.',
    '## C3: card',
    'Claude review round 2: clean.',
    '## A1 — card',
    'Codex round 9',
  ].join('\r\n');
  const cards = reviewRounds(text);
  // Experiment rounds, fenced examples and later copies of a heading are not counted.
  assert.deepEqual(cards, [{ heading: 'A1 — card', rounds: 3 }, { heading: 'C3: card', rounds: 2 }]);
  assert.equal(meanRounds(cards), 2.5);
  assert.equal(meanRounds([]), 0);
  assert.deepEqual(cohort(cards, ['C3', 'A1']), { picked: [cards[1], cards[0]], missing: [] });
  assert.deepEqual(cohort(cards, ['A1', 'B2', 'Z9']).missing, ['B2', 'Z9'], 'an unreviewed or absent card is reported');
  assert.deepEqual(cohort(cards, ['A']).missing, ['A'], 'an ID matches whole, not as a prefix');
});
