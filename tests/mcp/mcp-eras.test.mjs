// Card A1: one adapter process answers a client of the handshake era (initialize, up to
// 2025-06-18) and a client of the current revision (2026-07-28: no handshake, every request
// names its version and capabilities in params._meta). The numbers are the steps of the A1
// eval in docs/evals.md.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import packageJson from '../../package.json' with { type: 'json' };
import { startMcp } from '../helpers/mcp-client.mjs';

const versionKey = 'io.modelcontextprotocol/protocolVersion';
const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';
const serverInfoKey = 'io.modelcontextprotocol/serverInfo';
const serverInfo = { name: 'context-ledger', version: packageJson.version };
const graphId = 'a'.repeat(64);

// The _meta of a modern request, and params that carry it.
const meta = (version = '2026-07-28') => ({
  [versionKey]: version,
  'io.modelcontextprotocol/clientInfo': { name: 'a1-test-client', version: '1.0.0' },
  [capabilitiesKey]: {},
});
const modern = (params = {}, version) => ({ ...params, _meta: meta(version) });

// Port 1 is never a ledger. Every test ends by checking stdout and stderr (step 10).
function mcp(t, port = 1) {
  const client = startMcp(port);
  t.after(async () => {
    if (client.child.exitCode === null) await client.close();
    assert.deepEqual(client.nonProtocol(), [], 'stdout must carry only JSON-RPC messages');
    assert.equal(client.stderr(), '', 'stderr stays empty');
  });
  return client;
}

async function slowLedger(t, delay) {
  const server = createServer((request, response) => {
    request.resume();
    setTimeout(() => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ graph: { id: graphId } }));
    }, delay);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

function assertModernResult(result) {
  assert.equal(result.resultType, 'complete');
  assert.deepEqual(result._meta, { [serverInfoKey]: serverInfo });
}

function assertCacheHints(result, ttlMs = 300_000) {
  assert.equal(result.ttlMs, ttlMs);
  assert.equal(result.cacheScope, 'public');
}

test('1: a handshake client gets the answers of its own era, with nothing of the new one', async t => {
  const client = mcp(t);
  const initialize = await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.deepEqual(Object.keys(initialize.result), ['protocolVersion', 'capabilities', 'serverInfo', 'instructions']);
  assert.equal(initialize.result.protocolVersion, '2025-06-18');
  // Card A5: the latent tools come and go with the runtime, so the list can change.
  assert.deepEqual(initialize.result.capabilities, { tools: { listChanged: true } });
  assert.deepEqual(initialize.result.serverInfo, serverInfo);
  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  const list = await client.request(2, 'tools/list');
  assert.deepEqual(Object.keys(list.result), ['tools']);
  assert.equal(list.result.tools.length, 14);
  assert.deepEqual(await client.request(3, 'ping'), { jsonrpc: '2.0', id: 3, result: {} });

  // A handshake client may send a _meta of its own; that does not make the request modern.
  const withToken = await client.request(4, 'tools/list', { _meta: { progressToken: 'p1' } });
  assert.deepEqual(withToken.result, list.result);
  const call = await client.request(5, 'tools/call', { name: 'graph_schema', arguments: { version: 1 }, _meta: { progressToken: 'p2' } });
  assert.deepEqual(Object.keys(call.result), ['content']);

  // A version from before the handshake list is still answered with the newest handshake one.
  const old = await client.request(6, 'initialize', { protocolVersion: '1999-01-01', capabilities: {} });
  assert.equal(old.result.protocolVersion, '2025-06-18');
  // An initialize that also carries modern fields is still the handshake.
  const mixed = await client.request(7, 'initialize', modern({ protocolVersion: '2025-03-26', capabilities: {} }));
  assert.deepEqual(Object.keys(mixed.result), ['protocolVersion', 'capabilities', 'serverInfo', 'instructions']);
  assert.equal(mixed.result.protocolVersion, '2025-03-26');
});

test('2: server/discover names the version, the capabilities and the server', async t => {
  const client = mcp(t);
  // The probe is the first message of a fresh process: nothing may depend on a handshake.
  const { result, error } = await client.request('discover-1', 'server/discover', modern());
  assert.equal(error, undefined);
  const handshake = await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assertModernResult(result);
  assertCacheHints(result);
  assert.deepEqual(result.supportedVersions, ['2026-07-28']);
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.equal(result.instructions, handshake.result.instructions);
  assert.deepEqual(Object.keys(result).sort(),
    ['_meta', 'cacheScope', 'capabilities', 'instructions', 'resultType', 'supportedVersions', 'ttlMs']);
});

test('3: a modern tools/list, sent first, lists the same tools with the new result fields', async t => {
  const client = mcp(t);
  const { result } = await client.request(1, 'tools/list', modern());
  assertModernResult(result);
  // Card A5: the list changes with the latent runtime and no session is notified, so 30 seconds.
  assertCacheHints(result, 30_000);
  assert.deepEqual(Object.keys(result).sort(), ['_meta', 'cacheScope', 'resultType', 'tools', 'ttlMs']);
  const handshake = await client.request(2, 'tools/list');
  assert.equal(result.tools.length, 14);
  assert.deepEqual(result.tools, handshake.result.tools);
});

test('4: a modern tools/call, sent first, returns the tool result with the new result fields', async t => {
  const client = mcp(t);
  const { result } = await client.request(1, 'tools/call', modern({ name: 'graph_schema', arguments: { version: 1 } }));
  assertModernResult(result);
  assert.deepEqual(Object.keys(result).sort(), ['_meta', 'content', 'resultType']);
  const handshake = await client.request(2, 'tools/call', { name: 'graph_schema', arguments: { version: 1 } });
  assert.deepEqual(result.content, handshake.result.content);

  const failed = await client.request(3, 'tools/call', modern({ name: 'graph_read', arguments: { bogus: 1 } }));
  assertModernResult(failed.result);
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.content[0].text, 'Unknown argument "bogus".');

  const unknown = await client.request(4, 'tools/call', modern({ name: 'nope' }));
  assert.deepEqual(unknown.error, { code: -32602, message: 'Unknown tool: nope.' });
});

test('5: a version the adapter does not speak is answered with error -32022 and the list it does', async t => {
  const client = mcp(t);
  let id = 0;
  for (const method of ['server/discover', 'tools/list', 'tools/call', 'nope']) {
    for (const version of ['1900-01-01', '2025-06-18', '2025-11-25', '2026-07-29', '']) {
      const response = await client.request(++id, method, modern({}, version));
      assert.deepEqual(response, {
        jsonrpc: '2.0', id,
        error: { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28'], requested: version } },
      }, `${method} with ${version}`);
    }
  }
});

test('5: the version sent back is the client\'s text cut to 64 code points, written without raw control or bidi characters', async t => {
  const client = mcp(t);
  const hostile = String.fromCodePoint(0x202e) + 'x' + String.fromCodePoint(0x1b) + '[2J' + String.fromCodePoint(0x85) + 'y'.repeat(200);
  client.send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: modern({}, hostile) });
  await client.waitFor(message => message.id === 1);
  const [line] = client.lines();
  assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  const { requested } = JSON.parse(line).error.data;
  // It decodes to the client's own first 64 code points: the seven before the run of y,
  // then 57 of the 200 (escaped once, on the wire, since review round 2).
  assert.equal(requested, [...hostile].slice(0, 64).join(''));
  assert.equal([...requested].length, 64);
  const astral = String.fromCodePoint(0x1f600).repeat(70);
  const cutAstral = await client.request(4, 'server/discover', modern({}, astral));
  assert.equal(cutAstral.error.data.requested, String.fromCodePoint(0x1f600).repeat(64));

  const exact = await client.request(2, 'server/discover', modern({}, 'x'.repeat(64)));
  assert.equal(exact.error.data.requested, 'x'.repeat(64));
  const cut = await client.request(3, 'server/discover', modern({}, 'x'.repeat(65)));
  assert.equal(cut.error.data.requested, 'x'.repeat(64));
});

test('6: a modern request without its required fields is error -32602', async t => {
  const client = mcp(t);
  const cases = [
    ['server/discover', undefined],
    ['server/discover', {}],
    ['server/discover', []],
    ['server/discover', { _meta: {} }],
    ['server/discover', { _meta: 'x' }],
    ['server/discover', { _meta: { [capabilitiesKey]: {} } }],
    ['server/discover', { _meta: { [versionKey]: 20260728, [capabilitiesKey]: {} } }],
    ['server/discover', { _meta: { [versionKey]: '2026-07-28' } }],
    ['server/discover', { _meta: { [versionKey]: '2026-07-28', [capabilitiesKey]: [] } }],
    ['tools/list', { _meta: { [versionKey]: '2026-07-28' } }],
    ['tools/list', { _meta: { [versionKey]: '2026-07-28', [capabilitiesKey]: null } }],
    ['tools/list', { _meta: { [versionKey]: null } }],
    ['tools/list', { _meta: { [capabilitiesKey]: {} } }],
    ['tools/call', { name: 'graph_schema', _meta: { [capabilitiesKey]: {} } }],
    ['nope', { _meta: { [versionKey]: '2026-07-28' } }],
    // A missing required field is reported before the version is judged (review round 1).
    ['tools/list', { _meta: { [versionKey]: '2027-01-01' } }],
    ['server/discover', { _meta: { [versionKey]: '1900-01-01', [capabilitiesKey]: 'x' } }],
    // The two optional modern fields mark a request as modern too, so it is refused and
    // never run under handshake rules (review round 1).
    ['tools/call', { name: 'graph_schema', arguments: { version: 1 }, _meta: { 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } } }],
    ['tools/list', { _meta: { 'io.modelcontextprotocol/logLevel': 'debug' } }],
    ['ping', { _meta: { 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } } }],
  ];
  for (const [index, [method, params]] of cases.entries()) {
    const response = await client.request(index + 1, method, params);
    assert.equal(response.error?.code, -32602, `${method} ${JSON.stringify(params)}`);
    assert.equal(response.result, undefined);
    assert.equal(response.error.data, undefined);
  }
});

test('7: with valid modern fields, ping and unknown methods are not found', async t => {
  const client = mcp(t);
  for (const [index, method] of ['ping', 'nope', 'resources/list', 'notifications/cancelled'].entries()) {
    assert.deepEqual(await client.request(index + 1, method, modern()),
      { jsonrpc: '2.0', id: index + 1, error: { code: -32601, message: 'Method not found.' } }, method);
  }
});

test('8: both eras are answered in one process, each request in its own era', async t => {
  const client = mcp(t);
  const modernList = await client.request(1, 'tools/list', modern());
  const initialize = await client.request(2, 'initialize', { protocolVersion: '2025-03-26', capabilities: {} });
  const discover = await client.request(3, 'server/discover', modern());
  const handshakeList = await client.request(4, 'tools/list');
  const ping = await client.request(5, 'ping');
  const call = await client.request(6, 'tools/call', modern({ name: 'graph_schema', arguments: { version: 1 } }));

  assertModernResult(modernList.result);
  assert.deepEqual(Object.keys(initialize.result), ['protocolVersion', 'capabilities', 'serverInfo', 'instructions']);
  assert.equal(initialize.result.protocolVersion, '2025-03-26');
  assertModernResult(discover.result);
  assert.deepEqual(Object.keys(handshakeList.result), ['tools']);
  assert.deepEqual(ping.result, {});
  assertModernResult(call.result);
});

test('7: a modern request id is a string or an integer, and is written without raw bidi characters', async t => {
  const client = mcp(t);
  client.send({ jsonrpc: '2.0', id: 1.5, method: 'tools/list', params: modern() });
  const refused = await client.waitFor(message => message.id === null);
  assert.deepEqual(refused.error, { code: -32600, message: 'Request id must be a string or an integer.' });
  // An id that is no string or number gets the rule of the request's own era (round 2).
  client.send({ jsonrpc: '2.0', id: true, method: 'tools/list', params: modern() });
  const refusedTrue = await client.waitFor(message => message.id === null);
  assert.deepEqual(refusedTrue.error, { code: -32600, message: 'Request id must be a string or an integer.' });
  client.send({ jsonrpc: '2.0', id: true, method: 'tools/list' });
  const refusedOld = await client.waitFor(message => message.id === null);
  assert.deepEqual(refusedOld.error, { code: -32600, message: 'Request id must be a string or a number.' });
  // The handshake path keeps accepting any finite number, as before.
  assert.deepEqual((await client.request(2.5, 'ping')).result, {});

  const hostileId = String.fromCodePoint(0x202e) + 'id' + String.fromCodePoint(0x9b) + String.fromCodePoint(0x2028);
  const answered = await client.request(hostileId, 'tools/list', modern());
  assert.equal(answered.result.tools.length, 14);
  const refusedVersion = await client.request(hostileId + '2', 'tools/list', modern({}, 'nope'));
  assert.equal(refusedVersion.error.code, -32022);
  const unknown = await client.request(hostileId + '3', 'nope', modern());
  assert.equal(unknown.error.code, -32601);
  // Lines 0 to 3 answer ids null, null, null and 2.5; the three after them are modern.
  assert.equal(client.lines().length, 7);
  for (const line of client.lines().slice(4)) assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
});

test('9: a cancelled modern request gets no response, and the next request is answered', async t => {
  const client = mcp(t, await slowLedger(t, 500));
  const read = id => client.send({ jsonrpc: '2.0', id, method: 'tools/call', params: modern({ name: 'graph_read', arguments: { graphId } }) });
  for (const id of [1, 'kept', 'bad-envelope', 'bad-reason', 'bad-params']) read(id);
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'test' } });
  // A cancellation that is not well formed is ignored, even when it names a live request.
  client.send({ jsonrpc: '1.0', method: 'notifications/cancelled', params: { requestId: 'bad-envelope' } });
  client.send({ method: 'notifications/cancelled', params: { requestId: 'bad-envelope' } });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'bad-reason', reason: 7 } });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: ['bad-params'] });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled' });
  // Cancelling an id that is not in flight changes nothing, now or for a later request.
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'never-sent' } });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: '1' } });
  for (const id of ['kept', 'bad-envelope', 'bad-reason', 'bad-params']) {
    const response = await client.waitFor(message => message.id === id);
    assert.deepEqual(JSON.parse(response.result.content[0].text), { graph: { id: graphId } }, id);
  }
  const later = await client.request('never-sent', 'tools/list', modern());
  assert.equal(later.result.tools.length, 14);
  // Closing stdin lets every request in flight finish, the cancelled one included.
  assert.equal(await client.close(), 0);
  assert.deepEqual(client.messages().map(message => message.id).sort(),
    ['bad-envelope', 'bad-params', 'bad-reason', 'kept', 'never-sent']);
});

test('9: a cancelled request never answers a later request that reuses its id (review round 2)', async t => {
  const client = mcp(t, await slowLedger(t, 1500));
  client.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: modern({ name: 'graph_read', arguments: { graphId } }) });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
  // The reused id is answered with its own result while the cancelled call still runs.
  const reused = await client.request(1, 'tools/list', modern());
  assert.equal(reused.result.tools.length, 14);
  // After the cancelled call has ended, id 1 is still answered: nothing stays silenced.
  await new Promise(resolve => setTimeout(resolve, 2500));
  const later = await client.request(1, 'tools/list', modern());
  assert.equal(later.result.tools.length, 14);
  assert.equal(await client.close(), 0);
  const answers = client.messages();
  assert.equal(answers.length, 2, 'the cancelled graph_read is never answered');
  for (const answer of answers) assert.equal(answer.result.tools.length, 14);
});

test('9: a cancelled handshake request is still answered, as before', async t => {
  const client = mcp(t, await slowLedger(t, 300));
  await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  client.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'graph_read', arguments: { graphId } } });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } });
  const response = await client.waitFor(message => message.id === 2);
  assert.deepEqual(JSON.parse(response.result.content[0].text), { graph: { id: graphId } });
});
