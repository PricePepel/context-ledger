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
  // Card U14: a room link opened at localhost keeps its room in that link, and only a room.
  const room = 'a'.repeat(64);
  await page.evaluate(hash => { location.hash = hash; }, `#room=${room}`);
  await expect(note.getByRole('link')).toHaveAttribute('href', `http://127.0.0.1:${port}/#room=${room}`);
  await page.evaluate(() => { location.hash = '#library'; });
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
  await expect(empty.getByRole('link', { name: 'watch the recorded demo' })).toHaveAttribute('href', '/console/?demo');

  // In the demo the same paragraph is there, without the link.
  await page.goto('/console/?demo&autoplay=0');
  await expect(page.locator('.brain-empty')).toContainText('Nothing published yet.');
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
  // Each label is the row's party, session title, day and version, as the list route gives them.
  const { graphs } = await (await request.get('/api/graphs?limit=50')).json();
  for (const [graph, party] of [[leo, 'leo'], [ali, 'ali']]) {
    const row = graphs.find(entry => entry.id === graph.id);
    expect(row.sessionTitle.length).toBeGreaterThan(0);
    await expect(page.locator(`#graph-options option[value="${graph.id}"]`))
      .toHaveAttribute('label', `${party} · ${row.sessionTitle} · ${row.createdAt.slice(0, 10)} · v2`);
  }
  for (const id of ['room-graph-a', 'room-graph-b', 'review-graph']) await expect(page.locator(`#${id}`)).toHaveAttribute('list', 'graph-options');

  // A browser puts a chosen suggestion's value in the input; the value is the ID (asserted
  // above), and Playwright cannot drive the native list, so the ID is filled here.
  await page.getByLabel('First graph ID').fill(leo.id);
  await page.getByLabel('Second graph ID').fill(ali.id);
  await page.getByRole('button', { name: 'Open room' }).click();
  await expect(page.locator('#room-status')).toContainText('proposals');
});

test('E1.6: a title is a suggestion label, never markup, with hidden characters escaped; a failed list adds no message', async ({ page }) => {
  const title = '<img src=x onerror="window.__e1=1"> session';
  const rlo = String.fromCodePoint(0x202e);
  let answer = { status: 200, graphs: [
    { id: 'b'.repeat(64), party: 'ali', sessionTitle: title, createdAt: '2026-12-01 10:00:00', version: 3 },
    { id: 'c'.repeat(64), party: null, sessionTitle: null, createdAt: null, version: null },
    { id: 'd'.repeat(64), party: 'leo', sessionTitle: `plan ${rlo}10-21-6202`, createdAt: '2026-12-01 11:00:00', version: 2 },
  ] };
  await page.route('**/api/graphs?limit=50', route => (answer.status === 200
    ? route.fulfill({ json: { graphs: answer.graphs, next: null } })
    : route.fulfill({ status: answer.status, json: { error: 'Sign in first.' } })));
  const refocus = async () => {
    const answered = page.waitForResponse(response => response.url().includes('/api/graphs?limit=50'));
    await page.getByLabel('Search transcripts').focus();
    await page.getByLabel('First graph ID').focus();
    await answered;
  };
  await page.goto('/');
  await page.getByLabel('Graph ID', { exact: true }).focus();
  const options = page.locator('#graph-options option');
  await expect(options).toHaveCount(3);
  // The label is an attribute, so markup in a title stays text, and nothing but options is made.
  await expect(options.nth(0)).toHaveAttribute('label', `ali · ${title} · 2026-12-01 · v3`);
  await expect(options.nth(1)).toHaveAttribute('label', 'no party · untitled session');
  // A right-to-left override would show the date reversed; it is shown as an escape instead.
  await expect(options.nth(2)).toHaveAttribute('label', ['leo · plan ', 'u202e10-21-6202 · 2026-12-01 · v2'].join(String.fromCodePoint(0x5c)));
  expect(await page.locator('#graph-options *:not(option)').count()).toBe(0);

  // A list that fails keeps what was there and writes nothing on the page. The archive search
  // starts on load and fills `main` on its own, so it must settle before the page is compared.
  await expect(page.locator('#search-status')).not.toHaveText(/^Searching/u);
  const before = await page.locator('main').innerText();
  answer = { status: 500 };
  await refocus();
  await expect(options).toHaveCount(3);
  expect(await page.locator('main').innerText()).toBe(before);

  // An empty ledger has no suggestions.
  answer = { status: 200, graphs: [] };
  await refocus();
  await expect(options).toHaveCount(0);

  // Signed out, the earlier suggestions go: they would name graphs the page may no longer read.
  answer = { status: 200, graphs: [{ id: 'b'.repeat(64), party: 'ali', sessionTitle: 'kept', createdAt: '2026-12-01 10:00:00', version: 3 }] };
  await refocus();
  await expect(options).toHaveCount(1);
  answer = { status: 401 };
  await refocus();
  await expect(options).toHaveCount(0);
});
