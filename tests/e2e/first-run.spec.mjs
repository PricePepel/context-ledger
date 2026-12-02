// Card E1: the first five minutes. Sign-in help, the localhost note, empty states with a
// next step, and graph suggestions in place of typed IDs.
import { expect, test } from './fixtures.mjs';
import { aliPacket, importParty, leoPacket, publish } from './party-fixtures.mjs';

const emptyArchive = 'The archive is empty. Add a transcript above: Claude Code keeps each session as a .jsonl file under .claude/projects in your home folder, and Codex under .codex/sessions.';

test('E1.2: the sign-in page without a code names both login commands', async ({ browser, baseURL }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${baseURL}/login`);
  await expect(page.locator('#sign-in-status')).toHaveText('This sign-in link was already used, has expired or is not valid. Run context-ledger login for a new one (npm run ledger -- login from a checkout).');
  await context.close();
});

test('E1.3: at localhost the library says which address works, and at 127.0.0.1 it says nothing', async ({ page, baseURL }) => {
  const port = new URL(baseURL).port;
  await page.goto('/');
  await expect(page.locator('#address-note')).toBeHidden();

  await page.goto(`http://localhost:${port}/`);
  const note = page.locator('#address-note');
  await expect(note).toHaveText(`This page is open at localhost. Sign-in works only at 127.0.0.1: open http://127.0.0.1:${port}/ instead.`);
  await expect(note.getByRole('link')).toHaveAttribute('href', `http://127.0.0.1:${port}/`);
  // The session of 127.0.0.1 does not reach this origin, so the archive is signed out here.
  await expect(page.locator('#search-status')).toContainText('Sign in first');
});

test('E1.4: an empty archive says where the session files are; a count and a miss read as before', async ({ page }) => {
  let sessions = [];
  await page.route('**/api/sessions?*', route => route.fulfill({ json: { sessions } }));
  await page.goto('/');
  await expect(page.locator('#search-status')).toHaveText(emptyArchive);

  await page.getByLabel('Search transcripts').fill('nothing like this');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('#search-status')).toHaveText('No matching transcripts.');

  sessions = [{ id: 'a'.repeat(64), provider: 'claude', title: 'One synthetic session', messageCount: 2 }];
  await page.getByLabel('Search transcripts').fill('');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('#search-status')).toHaveText('1 transcript');
});

test('E1.5: the empty console graph links the demo live, and not inside the demo', async ({ page }) => {
  await page.route('**/api/graphs?*', route => route.fulfill({ json: { graphs: [], next: null } }));
  await page.goto('/console/');
  const empty = page.locator('.brain-empty');
  await expect(empty).toContainText('Nothing published yet.');
  await expect(empty.getByRole('link', { name: 'watch the 34-second demo' })).toHaveAttribute('href', '/console/?demo');

  await page.goto('/console/?demo&autoplay=0');
  await expect(page.locator('.brain-empty a')).toHaveCount(0);
});

test('E1.6: the graph inputs suggest published graphs, and a chosen one opens the room', async ({ page, request, baseURL }, testInfo) => {
  const label = `E1 GPU time #${testInfo.repeatEachIndex}`;
  const ali = await publish(request, baseURL, aliPacket(await importParty(request, baseURL, 'ali'), label));
  const leo = await publish(request, baseURL, leoPacket(await importParty(request, baseURL, 'leo'), ali.id));

  await page.goto('/');
  // Nothing is asked for until a person goes to an input.
  await expect(page.locator('#graph-options option')).toHaveCount(0);
  const listed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/graphs');
  await page.getByLabel('First graph ID').focus();
  await listed;
  for (const [graph, party] of [[leo, 'leo'], [ali, 'ali']]) {
    const option = page.locator(`#graph-options option[value="${graph.id}"]`);
    await expect(option).toHaveCount(1);
    const parts = (await option.getAttribute('label')).split(' · ');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe(party);
    expect(parts[1].length).toBeGreaterThan(0);
    expect(parts[2]).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  }
  for (const id of ['room-graph-a', 'room-graph-b', 'review-graph']) await expect(page.locator(`#${id}`)).toHaveAttribute('list', 'graph-options');

  // Choosing a suggestion puts its value, the ID, in the input.
  await page.getByLabel('First graph ID').fill(leo.id);
  await page.getByLabel('Second graph ID').fill(ali.id);
  await page.getByRole('button', { name: 'Open room' }).click();
  await expect(page.locator('#room-status')).toContainText('proposals');
});

test('E1.6: a title that holds markup is a suggestion label, never markup; a failed list adds no message', async ({ page }) => {
  const title = '<img src=x onerror="window.__e1=1"> session';
  let status = 200;
  await page.route('**/api/graphs?limit=50', route => (status === 200
    ? route.fulfill({ json: { graphs: [
      { id: 'b'.repeat(64), party: 'ali', sessionTitle: title, createdAt: '2026-12-01 10:00:00' },
      { id: 'c'.repeat(64), party: null, sessionTitle: null, createdAt: null },
    ], next: null } })
    : route.fulfill({ status, json: { error: 'Sign in first.' } })));
  await page.goto('/');
  await page.getByLabel('Graph ID', { exact: true }).focus();
  const options = page.locator('#graph-options option');
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toHaveAttribute('label', `ali · ${title} · 2026-12-01`);
  await expect(options.nth(1)).toHaveAttribute('label', 'no party · untitled session');
  expect(await page.locator('#graph-options *:not(option)').count()).toBe(0);
  expect(await page.evaluate(() => window.__e1)).toBeUndefined();

  // A list that fails keeps what was there and writes nothing on the page.
  status = 500;
  const before = await page.locator('main').innerText();
  const failed = page.waitForResponse(response => response.url().includes('/api/graphs?limit=50'));
  await page.getByLabel('First graph ID').focus();
  await failed;
  await expect(options).toHaveCount(2);
  expect(await page.locator('main').innerText()).toBe(before);
});
