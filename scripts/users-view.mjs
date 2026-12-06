// Card F5: an eval for a browser feature lists what the user sees, state by state, before
// any code (Lauren Tan's statechart step). docs-index --check runs usersViewProblems on every
// eval; evals that named the browser before F5 are listed in users-view-baseline.json.
import { readFileSync } from 'node:fs';

export const baselineUrl = new URL('./users-view-baseline.json', import.meta.url);

// Names Playwright or the browser as whole words (eval clarification).
const browserFeature = /\b(?:playwright|browser)\b/iu;
const apostrophe = `['${String.fromCodePoint(0x2019)}]`;
const heading = new RegExp(`^#{2,4} +User${apostrophe}s view\\b`, 'iu');
const anyHeading = /^#{1,6} /u;
const none = new RegExp(`^User${apostrophe}s view: *none\\b(.*)$`, 'imu');
const listItem = /^\s*(?:[-*]|\d+\.) +\S/u;

/** True when the text holds a User's view heading with at least two list items before the next heading. */
export function hasUsersView(text) {
  const lines = text.split(/\r?\n/u);
  return lines.some((line, index) => {
    if (!heading.test(line)) return false;
    const next = lines.slice(index + 1).findIndex(after => anyHeading.test(after));
    const section = lines.slice(index + 1, next === -1 ? undefined : index + 1 + next);
    return section.filter(item => listItem.test(item)).length >= 2;
  });
}

/** Why one eval is acceptable or not: null, or the problem to report. */
export function usersViewProblem(name, text) {
  if (!browserFeature.test(text)) return null;
  const skipped = text.match(none);
  if (skipped) {
    return skipped[1].replace(/^[\s:;,.—–-]+/u, '').trim() ? null : `docs/evals/${name}: "User's view: none" needs a reason after it`;
  }
  if (hasUsersView(text)) return null;
  return `docs/evals/${name}: a browser feature's eval needs a "User's view" heading with one list item per state the user sees (at least two), or "User's view: none" and a reason (card F5)`;
}

/**
 * Problems for the eval files ({ id, name, text }), given the baselined names. A baselined
 * eval passes as it is; the baseline only shrinks, so a name whose eval now passes on its
 * own, or that has no file, is a problem until it is removed.
 */
export function usersViewProblems(evals, baseline = readBaseline(), pending = readPending()) {
  const problems = [];
  const byName = new Map(evals.map(file => [file.name, file]));
  const open = new Set(pending);
  for (const name of [...baseline, ...pending]) {
    const file = byName.get(name);
    if (!file) {
      // A pending eval is on an open pull request and may not be on this branch yet.
      if (!open.has(name)) problems.push(`scripts/users-view-baseline.json: ${name} has no eval file; remove it from the baseline`);
    } else if (usersViewProblem(name, file.text) === null) problems.push(`scripts/users-view-baseline.json: ${name} passes now; remove it from the baseline`);
  }
  const listed = new Set([...baseline, ...pending]);
  for (const file of evals) {
    if (file.id === 'history' || listed.has(file.name)) continue;
    const problem = usersViewProblem(file.name, file.text);
    if (problem) problems.push(problem);
  }
  return problems;
}

export function readBaseline(url = baselineUrl) {
  return JSON.parse(readFileSync(url, 'utf8')).evals;
}

/** Evals on pull requests that were open when F5 landed; see pendingAbout in the baseline file. */
export function readPending(url = baselineUrl) {
  return JSON.parse(readFileSync(url, 'utf8')).pending ?? [];
}
