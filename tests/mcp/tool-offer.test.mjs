// Card A5: tools/list shows latent_read and latent_transfer only while the ledger says its
// latent runtime answers, and latent_team only when CONTEXT_LEDGER_LATENT_TEAM=1 is also
// set. The cases are those of docs/evals/A5.md. The ledger is a stub on loopback that
// answers GET /api/latent/status; no runtime and no model are started.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { toolList } from '../../src/mcp/tools.mjs';
import { createOffer, pollInterval, teamFlag } from '../../src/mcp/offer.mjs';
import { startMcp } from '../helpers/mcp-client.mjs';

const modern = (params = {}) => ({ ...params, _meta: {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
} });
const latent = ['latent_read', 'latent_transfer', 'latent_team'];
const names = result => result.tools.map(tool => tool.name);
const allNames = toolList.map(tool => tool.name);
const all = allNames.length; // 17 since CR1: the 14 of A5's card and three review tools
const withoutNames = (...left) => allNames.filter(name => !left.includes(name));

// A stub ledger whose runtime status the test sets; it records every request path.
async function stubLedger(t, initial = 'stopped') {
  const state = { runtime: initial, paths: [] };
  const server = createServer((request, response) => {
    request.resume();
    state.paths.push(request.url);
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/latent/status') return response.end(JSON.stringify({ runtime: state.runtime }));
    if (request.url === '/api/latent/team') return response.end(JSON.stringify({ mode: 'unavailable', reason: 'The latent runtime is not running.' }));
    response.statusCode = 404;
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, state };
}

function mcp(t, port, env = {}) {
  const client = startMcp(port, env);
  t.after(async () => {
    if (client.child.exitCode === null) await client.close();
    assert.deepEqual(client.nonProtocol(), [], 'stdout must carry only JSON-RPC messages');
    assert.equal(client.stderr(), '', 'stderr stays empty');
  });
  return client;
}

const listChanged = message => message.method === 'notifications/tools/list_changed';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('no runtime: eleven tools of about 7,600 characters, in both eras and with no ledger at all', async t => {
  const ledger = await stubLedger(t, 'stopped');
  for (const port of [ledger.port, 1]) {
    const client = mcp(t, port, { CONTEXT_LEDGER_LATENT_TEAM: '1' });
    const handshake = (await client.request(1, 'tools/list')).result;
    assert.deepEqual(names(handshake), withoutNames(...latent));
    // The A5 card's figure, about 7,600 of the 14 tools it measured, holds for those 14;
    // CR1's three review tools came after and are always listed.
    const size = JSON.stringify(handshake.tools.filter(tool => !tool.name.startsWith('code_review_'))).length;
    assert.ok(size > 7600 * 0.95 && size < 7600 * 1.05, `${size} characters`);
    assert.ok(JSON.stringify(toolList).length - JSON.stringify(handshake.tools).length > 4000, 'the latent tools cost over 4,000 characters');
    const current = (await client.request(2, 'tools/list', modern())).result;
    assert.deepEqual(current.tools, handshake.tools);
    assert.equal(current.ttlMs, 30_000);
  }
});

test('a runtime with the flag off lists thirteen tools; with the flag, the fourteen of today', async t => {
  const ledger = await stubLedger(t, 'running');
  for (const flag of [undefined, '0', 'true', '', ' 1']) {
    const client = mcp(t, ledger.port, flag === undefined ? {} : { CONTEXT_LEDGER_LATENT_TEAM: flag });
    assert.deepEqual(names((await client.request(1, 'tools/list')).result), withoutNames('latent_team'), `flag ${JSON.stringify(flag)}`);
  }
  const client = mcp(t, ledger.port, { CONTEXT_LEDGER_LATENT_TEAM: '1' });
  const full = (await client.request(1, 'tools/list')).result.tools;
  // Pinned to main's list (review round 1): the names in order and the measured size.
  assert.deepEqual(names({ tools: full }), ['session_search', 'session_read', 'graph_schema', 'graph_publish', 'graph_read',
    'context_for', 'room_open', 'room_read', 'latent_read', 'latent_transfer', 'latent_team', 'graph_list', 'room_list', 'graph_diff',
    'code_review_brief', 'code_review_record', 'code_review_resolve']);
  assert.equal(JSON.stringify(full).length, 15_950);
  assert.deepEqual(full, toolList);
  for (const tool of full) {
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
  }
  assert.equal(names((await client.request(2, 'tools/list', modern())).result).length, all);
});

test('the shell\'s own latent variables never reach a test MCP server (review rounds 1 and 2)', async t => {
  const saved = { team: process.env.CONTEXT_LEDGER_LATENT_TEAM, poll: process.env.CONTEXT_LEDGER_LATENT_POLL_MS };
  t.after(() => {
    for (const [key, value] of [['CONTEXT_LEDGER_LATENT_TEAM', saved.team], ['CONTEXT_LEDGER_LATENT_POLL_MS', saved.poll]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.CONTEXT_LEDGER_LATENT_TEAM = '1';
  process.env.CONTEXT_LEDGER_LATENT_POLL_MS = '100';
  const ledger = await stubLedger(t, 'running');
  const client = mcp(t, ledger.port);
  assert.deepEqual(names((await client.request(1, 'tools/list')).result), withoutNames('latent_team'));
});

test('a ledger that is older, refuses the token or answers late counts as no runtime (review round 1)', async t => {
  for (const [label, reply] of [
    ['404', (response) => { response.statusCode = 404; response.end('{}'); }],
    ['401', (response) => { response.statusCode = 401; response.end('{}'); }],
    ['late', (response) => setTimeout(() => response.end('{"runtime":"running"}'), 2500)],
    ['odd body', (response) => response.end('{"runtime":"yes"}')],
  ]) {
    const server = createServer((request, response) => { request.resume(); reply(response); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const client = mcp(t, server.address().port, { CONTEXT_LEDGER_LATENT_TEAM: '1' });
    assert.deepEqual(names((await client.request(1, 'tools/list')).result), withoutNames(...latent), label);
  }
});

test('a runtime that starts after the MCP server is announced once, and its stop once more', async t => {
  const ledger = await stubLedger(t, 'stopped');
  const client = mcp(t, ledger.port, { CONTEXT_LEDGER_LATENT_TEAM: '1', CONTEXT_LEDGER_LATENT_POLL_MS: '100' });
  const init = await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: true } });
  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(names((await client.request(2, 'tools/list')).result).length, all - 3);
  await wait(600);
  assert.equal(client.messages().filter(listChanged).length, 0, 'no change, no notification');

  ledger.state.runtime = 'running';
  const notice = await client.waitFor(listChanged, 15_000);
  assert.deepEqual(notice, { jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  assert.equal(names((await client.request(3, 'tools/list')).result).length, all);
  await wait(600);
  assert.equal(client.messages().filter(listChanged).length, 1, 'one change, one notification');

  ledger.state.runtime = 'stopped';
  await client.waitFor(listChanged, 15_000);
  assert.equal(names((await client.request(4, 'tools/list')).result).length, all - 3);
  await wait(600);
  assert.equal(client.messages().filter(listChanged).length, 2);
});

test('a current-revision client is sent no notification, and its next list shows the runtime', async t => {
  const ledger = await stubLedger(t, 'stopped');
  const client = mcp(t, ledger.port, { CONTEXT_LEDGER_LATENT_POLL_MS: '100' });
  const discover = (await client.request(1, 'server/discover', modern())).result;
  assert.deepEqual(discover.capabilities, { tools: {} });
  assert.equal(discover.ttlMs, 300_000);
  assert.equal(names((await client.request(2, 'tools/list', modern())).result).length, all - 3);
  ledger.state.runtime = 'running';
  await wait(600);
  assert.equal(names((await client.request(3, 'tools/list', modern())).result).length, all - 1);
  assert.equal(client.messages().filter(listChanged).length, 0);
});

test('hidden tools called by name: latent_team without its flag is refused, the others answer as before', async t => {
  const ledger = await stubLedger(t, 'running');
  const client = mcp(t, ledger.port);
  const refused = await client.call(1, 'latent_team', { question: 'q' });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /^latent_team is off\. Set CONTEXT_LEDGER_LATENT_TEAM=1 /u);
  assert.equal(ledger.state.paths.includes('/api/latent/team'), false, 'nothing is sent to the team');
  // Also in the current revision, and the process keeps answering.
  const modernRefused = (await client.request(2, 'tools/call', modern({ name: 'latent_team', arguments: { question: 'q' } }))).result;
  assert.equal(modernRefused.isError, true);
  assert.deepEqual(await client.request(3, 'ping'), { jsonrpc: '2.0', id: 3, result: {} });

  // With the flag but no runtime the call goes through, and the ledger's answer says the runtime is down.
  ledger.state.runtime = 'stopped';
  const flagged = mcp(t, ledger.port, { CONTEXT_LEDGER_LATENT_TEAM: '1' });
  const down = await flagged.call(1, 'latent_team', { question: 'q' });
  assert.equal(down.isError, undefined);
  assert.match(down.content[0].text, /not running\. Answer the question yourself\./u);
  // A latent tool hidden for want of a runtime, with no ledger at all, still gives a clear error.
  const noLedger = mcp(t, 1);
  const unreachable = await noLedger.call(1, 'latent_read', { paths: ['a.js'], question: 'q' });
  assert.equal(unreachable.isError, true);
  // Windows does not always report the refused connection as such; either sentence names the port.
  assert.match(unreachable.content[0].text, /^(?:Cannot reach Context Ledger|Context Ledger request to port 1 failed)/u);
});

test('the offer: the flag, the poll interval and a failing status read', async () => {
  assert.equal(teamFlag({ CONTEXT_LEDGER_LATENT_TEAM: '1' }), true);
  for (const value of [undefined, '', '0', 'yes', '1 ', 'TRUE']) assert.equal(teamFlag({ CONTEXT_LEDGER_LATENT_TEAM: value }), false);
  assert.equal(pollInterval({}), 30_000);
  assert.equal(pollInterval({ CONTEXT_LEDGER_LATENT_POLL_MS: '250' }), 250);
  for (const value of ['99', '-5', '1e3', '2.5', 'x', '', '9999999999']) {
    assert.equal(pollInterval({ CONTEXT_LEDGER_LATENT_POLL_MS: value }), 30_000, value);
  }

  // A status that throws counts as stopped; concurrent reads share one request.
  let reads = 0;
  const failing = createOffer({ status: async () => { reads++; throw new Error('down'); }, team: true });
  assert.deepEqual(await failing.offered(['graph_read', ...latent]), ['graph_read']);
  let release;
  const slow = createOffer({ status: () => { reads++; return new Promise(resolve => { release = resolve; }); }, team: true });
  reads = 0;
  const both = Promise.all([slow.offered(latent), slow.offered(latent)]);
  release(true);
  assert.deepEqual(await both, [latent, latent]);
  assert.equal(reads, 1);
  // The first read is the baseline, not a change; later reads report a change once.
  let value = false;
  const flipping = createOffer({ status: async () => value, team: false });
  assert.equal((await flipping.refresh()).changed, false);
  value = true;
  assert.deepEqual(await flipping.refresh(), { running: true, changed: true });
  assert.deepEqual(await flipping.refresh(), { running: true, changed: false });
  assert.deepEqual(await flipping.offered(latent), ['latent_read', 'latent_transfer']);
  assert.equal(flipping.refusal('latent_team'), flipping.refusal('latent_team'));
  assert.equal(flipping.refusal('latent_read'), undefined);
});
