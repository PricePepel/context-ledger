// Card A6: after a republish, the room for the newer snapshots shows which choices were
// carried over and which start again. Synthetic transcripts and parties only.
import { expect, test } from './fixtures.mjs';

const hostile = '<img src=x onerror="window.__pwned=1">';

async function parties(request, baseURL) {
  // Record UUIDs are hex: each test run gets its own from the clock.
  const tail = (Date.now() + Math.floor(Math.random() * 1e6)).toString(16).slice(-12).padStart(12, '0');
  const uuid = (n, s) => `0000000${n}-${s.repeat(4)}-4bbb-8ccc-${tail}`;
  const post = async (path, data) => {
    const response = await request.post(path, { headers: { origin: baseURL }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const session = async (name, s, lines) => (await post('/api/import', { provider: 'claude', source: `${name}-${tail}.jsonl`,
    transcript: lines.map((content, index) => JSON.stringify({ type: 'user', uuid: uuid(index + 1, s), message: { role: 'user', content } })).join('\n') })).session.id;
  const ana = await session('carry-ana', 'a', ['Ana: the adapter ships on port 4317.', 'Ana: ship on Friday.']);
  const ben = await session('carry-ben', 'b', ['Ben: the client calls port 4317.', 'Ben: the client uses 4317.']);
  const publishAna = async port => (await post('/api/graphs', { version: 3, sessionId: ana, party: 'carry-ana', edges: [], nodes: [
    { id: 'port', kind: 'decision', label: port, evidence: [{ message: `u:${uuid(1, 'a')}` }] },
    { id: 'ship', kind: 'action', status: 'pending', label: `Ship ${hostile} Friday`, evidence: [{ message: `u:${uuid(2, 'a')}` }] },
  ] })).graph;
  const publishBen = async graphId => (await post('/api/graphs', { version: 3, sessionId: ben, party: 'carry-ben', edges: [], nodes: [
    { id: 'client', kind: 'action', status: 'pending', label: 'Client calls 4317', evidence: [{ message: `u:${uuid(1, 'b')}` }] },
    { id: 'uses', kind: 'decision', label: 'Client uses 4317', evidence: [{ message: `u:${uuid(2, 'b')}` }] },
  ], links: [{ from: 'client', graph: graphId, to: 'ship', type: 'matches' }, { from: 'uses', graph: graphId, to: 'port', type: 'conflicts' }] })).graph;
  return { publishAna, publishBen };
}

async function openRoom(page, first, second) {
  await page.getByLabel('First graph ID').fill(first);
  await page.getByLabel('Second graph ID').fill(second);
  await page.getByRole('button', { name: 'Open room' }).click();
}

test('a republished graph opens a room that keeps choices on unchanged nodes and says which start again', async ({ page, request, baseURL }) => {
  const { publishAna, publishBen } = await parties(request, baseURL);
  const ga = await publishAna('Port 4317');
  const gb = await publishBen(ga.id);

  await page.goto('/');
  await openRoom(page, ga.id, gb.id);
  await expect(page.locator('#room-status')).toContainText('2 proposals');
  await expect(page.locator('#room-status')).not.toContainText('carried over');
  const match = page.locator('#room-proposals > li', { hasText: 'matches' });
  const conflict = page.locator('#room-proposals > li', { hasText: 'conflicts with' });
  for (const row of [match, conflict]) {
    await row.getByRole('button', { name: 'Confirm as carry-ana' }).click();
    await expect(row).toContainText('carry-ana: confirm');
    await row.getByRole('button', { name: 'Confirm as carry-ben' }).click();
    await expect(row).toContainText('State: agreed');
  }
  const firstRoom = page.url();

  // Ana's agent publishes again with one node changed; Ben's links follow the new snapshot.
  const ga2 = await publishAna('Port 4318');
  const gb2 = await publishBen(ga2.id);
  await openRoom(page, ga2.id, gb2.id);
  await expect(page.locator('#room-status')).toContainText('2 proposals · 2 carried over, 2 undecided again');
  expect(page.url()).not.toBe(firstRoom);

  await expect(match).toContainText('State: agreed');
  await expect(match).toContainText('carry-ana: confirm (carried over from the earlier room)');
  await expect(match).toContainText('carry-ben: confirm (carried over from the earlier room)');
  await expect(match.getByRole('button', { name: 'Confirm as carry-ana' })).toHaveAttribute('aria-pressed', 'true');
  await expect(conflict).toContainText('State: proposed');
  await expect(conflict).toContainText('carry-ana: undecided (undecided again: a linked node changed since the earlier confirm)');
  await expect(conflict).toContainText('Port 4318');
  await expect(conflict.getByRole('button', { name: 'Confirm as carry-ana' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#room-agreed > li')).toHaveCount(1);
  // The label with markup is text: no element is made and no script runs.
  await expect(match.locator('bdi').nth(1)).toHaveText(`Ship ${hostile} Friday`);
  expect(await match.locator('img').count()).toBe(0);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();

  // Deciding again in the new room removes that party's mark, and a reload keeps the rest.
  await conflict.getByRole('button', { name: 'Confirm as carry-ana' }).click();
  await expect(conflict.locator('.choice-made').first()).toHaveText('carry-ana: confirm');
  await page.reload();
  await expect(page.locator('#room-status')).toContainText('2 carried over, 1 undecided again');
  await expect(match).toContainText('carry-ben: confirm (carried over from the earlier room)');
  await expect(conflict).toContainText('carry-ben: undecided (undecided again: a linked node changed since the earlier confirm)');
  await expect(conflict).toContainText('State: proposed');

  // Codex round 6: once every mark is cleared by a choice made here, the counts are gone too.
  await match.getByRole('button', { name: 'Confirm as carry-ana' }).click();
  await match.getByRole('button', { name: 'Confirm as carry-ben' }).click();
  await conflict.getByRole('button', { name: 'Reject as carry-ben' }).click();
  await expect(conflict.locator('.choice-made').nth(1)).toHaveText('carry-ben: reject');
  await page.reload();
  await expect(page.locator('#room-status')).toContainText('2 proposals');
  await expect(page.locator('#room-status')).not.toContainText('carried over');
  await expect(page.locator('#room-status')).not.toContainText('undecided again');
  await expect(match).not.toContainText('carried over');

  // The old room still holds what was agreed on the older snapshots.
  await page.goto(firstRoom);
  await page.reload();
  await expect(conflict).toContainText('State: agreed');
  await expect(page.locator('#room-status')).not.toContainText('carried over');
});
