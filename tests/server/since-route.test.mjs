import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bearer, ledgerToken } from '../helpers/ledger-auth.mjs';
import { startMcp } from '../helpers/mcp-client.mjs';
import { linesWith, nodeIds, publishSnapshots, say } from '../helpers/since-fixture.mjs';

// Card A4: since on GET /api/graphs/:id/context and on the MCP tool context_for
// (docs/evals.md, "A4"). Synthetic data only.
async function startServer(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-a4-'));
  const database = join(dir, 'ledger.sqlite');
  const child = spawn(process.execPath, ['src/server.mjs'], {
    env: { ...process.env, PORT: '0', CONTEXT_LEDGER_DB: database }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(async () => {
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  });
  let output = '';
  for await (const chunk of child.stdout) {
    output += chunk;
    const match = output.match(/listening at http:\/\/127\.0\.0\.1:(\d+)/u);
    if (match) return { origin: `http://127.0.0.1:${match[1]}`, database, auth: bearer(await ledgerToken(database, Number(match[1]))) };
  }
  throw new Error('server did not start');
}

function mcp(t, port, env = {}) {
  const client = startMcp(port, env);
  t.after(async () => {
    if (client.child.exitCode === null) await client.close();
  });
  return client;
}

/** Reads every page of a context_for result and returns the pages and their notes. */
async function readPages(client, args) {
  const pages = [];
  const notes = [];
  for (let id = 1, fromLine; ; id += 1) {
    const result = await client.call(id, 'context_for', { ...args, ...(fromLine ? { fromLine } : {}) });
    assert.equal(result.isError, undefined, result.content[0].text);
    const body = result.content[0].text;
    const next = body.match(/\n\n\[([^\n]*fromLine (\d+)\.)\]$/u);
    pages.push(next ? body.replace(/^\[Partial result:[^\n]*\]\n\n/u, '').replace(/\n\n\[[^\n]*\]$/u, '') : body);
    if (!next) return { pages, notes, meter: JSON.parse(result.content[1].text) };
    notes.push(next[1]);
    fromLine = Number(next[2]);
    assert.ok(id < 12);
  }
}

test('A4: the context route takes since, checks it with fixed messages, and pages through the adapter', async t => {
  const { origin, database, auth } = await startServer(t);
  const post = (path, body) => fetch(origin + path, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) })
    .then(response => response.json());
  const { ali, session, older, newer } = await publishSnapshots({
    importTranscript: async input => (await post('/api/import', input)).session,
    publish: async packet => (await post('/api/graphs', packet)).graph,
  });
  const get = (id, query) => fetch(`${origin}/api/graphs/${id}/context${query}`, { headers: auth })
    .then(async response => ({ status: response.status, body: await response.json() }));

  const plain = await get(newer.id, '');
  assert.ok(!plain.body.context.text.includes('since:') && !Object.hasOwn(plain.body.context.meter, 'since'));
  const since = await get(newer.id, `?since=${older.id}`);
  assert.equal(since.status, 200);
  assert.deepEqual(nodeIds(since.body.context.text).sort(), ['budget', 'budget-q', 'demo', 'old-port', 'pairing', 'port', 'record']);
  assert.deepEqual(linesWith(since.body.context.text, 'unchanged:'), ['unchanged: constraint length, no-cloud', 'unchanged: decision stack']);
  assert.equal(since.body.context.meter.since.graphId, older.id);
  const asked = await get(newer.id, `?since=${older.id}&question=port&budget=5000`);
  assert.match(asked.body.context.text, /^scope: the question matched 2 of 7 changed nodes; /mu);
  const same = await get(newer.id, `?since=${newer.id}`);
  assert.equal(same.body.context.text.trimEnd().split('\n').at(-1), `since: nothing changed since graph ${newer.id.slice(0, 12)}`);

  const v1 = (await post('/api/graphs', { version: 1, sessionId: session.id, edges: [], nodes: [{ id: 'port', kind: 'decision', label: 'Use port 4317', evidenceLines: [3] }] })).graph;
  const bad = [
    [newer.id, '?since=abc', 'since must be a graph ID.'],
    [newer.id, '?since=', 'since must be a graph ID.'],
    [newer.id, `?since=${older.id.toUpperCase()}`, 'since must be a graph ID.'],
    [newer.id, `?since=${older.id}&since=${older.id}`, 'Each context parameter may appear once.'],
    [newer.id, `?since=${'f'.repeat(64)}`, 'since names no graph on this ledger.'],
    [newer.id, `?since=${ali.id}`, 'since and the graph must be version 2 or 3 graphs of the same party.'],
    [newer.id, `?since=${v1.id}`, 'since and the graph must be version 2 or 3 graphs of the same party.'],
    [older.id, `?since=${newer.id}`, 'since was published after the graph; give the older graph as since.'],
    [newer.id, `?since=${older.id}&budget=500`, 'budget needs a question.'],
  ];
  for (const [id, query, error] of bad) {
    const response = await get(id, query);
    assert.equal(response.status, 400, query.slice(0, 40));
    assert.deepEqual(response.body, { error }, query.slice(0, 40));
  }
  assert.equal((await get('f'.repeat(64), `?since=${older.id}`)).status, 404, 'an unknown graph is not found');

  // A since briefing too long for one MCP page: 90 changed nodes with long labels, and 10
  // unchanged constraints that are named by ID only.
  const big = (await post('/api/import', { provider: 'claude', source: 'big.jsonl', transcript: say('Port '.repeat(20) + 'notes.') })).session;
  const words = 'with many words '.repeat(28);
  const constraints = Array.from({ length: 10 }, (_, index) => ({ id: `rule-${index}`, kind: 'constraint', label: `Rule ${index} ${words}`, evidenceLines: [1] }));
  const notes = label => Array.from({ length: 90 }, (_, index) => ({ id: `port-${index}`, kind: 'decision', label: `${label} ${index} ${words}`, evidenceLines: [1] }));
  const first = (await post('/api/graphs', { version: 2, sessionId: big.id, party: 'leo', nodes: [...notes('Port note'), ...constraints], edges: [] })).graph;
  const second = (await post('/api/graphs', { version: 2, sessionId: big.id, party: 'leo', nodes: [...notes('Port rule'), ...constraints], edges: [] })).graph;
  const client = mcp(t, Number(new URL(origin).port), { CONTEXT_LEDGER_DB: database });

  const read = await readPages(client, { graphId: second.id, since: first.id });
  assert.ok(read.pages.length > 1, 'the since briefing needed more than one page');
  for (const note of read.notes) assert.match(note, new RegExp(`Call context_for again with since ${first.id} and fromLine \\d+\\.$`, 'u'));
  const http = await get(second.id, `?since=${first.id}`);
  assert.equal(read.pages.join('\n'), http.body.context.text, 'the pages equal the HTTP briefing byte for byte');
  assert.deepEqual(read.meter, http.body.context.meter);
  const joined = read.pages.join('\n');
  assert.equal(nodeIds(joined).length, 90);
  assert.deepEqual(linesWith(joined, 'unchanged:'), [`unchanged: constraint ${constraints.map(node => node.id).sort().join(', ')}`]);
  assert.ok(!joined.includes('Rule 0 '), 'an unchanged label is not repeated');
  assert.equal(linesWith(joined, 'since:').length, 1);
  assert.equal(read.meter.since.graphId, first.id);

  // With a question too, the note repeats both, and the pages still equal the route's text.
  const scoped = await readPages(client, { graphId: second.id, since: first.id, question: 'port rule', budget: 100000 });
  assert.ok(scoped.pages.length > 1);
  for (const note of scoped.notes) assert.match(note, new RegExp(`Call context_for again with since ${first.id}, the same question and budget and fromLine \\d+\\.$`, 'u'));
  const scopedHttp = await get(second.id, `?since=${first.id}&question=port+rule&budget=100000`);
  assert.equal(scoped.pages.join('\n'), scopedHttp.body.context.text);
});

test('A4: context_for sends since, refuses a malformed one before the ledger, and caches a since briefing apart', async t => {
  const graphId = 'a'.repeat(64);
  const since = 'b'.repeat(64);
  const other = 'c'.repeat(64);
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const tag = request.url.split('?')[1] ?? 'whole';
    const text = Array.from({ length: 900 }, (_, index) => `- node-${index}: a label for ${tag} node number ${index} with some words`).join('\n');
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ context: { graphId, meter: {}, text } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = mcp(t, server.address().port);

  const first = await client.call(1, 'context_for', { graphId, since });
  assert.equal(requests.at(-1), `/api/graphs/${graphId}/context?since=${since}`);
  const note = first.content[0].text.match(/Call context_for again with since b{64} and fromLine (\d+)\.\]$/u);
  assert.ok(note, 'the note names since');
  assert.ok(first.content[0].text.startsWith('[Partial result: '));
  const before = requests.length;
  const second = await client.call(2, 'context_for', { graphId, since, fromLine: Number(note[1]) });
  assert.equal(requests.length, before, 'later pages come from the cached since briefing');
  assert.ok(second.content[0].text.includes(`a label for since=${since} node`));
  // The full briefing, another since and a since with a question are other briefings.
  const full = await client.call(3, 'context_for', { graphId, fromLine: 2 });
  assert.equal(requests.at(-1), `/api/graphs/${graphId}/context`);
  assert.ok(full.content[0].text.includes('a label for whole node'));
  assert.match(full.content[0].text, /Call context_for again with fromLine \d+\.\]$/u);
  const another = await client.call(4, 'context_for', { graphId, since: other, fromLine: 2 });
  assert.equal(requests.at(-1), `/api/graphs/${graphId}/context?since=${other}`);
  assert.ok(another.content[0].text.includes(`since=${other} node`));
  const asked = await client.call(5, 'context_for', { graphId, since, question: 'port', budget: 400, fromLine: 2 });
  assert.equal(requests.at(-1), `/api/graphs/${graphId}/context?question=port&budget=400&since=${since}`);
  assert.match(asked.content[0].text, /Call context_for again with since b{64}, the same question and budget and fromLine \d+\.\]$/u);
  // A question that spells "since" cannot collide with a since briefing.
  const spelled = await client.call(6, 'context_for', { graphId, question: 'since', fromLine: 2 });
  assert.ok(spelled.content[0].text.includes('a label for question=since node'));
  assert.equal(requests.at(-1), `/api/graphs/${graphId}/context?question=since`);

  const count = requests.length;
  for (const value of ['abc', '', since.toUpperCase(), 5, null, [since], `${since} `]) {
    const result = await client.call(10, 'context_for', { graphId, since: value });
    assert.equal(result.isError, true, JSON.stringify(value));
    assert.equal(result.content[0].text, 'since must be a 64-character lowercase hex graph ID.');
  }
  assert.equal((await client.call(11, 'context_for', { graphId, since, budget: 400 })).content[0].text, 'budget needs a question.');
  assert.equal(requests.length, count, 'refused arguments reach no ledger');
  const listed = (await client.request(12, 'tools/list')).result.tools.find(tool => tool.name === 'context_for');
  assert.deepEqual(listed.inputSchema.properties.since.pattern, '^[a-f0-9]{64}$');
  assert.deepEqual(listed.inputSchema.required, ['graphId']);
});
