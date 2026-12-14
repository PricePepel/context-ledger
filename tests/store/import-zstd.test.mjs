import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { InputError, openStore } from '../../src/store.mjs';
import { maxInflatedRequestBytes, maxRequestFrames, transcriptText } from '../../src/store/import-request.mjs';
import { damagedZstd, inflateSync, slowZstd } from '../../src/store/zstd.mjs';
import { bearer, ledgerToken } from '../helpers/ledger-auth.mjs';
import {
  codexLine, fileOf, folder, repeated, sessionLines, sessionText, sessionZst, sessionZstChecksum, stored, tooLargeFile,
} from '../helpers/zstd-fixtures.mjs';

// Card I4: importing zstd-compressed transcripts (Codex's .jsonl.zst) through a file, a
// request and the command line. Synthetic transcripts only. The decompressor itself is
// tested in zstd-frames.test.mjs, zstd-chunking.test.mjs and zstd-limits.test.mjs.
const claudeLine = (role, text) => JSON.stringify({ type: role, message: { role, content: text } });

test('I4: a compressed Codex file stores exactly what its plain text stores, with the same lines', async t => {
  const path = await fileOf(t, 'rollout.jsonl.zst', sessionZst);
  const fromFile = openStore(':memory:');
  const fromText = openStore(':memory:');
  const a = await fromFile.importTranscriptFile({ provider: 'codex', path });
  const b = fromText.importTranscript({ provider: 'codex', source: 'rollout.jsonl.zst', transcript: sessionText });
  assert.deepEqual(a, b);
  assert.deepEqual(fromFile.get(a.id), fromText.get(b.id));
  assert.deepEqual(a.skipped, { count: 1, lines: [7] });
  assert.deepEqual(fromFile.get(a.id).messages.map(message => message.line), sessionLines);
  assert.equal(a.messageCount, sessionLines.length);
});

// The I1 matrix, each wrapped in a zstd frame. The first read chunk is 64 KiB.
const euro = String.fromCodePoint(0x20ac);
const acrossChunk = () => {
  const prefix = JSON.stringify({ type: 'user', message: { role: 'user', content: '' } }).length - 3;
  return claudeLine('user', `${'a'.repeat(64 * 1024 - prefix - 1)}${euro} split across the chunk`);
};
const matrix = {
  'CRLF and blank lines': ['claude', Buffer.from([claudeLine('user', 'Plan Atlas.'), '', claudeLine('assistant', 'Use the canary.'), ''].join('\r\n'))],
  'byte-order mark': ['claude', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(claudeLine('user', 'BOM first line.'))])],
  'no final line break, unreadable lines': ['codex', Buffer.from([codexLine('user', 'Pin Orion.'), 'not json', codexLine('assistant', 'Pinned.'), '{"cut'].join('\n'))],
  'multi-byte character across a chunk': ['claude', Buffer.from([acrossChunk(), claudeLine('assistant', `Price ${euro}5.`)].join('\n'))],
  'invalid UTF-8 byte': ['claude', Buffer.concat([Buffer.from(claudeLine('user', 'Bad byte: X').slice(0, -3)), Buffer.from([0xff]), Buffer.from('"}}')])],
};

for (const [name, [provider, bytes]] of Object.entries(matrix)) {
  test(`I4: a compressed file stores exactly what the plain file stores (${name})`, async t => {
    const directory = await folder(t);
    const plain = join(directory, 'plain.jsonl');
    const packed = join(directory, 'packed.jsonl.zst');
    await writeFile(plain, bytes);
    // Blocks of 1,000 bytes, so a multi-byte character can sit across a block edge too.
    await writeFile(packed, stored(bytes, { blockSize: 1000 }));
    const fromPlain = openStore(':memory:');
    const fromPacked = openStore(':memory:');
    const a = await fromPlain.importTranscriptFile({ provider, path: plain });
    const b = await fromPacked.importTranscriptFile({ provider, path: packed });
    assert.equal(b.source, 'packed.jsonl.zst');
    assert.deepEqual({ ...b, source: a.source }, { ...a });
    assert.deepEqual({ ...fromPacked.get(b.id), source: a.source }, { ...fromPlain.get(a.id) });
    // The same bytes sent the way the browser sends a compressed file.
    const viaRequest = openStore(':memory:');
    const c = viaRequest.importTranscript({ provider, source: 'plain.jsonl', zstd: stored(bytes).toString('base64') });
    assert.deepEqual(c, a);
  });
}

test('I4: a character that lies across two frames is one character, as in the plain file', async t => {
  // Review round 7: the text decoder runs across frames. The euro sign is three bytes; the
  // first frame ends after its first byte, and after its second.
  const euro = String.fromCodePoint(0x20ac);
  const bytes = Buffer.from([claudeLine('user', `The price is ${euro}5.`), claudeLine('assistant', `Noted: ${euro}5.`)].join('\n') + '\n');
  const at = bytes.indexOf(Buffer.from(euro));
  const plain = openStore(':memory:').importTranscript({ provider: 'claude', source: 'split.jsonl.zst', transcript: bytes.toString() });
  for (const cut of [at + 1, at + 2]) {
    const file = Buffer.concat([stored(bytes.subarray(0, cut)), stored(bytes.subarray(cut))]);
    const store = openStore(':memory:');
    const fromFile = await store.importTranscriptFile({ provider: 'claude', path: await fileOf(t, 'split.jsonl.zst', file) });
    assert.deepEqual(fromFile, plain);
    assert.deepEqual(store.get(fromFile.id).messages.map(({ text, line }) => [line, text]), [[1, `The price is ${euro}5.`], [2, `Noted: ${euro}5.`]]);
    assert.equal(store.importTranscript({ provider: 'claude', source: 'again.zst', zstd: file.toString('base64') }).id, plain.id);
    store.close();
  }
});

test('I4: a line cited in the compressed import is the same line of the plain file', async t => {
  const lines = [claudeLine('user', 'The ledger stays on port 4317.'), '', 'not json', claudeLine('user', 'The retry limit is 5 attempts.')];
  const bytes = Buffer.from(lines.join('\r\n') + '\r\n');
  const path = await fileOf(t, 'cited.jsonl.zst', stored(bytes, { blockSize: 16 }));
  const store = openStore(':memory:');
  const session = await store.importTranscriptFile({ provider: 'claude', path });
  const messages = store.get(session.id).messages;
  assert.deepEqual(messages.map(message => [message.line, message.text]), [[1, 'The ledger stays on port 4317.'], [4, 'The retry limit is 5 attempts.']]);
  // A graph cites the fourth line of the decompressed text, and is grounded in it.
  const packet = { version: 2, sessionId: session.id, party: 'leo', edges: [], nodes: [{ id: 'limit', kind: 'constraint', label: 'Retry limit is 5', evidenceLines: [4] }] };
  const graph = store.publishGraph(packet);
  assert.deepEqual(graph.quotedNodeIds, ['limit']);
  // A line that holds no message cannot be cited, as in a plain import.
  assert.throws(() => store.publishGraph({ ...packet, nodes: [{ ...packet.nodes[0], evidenceLines: [3] }] }));
  store.close();
});

test('I4: a session kept as .jsonl and as .jsonl.zst is imported once, whichever comes first', async t => {
  const directory = await folder(t);
  const plain = join(directory, 'rollout.jsonl');
  const packed = join(directory, 'rollout.jsonl.zst');
  await writeFile(plain, sessionText);
  await writeFile(packed, sessionZst);
  for (const [first, second] of [[plain, packed], [packed, plain]]) {
    const store = openStore(':memory:');
    const a = await store.importTranscriptFile({ provider: 'codex', path: first });
    const b = await store.importTranscriptFile({ provider: 'codex', path: second });
    assert.deepEqual(b, a);
    assert.equal(a.source, first === plain ? 'rollout.jsonl' : 'rollout.jsonl.zst');
    assert.equal(store.list('', null).length, 1);
    // And once more through a request, compressed and as text.
    assert.equal(store.importTranscript({ provider: 'codex', source: 'again.zst', zstd: sessionZstChecksum.toString('base64') }).id, a.id);
    assert.equal(store.importTranscript({ provider: 'codex', source: 'again.jsonl', transcript: sessionText }).id, a.id);
    assert.equal(store.list('', null).length, 1);
    store.close();
  }
});

test('I4: compression is found by the first bytes, not by the file name', async t => {
  const directory = await folder(t);
  const packedAsJsonl = join(directory, 'session.jsonl');
  const plainAsZst = join(directory, 'session.jsonl.zst');
  await writeFile(packedAsJsonl, sessionZst);
  await writeFile(plainAsZst, sessionText);
  const store = openStore(':memory:');
  const a = await store.importTranscriptFile({ provider: 'codex', path: packedAsJsonl });
  const b = await store.importTranscriptFile({ provider: 'codex', path: plainAsZst });
  assert.equal(a.messageCount, sessionLines.length);
  assert.equal(b.id, a.id);
  assert.equal(store.list('', null).length, 1);
  store.close();
});

test('I4: a compressed transcript that expands past the limit is refused, and nothing is stored', async t => {
  const path = await fileOf(t, 'large.jsonl.zst', sessionZst);
  const store = openStore(':memory:');
  const atLimit = await store.importTranscriptFile({ provider: 'codex', path }, { inflateLimit: Buffer.byteLength(sessionText) });
  assert.equal(atLimit.messageCount, sessionLines.length);
  const other = openStore(':memory:');
  const overLimit = other.importTranscriptFile({ provider: 'codex', path }, { inflateLimit: Buffer.byteLength(sessionText) - 1 });
  await assert.rejects(overLimit, error => error instanceof InputError && error.message === tooLargeFile);
  assert.deepEqual(other.list('', null), []);
  // Many small blocks: the count is of bytes given out, not of blocks or of the header's word.
  const raw = await fileOf(t, 'raw.jsonl.zst', stored(sessionText, { blockSize: 10 }));
  await assert.rejects(other.importTranscriptFile({ provider: 'codex', path: raw }, { inflateLimit: 500 }), { message: tooLargeFile });
  store.close();
  other.close();
});

test('I4: a request may hold at most 8 MiB of decompressed transcript, and says how to import more', () => {
  assert.equal(maxInflatedRequestBytes, 8 * 1024 * 1024);
  const zstd = sessionZst.toString('base64');
  assert.equal(transcriptText({ provider: 'codex', zstd }, { limit: Buffer.byteLength(sessionText) }), sessionText);
  const message = 'This compressed transcript is over 8 MiB once decompressed, the limit for an import through the browser. '
    + 'Import the file from the command line: import --provider codex <file>';
  assert.throws(() => transcriptText({ provider: 'codex', zstd }, { limit: Buffer.byteLength(sessionText) - 1 }),
    error => error instanceof InputError && error.message === message);
  // The real limit: a frame of a few hundred bytes that expands to 8 MiB and one byte.
  const big = repeated(0x20, maxInflatedRequestBytes + 1);
  assert.ok(big.length < 1024);
  assert.equal(inflateSync(repeated(0x20, 300_000)).length, 300_000);
  const store = openStore(':memory:');
  assert.throws(() => store.importTranscript({ provider: 'codex', source: 'big.jsonl.zst', zstd: big.toString('base64') }), { message });
  assert.deepEqual(store.list('', null), []);
  store.close();
});

test('I4: a request holds the transcript as text or as zstd bytes, and says what is wrong otherwise', () => {
  const store = openStore(':memory:');
  const zstd = sessionZst.toString('base64');
  assert.ok(zstd.endsWith('='));
  const cases = [
    [{ transcript: sessionText, zstd }, 'Send the transcript as text or as zstd bytes, not both.'],
    [{ zstd: 7 }, 'A compressed transcript must be sent as base64.'],
    [{ zstd: zstd.slice(0, -1) + '*' }, 'A compressed transcript must be sent as base64.'],
    [{ zstd: ' ' + zstd }, 'A compressed transcript must be sent as base64.'],
    // The fixture's base64 ends with padding; without it the text is not what a browser sends.
    [{ zstd: zstd.replace(/=+$/u, '') }, 'A compressed transcript must be sent as base64.'],
    [{ zstd: zstd.replaceAll('+', '-').replaceAll('/', '_') }, 'A compressed transcript must be sent as base64.'],
    [{ zstd: Buffer.from(sessionText).toString('base64') }, 'The zstd field must hold a zstd-compressed transcript.'],
    [{ zstd: '' }, 'The zstd field must hold a zstd-compressed transcript.'],
    [{ zstd: null }, 'A compressed transcript must be sent as base64.'],
    [{}, 'Transcript must be JSONL text.'],
  ];
  for (const [fields, message] of cases) {
    assert.throws(() => store.importTranscript({ provider: 'codex', source: 's.jsonl.zst', ...fields }),
      error => error instanceof InputError && error.message === message, JSON.stringify(Object.keys(fields)));
  }
  // The provider is checked first, so the size sentence never carries an unchecked provider.
  assert.throws(() => store.importTranscript({ provider: 'gemini --x', source: 's.zst', zstd }), { message: 'Choose Claude Code or Codex as the provider.' });
  assert.deepEqual(store.list('', null), []);
  store.close();
});

// The lines the ledger wrote to stderr. Run as src/cli.mjs, Node 22 first prints its own
// two-line notice that node:sqlite is experimental.
const ownLines = stderr => stderr.split(/\r?\n/u)
  .filter(line => line && !/ExperimentalWarning: SQLite is an experimental feature|--trace-warnings/u.test(line));

test('I4: a request of more than 1,000 frames is refused before its frames are decompressed', () => {
  // Review round 2: 100,000 empty frames fit in 1.2 MB and kept the server's thread for over half a second.
  assert.equal(maxRequestFrames, 1000);
  const empty = stored('');
  const message = 'This compressed transcript has more than 1,000 zstd frames, more than an import through the browser reads. '
    + 'Import the file from the command line: import --provider codex <file>';
  const store = openStore(':memory:');
  const request = frames => ({ provider: 'codex', source: 'frames.jsonl.zst', zstd: Buffer.concat(frames).toString('base64') });
  // 999 empty frames and the transcript are 1,000 frames: imported.
  assert.equal(store.importTranscript(request([...Array(999).fill(empty), sessionZst])).messageCount, sessionLines.length);
  assert.throws(() => store.importTranscript(request([...Array(1000).fill(empty), sessionZst])), error => error instanceof InputError && error.message === message);
  assert.throws(() => store.importTranscript(request(Array(100_000).fill(empty))), { message });
  assert.equal(store.list('', null).length, 1);
  store.close();
});

test('I4: a compressed transcript of several MiB as base64 is read, and a bad character in it is refused, not thrown', () => {
  // Nearly 6 MiB of raw blocks is nearly 8 MiB of base64, the most a request can carry.
  const bytes = Buffer.alloc(Math.floor(5.9 * 1024 * 1024), 0x20);
  const zstd = stored(bytes, { blockSize: 128 * 1024 }).toString('base64');
  assert.ok(zstd.length > 7.8 * 1024 * 1024 && zstd.length < 8 * 1024 * 1024);
  assert.equal(transcriptText({ provider: 'codex', zstd }).length, bytes.length);
  const bad = error => error instanceof InputError && error.message === 'A compressed transcript must be sent as base64.';
  assert.throws(() => transcriptText({ provider: 'codex', zstd: zstd.slice(0, -1) + '*' }), bad);
  assert.throws(() => transcriptText({ provider: 'codex', zstd: '*' + zstd.slice(1) }), bad);
});

function cli(args, env) {
  const child = spawn(process.execPath, ['src/cli.mjs', ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  return new Promise(resolve => child.on('close', code => resolve({ code, stdout, stderr })));
}

test('I4: the CLI imports a compressed file, returns the same session for the plain one, and refuses a cut-off one in one line', async t => {
  const directory = await folder(t);
  const database = join(directory, 'ledger.sqlite');
  const env = { CONTEXT_LEDGER_DB: database, PORT: '1' };
  const packed = join(directory, 'rollout-synthetic.jsonl.zst');
  const plain = join(directory, 'rollout-synthetic.jsonl');
  const cut = join(directory, 'private-name-x.jsonl.zst');
  await writeFile(packed, sessionZst);
  await writeFile(plain, sessionText);
  await writeFile(cut, sessionZst.subarray(0, 300));

  const first = await cli(['import', '--provider', 'codex', packed], env);
  assert.equal(first.code, 0, first.stderr);
  const printed = JSON.parse(first.stdout);
  assert.equal(printed.session.source, 'rollout-synthetic.jsonl.zst');
  assert.equal(printed.session.messageCount, sessionLines.length);
  assert.deepEqual(printed.skipped, { count: 1, lines: [7] });

  const second = await cli(['import', '--provider', 'codex', plain], env);
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout), printed);

  const refused = await cli(['import', '--provider', 'codex', cut], env);
  assert.equal(refused.code, 1);
  assert.equal(refused.stdout, '');
  assert.deepEqual(ownLines(refused.stderr), [damagedZstd]);
  assert.doesNotMatch(refused.stderr, /private-name-x/u);

  const store = openStore(database);
  try {
    assert.equal(store.list('', null).length, 1);
    assert.deepEqual(store.get(printed.session.id).messages.map(message => message.line), sessionLines);
  } finally {
    store.close();
  }
});

test('I4: POST /api/import takes a compressed transcript as base64 and answers 400 with a fixed sentence for a bad one', async t => {
  // One cleanup, in order: stop the server, then remove its folder (Windows locks open files).
  const directory = await mkdtemp(join(tmpdir(), 'ledger-i4-'));
  let server;
  t.after(async () => {
    if (server && server.exitCode === null) { server.kill(); await once(server, 'exit'); }
    await rm(directory, { recursive: true, force: true });
  });
  const database = join(directory, 'ledger.sqlite');
  server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', CONTEXT_LEDGER_DB: database }, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  let origin;
  for await (const chunk of server.stdout) {
    output += chunk;
    origin = output.match(/listening at (http:\/\/127\.0\.0\.1:\d+)/u)?.[1];
    if (origin) break;
  }
  const auth = bearer(await ledgerToken(database, Number(new URL(origin).port)));
  const post = async fields => {
    const response = await fetch(`${origin}/api/import`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ provider: 'codex', source: 'rollout.jsonl.zst', ...fields }),
    });
    return { status: response.status, body: await response.json() };
  };
  const packed = await post({ zstd: sessionZst.toString('base64') });
  assert.equal(packed.status, 200);
  assert.equal(packed.body.session.messageCount, sessionLines.length);
  assert.deepEqual(packed.body.skipped, { count: 1, lines: [7] });
  const plain = await post({ transcript: sessionText });
  assert.deepEqual(plain.body, packed.body);

  const bad = [
    [{ transcript: sessionText, zstd: sessionZst.toString('base64') }, 'Send the transcript as text or as zstd bytes, not both.'],
    [{ zstd: 'not base64!' }, 'A compressed transcript must be sent as base64.'],
    [{ zstd: Buffer.from('plain text').toString('base64') }, 'The zstd field must hold a zstd-compressed transcript.'],
    [{ zstd: sessionZst.subarray(0, 300).toString('base64') }, damagedZstd],
  ];
  for (const [fields, error] of bad) assert.deepEqual(await post(fields), { status: 400, body: { error } });
  // A small request that expands to 8 MiB and one byte.
  const tooLarge = await post({ zstd: repeated(0x20, maxInflatedRequestBytes + 1).toString('base64') });
  assert.equal(tooLarge.status, 400);
  assert.match(tooLarge.body.error, /^This compressed transcript is over 8 MiB once decompressed, .* import --provider codex <file>$/u);
  // Review round 2: the largest compressed request the route takes, nearly 8 MiB of JSON, goes
  // through the route itself: one message and 5.9 MiB of blank line, in raw blocks.
  const large = stored(Buffer.concat([Buffer.from(codexLine('user', 'Large compressed request, synthetic.') + '\n'), Buffer.alloc(Math.floor(5.9 * 1024 * 1024), 0x20)]), { blockSize: 128 * 1024 });
  const largeBody = JSON.stringify({ provider: 'codex', source: 'large.jsonl.zst', zstd: large.toString('base64') });
  assert.ok(largeBody.length > 7.8 * 1024 * 1024 && largeBody.length < 8 * 1024 * 1024);
  const accepted = await post({ source: 'large.jsonl.zst', zstd: large.toString('base64') });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.session.messageCount, 1);
  // Review round 4: and the message stored is the one sent, on its line.
  const stored1 = await (await fetch(`${origin}/api/sessions/${accepted.body.session.id}`, { headers: auth })).json();
  assert.deepEqual(stored1.session.messages.map(({ role, text, line }) => ({ role, text, line })), [{ role: 'user', text: 'Large compressed request, synthetic.', line: 1 }]);
  // The same body with one bad character gets the base64 sentence, not a server error.
  const spoiled = await post({ source: 'spoiled.jsonl.zst', zstd: '*' + large.toString('base64').slice(1) });
  assert.deepEqual(spoiled, { status: 400, body: { error: 'A compressed transcript must be sent as base64.' } });
  // A frame made to stall the decoder is answered within the request's time, and the
  // server answers the next request (tests/store/zstd-decoder.test.mjs has the frame).
  const stalling = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x38, 0x4d, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x54, 35, 31, 52, 0x01]);
  const stalledAt = performance.now();
  assert.deepEqual(await post({ zstd: stalling.toString('base64') }), { status: 400, body: { error: slowZstd } });
  // The request's time is half a second and what its few bytes add; minutes if it were not kept.
  assert.ok(performance.now() - stalledAt < 10_000, 'answered within the request\'s time');
  // Review round 3: the two cases the eval names go through the route itself: 1,000 empty
  // frames before the transcript, and 100,000 empty frames alone (1.6 MB as base64).
  const empty = stored('');
  for (const frames of [[...Array(1000).fill(empty), sessionZst], Array(100_000).fill(empty)]) {
    const manyFrames = await post({ source: 'frames.jsonl.zst', zstd: Buffer.concat(frames).toString('base64') });
    assert.equal(manyFrames.status, 400);
    assert.match(manyFrames.body.error, /^This compressed transcript has more than 1,000 zstd frames, .* import --provider codex <file>$/u);
  }
  // 999 empty frames and the transcript are within the limit, and are the session already stored.
  const within = await post({ source: 'frames.jsonl.zst', zstd: Buffer.concat([...Array(999).fill(empty), sessionZst]).toString('base64') });
  assert.equal(within.status, 200);
  assert.equal(within.body.session.id, packed.body.session.id);

  const sessions = await (await fetch(`${origin}/api/sessions`, { headers: auth })).json();
  assert.deepEqual(sessions.sessions.map(session => session.source).sort(), ['large.jsonl.zst', 'rollout.jsonl.zst']);
});
