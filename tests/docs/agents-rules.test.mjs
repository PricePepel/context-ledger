// Card H13: the rule that a repeated review finding becomes a check stays written down.
// The checks look for the rule's parts, not its exact wording.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('AGENTS.md section 4 defines a repeat and turns it into a check', () => {
  const step = read('AGENTS.md').split('## 4.')[1].split('## 5.')[0].split(/\n5\. /u)[1].split(/\n6\. /u)[0];
  assert.match(step, /repeat/iu, 'names a repeated finding');
  assert.match(step, /same rule|same misuse/iu, 'says what makes it a repeat');
  assert.match(step, /cite/iu, 'asks for the earlier entry');
  assert.match(step, /scripts\/check\.mjs/u, 'the fix adds a check rule');
  assert.match(step, /changes the API|API change/u, 'or an API change');
  // Card H17: a card's evals are in docs/evals/<ID>.md.
  assert.match(step, /why[^.]*docs\/evals\/<ID>\.md|docs\/evals\/<ID>\.md[^.]*why/iu, 'and records the exception in the card\'s evals file');
});

test('the PR template runs the check and asks about repeated findings', () => {
  const template = read('.github/pull_request_template.md');
  assert.match(template, /node scripts\/check\.mjs/u);
  const line = template.split('\n').find(text => /repeat/iu.test(text));
  assert.ok(line, 'a checklist line about repeated findings');
  assert.match(line, /scripts\/check\.mjs/u);
  assert.match(line, /docs\/evals\/<ID>\.md/u, 'the exception is recorded in the card\'s evals file');
});

// Card H17: the rules and the template name the per-card files and the index script.
test('AGENTS.md and the PR template point to the per-card files and docs-index', () => {
  const agents = read('AGENTS.md');
  const template = read('.github/pull_request_template.md');
  assert.match(agents, /`docs\/cards\/<ID>\.md`, holding its board row/u);
  // Card H28: pull requests leave the generated parts alone, and the merge driver is named.
  assert.match(agents, /A pull request changes only its own card, eval and handoff files/u);
  assert.match(agents, /git config merge\.docs-index\.driver "node scripts\/docs-index-merge\.mjs %O %A %B %P"/u);
  assert.doesNotMatch(agents, /then run `node scripts\/docs-index\.mjs`/u);
  assert.match(agents, /eval first in `docs\/evals\/<ID>\.md`/u);
  assert.match(agents, /top of `docs\/handoff\/<ID>\.md`/u);
  assert.match(agents, /node scripts\/docs-index\.mjs --check --base origin\/main/u);
  for (const text of [agents, template]) {
    assert.doesNotMatch(text, /(?:in|Update|updating) `docs\/(?:evals|handoff)\.md`/u, 'no instruction to write to the old shared files');
  }
  assert.match(template, /node scripts\/docs-index\.mjs --check --base origin\/main/u);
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
  assert.match(review, /Every defect it reports, high, medium or low, is a finding/u, 'a low defect is still a finding');
  assert.match(review, /High and medium findings block/u, 'the stop rule is unchanged');
  assert.match(review, /not a defect is labelled `Nit`, `Optional` or `FYI`: it does not block[^.]*never dropped silently/u, 'only comments that are not defects skip the fix, and they are kept');
  const five = four.split(/\n5\. /u)[1].split(/\n6\. /u)[0];
  assert.match(five, /^Fix the findings, each with a regression test/u, 'every finding is fixed with a test, as before H16');
  assert.match(five, /review the fixed diff again until a round, on the final diff, has no high or medium finding/u, 'the last review covers the final diff');
  assert.match(five, /low finding from that last round goes to a Backlog card/u, 'a late low finding is kept');
  assert.match(five, /names the commit it reviewed/u, 'the last review is tied to a commit');
  assert.doesNotMatch(four, /\b(?:may|can) (?:skip|merge with)\b[^.]*\b(?:high|medium)\b/iu, 'a smoke test: no "may skip" or "can merge with" exception for high or medium findings; other wordings are for the spec review');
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
  assert.match(template, /every finding fixed with a regression test \(a low finding from the last round may go to a Backlog card\)/u, 'the checklist asks for the same fix rule as AGENTS.md');
});
