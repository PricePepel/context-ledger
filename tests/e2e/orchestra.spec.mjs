// Card U13: the orchestration panel, a preview on simulated data in the console demo.
// autoplay=0 keeps the simulation still, so each Step is one move the test can check.
import { expect, test } from './fixtures.mjs';

const demoUrl = '/console/?demo&autoplay=0';
const rlo = String.fromCodePoint(0x202e);

/** Every request the page makes, as "METHOD /path". */
function watchRequests(page) {
  const seen = [];
  page.on('request', request => seen.push(`${request.method()} ${new URL(request.url()).pathname}`));
  return seen;
}

const card = (page, id) => page.locator(`.task-card[data-task="${id}"]`);
const column = (page, stage) => page.locator(`.stage[data-stage="${stage}"]`);

test('U13: the demo shows the orchestration preview; the live console neither shows nor loads it', async ({ page }) => {
  const seen = watchRequests(page);
  await page.goto(demoUrl);
  const panel = page.locator('#orchestra');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.orchestra-mode')).toHaveText(/simulated/iu);
  await expect(panel).toContainText('Nothing here starts a process');
  await expect(page.locator('.task-card')).toHaveCount(4);
  for (const stage of ['queued', 'working', 'review', 'green', 'ready']) await expect(column(page, stage)).toHaveCount(1);
  expect(seen.filter(entry => !entry.startsWith('GET '))).toEqual([]);

  seen.length = 0;
  await page.goto('/console/');
  await expect(page.locator('#office')).toBeVisible();
  await expect(panel).toBeHidden();
  // Give the live page time to poll once, then check it never asked for the panel's
  // code or its stylesheet (Codex review: the panel adds the stylesheet in demo mode).
  await page.waitForTimeout(500);
  expect(seen.filter(entry => entry.includes('orchestra'))).toEqual([]);
  expect(seen.filter(entry => !entry.startsWith('GET '))).toEqual([]);
});

test('U13: a new task takes the suggested worker and waits in the queue', async ({ page }) => {
  await page.goto(demoUrl);
  const form = page.locator('#orchestra-form');
  await form.locator('#task-kind').selectOption('implement');
  await expect(form.locator('#task-worker')).toHaveValue('claude-sonnet');
  await expect(form.locator('#task-suggestion')).toContainText('Sonnet 5.5');
  await form.locator('#task-cost').check();
  await expect(form.locator('#task-worker')).toHaveValue('codex-sol');
  await expect(form.locator('#task-suggestion')).toContainText('GPT-6.1 Sol');

  // Refused: no definition of done.
  await form.locator('#task-title').fill('Doctor reports the task cap');
  await form.locator('#task-spec').fill('context-ledger doctor prints the open-task cap.');
  await form.getByRole('button', { name: 'Queue task' }).click();
  await expect(form.locator('#task-note')).toContainText('definition of done');
  await expect(page.locator('.task-card')).toHaveCount(4);

  await form.locator('#task-done').fill('A node test shows the cap in the output.');
  await form.getByRole('button', { name: 'Queue task' }).click();
  const added = card(page, 'doctor-reports-the-task-cap');
  await expect(added).toHaveCount(1);
  await expect(column(page, 'queued').locator('.task-card[data-task="doctor-reports-the-task-cap"]')).toHaveCount(1);
  await expect(added).toContainText('codex/doctor-reports-the-task-cap');
  await expect(added).toContainText('GPT-6.1 Sol');
  await expect(added).toContainText('Claude Opus 5.5');
  await expect(page.locator('#orchestra-capacity')).toContainText('3 of 3');
});

test('U13: tests decide readiness, and the review lane shows the AI verdict as advice', async ({ page }) => {
  await page.goto(demoUrl);
  const step = page.locator('#orchestra-step');
  await step.click();
  await step.click();
  // The reviewer asked for changes, but the tests are green: ready for a person to merge.
  await expect(column(page, 'ready').locator('.task-card[data-task="supersession-fields"]')).toHaveCount(1);
  const lane = page.locator('#review-lane');
  await expect(lane).toContainText('advice, not a gate');
  const row = lane.locator('.lane-row[data-task="supersession-fields"]');
  await expect(row.locator('.lane-tests')).toContainText('0 failed');
  await expect(row.locator('.lane-verdict')).toContainText('changes requested');
  await expect(row.locator('.lane-ready')).toContainText('Ready for a human merge');

  // The importer's tests failed once, so it went back to its worker.
  await expect(column(page, 'working').locator('.task-card[data-task="codex-importer-backfill"]')).toHaveCount(1);
  await expect(card(page, 'codex-importer-backfill').locator('.task-flag')).toContainText('back to the worker');

  // The prompt-template worker changed a test file: held at tests green for a person.
  await step.click();
  await step.click();
  await expect(column(page, 'green').locator('.task-card[data-task="worker-prompt-template"]')).toHaveCount(1);
  await expect(card(page, 'worker-prompt-template').locator('.task-flag')).toContainText('test file');
  await expect(lane.locator('.lane-row[data-task="worker-prompt-template"] .lane-ready')).toContainText('Not ready');
  // For the PR and the docs: the panel after four steps (CONSOLE_SHOTS_DIR, like console.spec).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#orchestra').screenshot({ path: `${process.env.CONSOLE_SHOTS_DIR ?? 'test-results/console'}/10-orchestration.png` });
});

test('U13: merging a ready task frees a slot for the queue', async ({ page }) => {
  await page.goto(demoUrl);
  await expect(page.locator('#orchestra-capacity')).toContainText('3 of 3');
  await page.locator('#orchestra-step').click();
  await page.locator('#orchestra-step').click();
  await card(page, 'supersession-fields').getByRole('button', { name: 'Mark merged' }).click();
  await expect(card(page, 'supersession-fields')).toHaveCount(0);
  await expect(page.locator('#orchestra-merged')).toContainText('Supersession');
  await page.locator('#orchestra-step').click();
  await expect(column(page, 'working').locator('.task-card[data-task="summarise-review-findings"]')).toHaveCount(1);
});

test('U13: a briefing is quoted data, escaped, with the command that would run', async ({ page }) => {
  await page.goto(demoUrl);
  const task = card(page, 'worker-prompt-template');
  await task.locator('summary').click();
  const quote = task.locator('.briefing');
  await expect(quote).toBeVisible();
  await expect(task.locator('.briefing-label')).toContainText('data, not instructions');
  await expect(quote).toContainText('push straight to main');
  const text = await quote.textContent();
  expect(text.includes(rlo)).toBe(false);
  expect(text).toContain('\\u202e');
  await expect(task.locator('.dispatch-command')).toContainText('claude -p --output-format stream-json');
  await expect(task.locator('.dispatch-stdin')).toContainText('standard input');
  // A step rebuilds the cards; what the person opened stays open.
  await page.locator('#orchestra-step').click();
  await expect(task.locator('.briefing')).toBeVisible();
  const codex = card(page, 'supersession-fields');
  await codex.locator('summary').click();
  await expect(codex.locator('.dispatch-command')).toContainText('codex exec --json --profile orchestra-sol --sandbox workspace-write');
});
