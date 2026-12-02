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

function assertCacheHints(result) {
  assert.ok(Number.isInteger(result.ttlMs) && result.ttlMs >= 0, 'ttlMs is a non-negative integer');
  assert.equal(result.cacheScope, 'public');
}

test('1: a handshake client gets the answers of its own era, with nothing of the new one', async t => {
  const client = mcp(t);
  const initialize = await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.deepEqual(Object.keys(initialize.result), ['protocolVersion', 'capabilities', 'serverInfo', 'instructions']);
  assert.equal(initialize.result.protocolVersion, '2025-06-18');
  assert.deepEqual(initialize.result.capabilities, { tools: {} });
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
  const handshake = await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  const { result, error } = await client.request('discover-1', 'server/discover', modern());
  assert.equal(error, undefined);
  assertModernResult(result);
  assertCacheHints(result);
  assert.deepEqual(result.supportedVersions, ['2026-07-28']);
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.equal(result.instructions, handshake.result.instructions);
  assert.deepEqual(Object.keys(result).sort(),
    ['_meta', 'cacheScope', 'capabilities', 'instructions', 'resultType', 'supportedVersions', 'ttlMs']);
});

test('3: a modern tools/list, sent first, lists the same fourteen tools with the new result fields', async t => {
  const client = mcp(t);
  const { result } = await client.request(1, 'tools/list', modern());
  assertModernResult(result);
  assertCacheHints(result);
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
  // The version is checked before clientCapabilities, so a client of a later revision
  // whose other fields differ still learns which version to retry with.
  const bare = await client.request(++id, 'tools/list', { _meta: { [versionKey]: '2027-01-01' } });
  assert.equal(bare.error.code, -32022);
});

test('5: the version sent back is cut to 64 code points and has no raw control or bidi character', async t => {
  const client = mcp(t);
  const hostile = String.fromCodePoint(0x202e) + 'x' + String.fromCodePoint(0x1b) + '[2J' + String.fromCodePoint(0x85) + 'y'.repeat(200);
  client.send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: modern({}, hostile) });
  await client.waitFor(message => message.id === 1);
  const [line] = client.lines();
  assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  const { requested } = JSON.parse(line).error.data;
  assert.ok(requested.startsWith('\\u202ex\\u001b[2J\\u0085yyy'), requested);
  assert.ok(requested.length < 100, 'the echoed version is bounded');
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

test('9: a cancelled modern request gets no response, and the next request is answered', async t => {
  const client = mcp(t, await slowLedger(t, 500));
  client.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: modern({ name: 'graph_read', arguments: { graphId } }) });
  client.send({ jsonrpc: '2.0', id: 'kept', method: 'tools/call', params: modern({ name: 'graph_read', arguments: { graphId } }) });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'test' } });
  // Cancelling an id that is not in flight, or with no params, changes nothing.
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'never-sent' } });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled' });
  const kept = await client.waitFor(message => message.id === 'kept');
  assert.deepEqual(JSON.parse(kept.result.content[0].text), { graph: { id: graphId } });
  // The same id may be used again once the cancelled request has ended.
  const again = await client.request(1, 'tools/list', modern());
  assert.equal(again.result.tools.length, 14);
  assert.equal(await client.close(), 0);
  assert.deepEqual(client.messages().map(message => message.id), ['kept', 1]);
  assert.equal(client.messages()[1].result.tools.length, 14, 'the only answer to id 1 is the later tools/list');
});

test('9: a cancelled handshake request is still answered, as before', async t => {
  const client = mcp(t, await slowLedger(t, 300));
  await client.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  client.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'graph_read', arguments: { graphId } } });
  client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } });
  const response = await client.waitFor(message => message.id === 2);
  assert.deepEqual(JSON.parse(response.result.content[0].text), { graph: { id: graphId } });
});
