// Card U14: the room marks what its own agent has replaced, and room links are not lost:
// not in a tab that already shows the library, and not by signing in. Synthetic graphs.
import { expect, signIn, test } from './fixtures.mjs';
import { aliPacket, importParty, leoPacket, publish } from './party-fixtures.mjs';

// Tests share one database, so each passes its own label to get its own graphs and room.
async function publishPair(request, baseURL, label) {
  const ali = await publish(request, baseURL, aliPacket(await importParty(request, baseURL, 'ali'), label));
  const leo = await publish(request, baseURL, leoPacket(await importParty(request, baseURL, 'leo'), ali.id));
  return { ali, leo };
}

const roomIdOf = async (request, baseURL, { ali, leo }) => {
  const opened = await request.post('/api/rooms', { headers: { origin: baseURL }, data: { graphIds: [ali.id, leo.id] } });
  expect(opened.ok(), await opened.text()).toBe(true);
  return (await opened.json()).room.id;
};

test('U14: a decision its own graph supersedes is marked in the room, and nothing else is', async ({ page, request, baseURL }, testInfo) => {
  const ali = await publish(request, baseURL, aliPacket(await importParty(request, baseURL, 'ali'), 'GPU time, replaced decision #' + testInfo.repeatEachIndex));
  const packet = leoPacket(await importParty(request, baseURL, 'leo'), ali.id);
  packet.nodes.push({ id: 'port-4400', kind: 'decision', label: 'The ledger stays on port 4400', evidenceLines: [2] });
  packet.edges.push({ from: 'port-4317', to: 'port-4400', type: 'supersedes' });
  const leo = await publish(request, baseURL, packet);
  const id = await roomIdOf(request, baseURL, { ali, leo });
  await page.goto('/#room=' + id);

  const nodes = page.getByRole('region', { name: 'Party leo' }).locator('.party-nodes > li');
  const replaced = nodes.filter({ hasText: 'The ledger stays on port 4400' });
  const current = nodes.filter({ hasText: 'The ledger stays on port 4317' });
  await expect(replaced.locator('.node-kind')).toHaveText(/^decision · (quoted|inferred) · superseded$/u);
  await expect(replaced.locator('.node-label')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(current.locator('.node-kind')).toHaveText('decision · quoted');
  await expect(current.locator('.node-label')).toHaveCSS('text-decoration-line', 'none');
  await expect(page.locator('.party-nodes > li[data-superseded]')).toHaveCount(1);

  // A ledger that names no current decisions: nothing is marked, and nothing breaks.
  await page.route('**/api/rooms/*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    for (const party of body.room.parties) delete party.currentDecisionIds;
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await expect(nodes.filter({ hasText: 'The ledger stays on port 4400' })).toBeVisible();
  await expect(page.locator('.party-nodes > li[data-superseded]')).toHaveCount(0);
});

test('U14: a room link opened in a tab that already shows the library opens that room', async ({ page, request, baseURL }, testInfo) => {
  const first = await roomIdOf(request, baseURL, await publishPair(request, baseURL, 'link first #' + testInfo.repeatEachIndex));
  const second = await roomIdOf(request, baseURL, await publishPair(request, baseURL, 'link second #' + testInfo.repeatEachIndex));
  await page.goto('/');
  await expect(page.locator('#room-view')).toBeHidden();
  let loads = 0;
  page.on('request', sent => { if (sent.isNavigationRequest()) loads += 1; });
  const follow = hash => page.evaluate(value => { location.hash = value; }, hash);
  const status = page.locator('#room-status');

  await follow('#room=' + first);
  await expect(status).toContainText(`Room ${first.slice(0, 12)}`);
  await expect(page.getByRole('region', { name: 'Party ali' })).toContainText('link first');
  // The room is far down the page, so the person is taken to it.
  await expect(page.locator('#room-heading')).toBeInViewport();
  await expect(page.locator('#room-heading')).toBeFocused();

  await follow('#room=' + second);
  await expect(status).toContainText(`Room ${second.slice(0, 12)}`);
  await expect(page.getByRole('region', { name: 'Party ali' })).toContainText('link second');
  await page.goBack();
  await expect(status).toContainText(`Room ${first.slice(0, 12)}`);
  await page.goBack();
  await expect(page.locator('#room-view')).toBeHidden();
  await expect(status).toHaveText('');
  expect(loads, 'no reload').toBe(0);

  // The answer for an earlier link arrives after the later one: the later room stays.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let asked;
  const firstAsked = new Promise(resolve => { asked = resolve; });
  await page.route('**/api/rooms/' + first, async route => { asked(); await held; await route.continue(); });
  await follow('#room=' + first);
  await firstAsked;
  // While a followed room loads, the one before it is off the screen and takes no choices.
  await expect(page.locator('#room-view')).toBeHidden();
  await follow('#room=' + second);
  await expect(status).toContainText(`Room ${second.slice(0, 12)}`);
  const late = page.waitForResponse('**/api/rooms/' + first);
  release();
  await (await late).finished();
  await expect(status).toContainText(`Room ${second.slice(0, 12)}`);
  await expect(page.getByRole('region', { name: 'Party ali' })).toContainText('link second');

  // A jump within the page, such as the skip link, names no room; Back shows it again.
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(baseURL + '/#library');
  await expect(page.locator('#room-view')).toBeHidden();
  await expect(status).toHaveText('');
  await page.goBack();
  await expect(status).toContainText(`Room ${second.slice(0, 12)}`);

  // A cut-off link: no room stays on screen under an address that names none.
  await follow('#room=' + first.slice(0, 40));
  await expect(status).toHaveText('This room link is incomplete. Copy the whole link and open it again.');
  await expect(page.locator('#room-view')).toBeHidden();
  expect(page.url()).not.toContain('#room=');
});

test('U14: a room link shows the room below a long archive, whichever loads last, and does not pull a person back', async ({ page, request, baseURL }, testInfo) => {
  const id = await roomIdOf(request, baseURL, await publishPair(request, baseURL, 'long archive #' + testInfo.repeatEachIndex));
  let hold = {};
  const gate = async name => { if (hold[name]) await hold[name].promise; };
  const holding = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };
  await page.route('**/api/sessions?*', async route => {
    const response = await route.fetch();
    const { sessions } = await response.json();
    await gate('list');
    await route.fulfill({ response, json: { sessions: Array.from({ length: 60 }, (_, index) => ({ ...sessions[0], id: String(index).padStart(64, '0') })) } });
  });
  await page.route('**/api/rooms/' + id, async route => { await gate('room'); await route.continue(); });
  const items = page.locator('#search-results > li');
  const heading = page.locator('#room-heading');

  for (const last of ['list', 'room']) {
    hold = { [last]: holding() };
    await page.goto('about:blank');
    await page.goto('/#room=' + id);
    if (last === 'list') await expect(page.locator('#room-view')).toBeVisible();
    else await expect(items).toHaveCount(60);
    hold[last].open();
    await expect(items).toHaveCount(60);
    await expect(page.locator('#room-view')).toBeVisible();
    await expect(heading).toBeInViewport();
  }

  // A person who has gone to the search field by then stays there.
  hold = { list: holding() };
  await page.goto('about:blank');
  await page.goto('/#room=' + id);
  await expect(page.locator('#room-view')).toBeVisible();
  await page.getByLabel('Search transcripts').click();
  hold.list.open();
  await expect(items).toHaveCount(60);
  await expect(page.getByLabel('Search transcripts')).toBeInViewport();
  await expect(heading).not.toBeInViewport();

  // So does a person who only scrolls, which leaves the focus on the room.
  hold = { list: holding() };
  await page.goto('about:blank');
  await page.goto('/#room=' + id);
  await expect(page.locator('#room-view')).toBeVisible();
  await page.mouse.move(400, 300);
  await page.mouse.wheel(0, -20_000);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect(heading).toBeFocused();
  hold.list.open();
  await expect(items).toHaveCount(60);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(heading).not.toBeInViewport();
});

test('U14: opening a room from the form takes the one on screen away, so a late choice cannot replace the new one', async ({ page, request, baseURL }, testInfo) => {
  const pairs = [];
  for (const label of ['form first', 'form second']) pairs.push(await publishPair(request, baseURL, `${label} #${testInfo.repeatEachIndex}`));
  const [first, second] = [await roomIdOf(request, baseURL, pairs[0]), await roomIdOf(request, baseURL, pairs[1])];
  const holding = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };
  const choice = holding();
  const opening = holding();
  await page.route(`**/api/rooms/${first}/decisions`, async route => { await choice.promise; await route.continue(); });
  await page.route('**/api/rooms', async route => { await opening.promise; await route.continue(); });
  await page.goto('/#room=' + first);
  const buttons = page.locator('#room-proposals .choice-button');
  const ali = page.getByRole('region', { name: 'Party ali' });
  await expect(ali).toContainText('form first');
  // A choice made in the first room is still on its way when the second one is asked for.
  await buttons.first().click();
  await page.locator('#room-graph-a').fill(pairs[1].ali.id);
  await page.locator('#room-graph-b').fill(pairs[1].leo.id);
  await page.getByRole('button', { name: 'Open room' }).click();
  await expect(page.locator('#room-status')).toHaveText('Opening room…');
  await expect(page.locator('#room-view')).toBeHidden();
  await expect(buttons.first()).toBeHidden();
  expect(page.url()).toBe(baseURL + '/');
  opening.open();
  await expect(ali).toContainText('form second');
  const late = page.waitForResponse(`**/api/rooms/${first}/decisions`);
  choice.open();
  await (await late).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(ali).toContainText('form second');
  await expect(page.locator('#room-status')).toContainText(`Room ${second.slice(0, 12)}`);
  expect(page.url()).toBe(`${baseURL}/#room=${second}`);
  // The new room takes choices as usual.
  await expect(buttons.first()).toBeEnabled();
});

test('U14: a room link opened while signed out opens after signing in, once', async ({ browser, page: signedIn, request, baseURL }, testInfo) => {
  const id = await roomIdOf(request, baseURL, await publishPair(request, baseURL, 'signed out #' + testInfo.repeatEachIndex));
  const mint = async () => (await (await request.post('/api/login')).json()).path;
  const visitor = await browser.newContext({ baseURL });
  const page = await visitor.newPage();
  await page.goto('/#room=' + id);
  await expect(page.locator('#room-status')).toHaveText('Unable to open room. Sign in first: run npm run ledger -- login and open the link it prints.');
  await expect(page.locator('#room-status')).toBeInViewport();
  // The address keeps the link, so a reload after signing in elsewhere works too.
  expect(page.url()).toBe(`${baseURL}/#room=${id}`);

  // The sign-in link usually opens in a new tab. A bad one does not use the kept room up.
  const tab = await visitor.newPage();
  await tab.goto('/login?code=' + 'x'.repeat(43));
  await expect(tab.locator('#sign-in-status')).toContainText('already used, has expired or is not valid');
  await tab.goto(await mint());
  await expect(tab).toHaveURL(`${baseURL}/#room=${id}`);
  await expect(tab.locator('#room-status')).toContainText(`Room ${id.slice(0, 12)}`);
  await page.reload();
  await expect(page.locator('#room-status')).toContainText(`Room ${id.slice(0, 12)}`);

  // Once: the next sign-in goes to the library.
  await tab.goto(await mint());
  await expect(tab).toHaveURL(baseURL + '/');

  // Only a room ID is followed, whatever the storage holds.
  for (const planted of ['//evil.test', `${id}&x=1`, id.toUpperCase(), 'javascript:alert(1)']) {
    await tab.evaluate(value => localStorage.setItem('context-ledger-room', value), planted);
    await tab.goto(await mint());
    await expect(tab).toHaveURL(baseURL + '/');
  }

  // A refusal that arrives after a sign-in in another tab keeps nothing: that sign-in is over.
  await page.goto('about:blank');
  await page.evaluate(() => {}); // The old page is gone before the storage is cleared.
  await tab.evaluate(() => localStorage.clear());
  let refuse;
  const refused = new Promise(resolve => { refuse = resolve; });
  await page.route('**/api/sessions?*', async route => { const response = await route.fetch(); await refused; await route.fulfill({ response }); });
  await page.goto('/#room=' + id);
  await expect(page.locator('#room-status')).toContainText('Sign in first');
  await tab.goto(await mint());
  await expect(tab).toHaveURL(`${baseURL}/#room=${id}`);
  const late = page.waitForResponse('**/api/sessions?*');
  refuse();
  expect((await late).status()).toBe(401);
  await expect(page.locator('#search-status')).toContainText('Sign in first');
  expect(await tab.evaluate(() => localStorage.getItem('context-ledger-room'))).toBeNull();
  await tab.goto(await mint());
  await expect(tab).toHaveURL(baseURL + '/');
  await visitor.close();
  // A browser that opened no room link signs in to the library, as before.
  await signIn(signedIn, request);
});
