import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as nodeTest } from 'node:test';
import { InputError, openStore } from '../../src/store.mjs';
import { maxInflatedRequestBytes, transcriptText } from '../../src/store/transcript.mjs';
import { damagedZstd, inflate, inflateSync, isZstd, needsDictionary, unsupportedZstd, windowTooLarge, zstdSupported, zstdWith } from '../../src/store/zstd.mjs';
import { bearer, ledgerToken } from '../helpers/ledger-auth.mjs';
import { codexLine, repeated, sessionLines, sessionText, sessionZst, sessionZstChecksum, stored, windowOf } from '../helpers/zstd-fixtures.mjs';

// Card I4: zstd-compressed transcripts (Codex's .jsonl.zst). Synthetic transcripts only.
//
// Node has a zstd decoder from 22.15.0. On an older Node the tests that decompress are
// skipped, and the tests at the end of this file check the refusal instead.
const needsZstd = { skip: !zstdSupported && 'node:zlib has no zstd before Node 22.15' };
const test = (name, run) => nodeTest(name, needsZstd, run);
const claudeLine = (role, text) => JSON.stringify({ type: role, message: { role, content: text } });
const text = bytes => Buffer.from(bytes).toString('utf8');
const tooLargeFile = 'This compressed transcript expands to more than 4 GiB, more than an import reads.';

async function folder(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ledger-i4-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function fileOf(t, name, bytes) {
  const path = join(await folder(t), name);
  await writeFile(path, bytes);
  return path;
}

/** Everything inflate() yields for these chunks, as one buffer. */
async function inflated(chunks, options) {
  const out = [];
  for await (const chunk of inflate((async function* each() { yield* chunks; })(), options)) out.push(Buffer.from(chunk));
  return Buffer.concat(out);
}

test('I4: the fixtures are zstd frames of the synthetic session, compressed blocks and raw blocks alike', () => {
  for (const frame of [sessionZst, sessionZstChecksum, stored(sessionText), stored(sessionText, { blockSize: 7 })]) {
    assert.ok(isZstd(frame));
    assert.equal(text(inflateSync(frame)), sessionText);
  }
  // The library's frames hold compressed blocks: they are far smaller than the text.
  assert.ok(sessionZst.length < sessionText.length / 2);
  assert.equal(text(inflateSync(stored(''))), '');
  assert.equal(isZstd(Buffer.from(sessionText)), false);
  assert.equal(isZstd(sessionZst.subarray(0, 3)), false);
});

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

test('I4: the decompressor gives the same bytes however the file is cut into chunks', async () => {
  for (const frame of [sessionZst, sessionZstChecksum, stored(sessionText, { blockSize: 33 })]) {
    assert.equal(text(await inflated([frame])), sessionText);
    assert.equal(text(await inflated([...frame].map(byte => Buffer.from([byte])))), sessionText);
    assert.equal(text(await inflated([frame.subarray(0, 5), Buffer.alloc(0), frame.subarray(5, 301), frame.subarray(301)])), sessionText);
  }
  // Two frames one after the other are one file: both texts, in order.
  const two = Buffer.concat([sessionZst, stored('second frame\n')]);
  assert.equal(text(await inflated([two])), sessionText + 'second frame\n');
  assert.equal(text(inflateSync(two)), sessionText + 'second frame\n');
  assert.equal(text(await inflated([...two].map(byte => Buffer.from([byte])))), sessionText + 'second frame\n');
});

// Frames that cannot be decompressed to their end.
const rawFrame = stored(sessionText, { blockSize: 100 });
const reservedBlock = Buffer.from(rawFrame);
reservedBlock[9] |= 0x06; // the first block's type becomes 3, which is reserved
const longerThanStated = Buffer.from(rawFrame);
longerThanStated.writeUInt32LE(sessionText.length - 1, 5); // one byte more than the header says
const shorterThanStated = Buffer.from(rawFrame);
shorterThanStated.writeUInt32LE(sessionText.length + 1, 5); // one byte fewer than the header says
const badChecksum = Buffer.from(sessionZstChecksum);
badChecksum[badChecksum.length - 1] ^= 0xff;
const damaged = {
  'the magic number alone': sessionZst.subarray(0, 4),
  'cut inside the frame header': sessionZst.subarray(0, 6),
  'cut inside a compressed block': sessionZst.subarray(0, 200),
  'cut one byte before the end': sessionZst.subarray(0, sessionZst.length - 1),
  'cut between two blocks, before the last one': rawFrame.subarray(0, 9 + 103 * 2),
  'a block of a reserved type': reservedBlock,
  'more content than the header states': longerThanStated,
  'less content than the header states': shorterThanStated,
  'a checksum that does not match': badChecksum,
  'a checksum cut off': sessionZstChecksum.subarray(0, sessionZstChecksum.length - 2),
  'bytes after the frame that are not a frame': Buffer.concat([sessionZst, Buffer.from('{"type":"x"}\n')]),
  'a second frame cut off': Buffer.concat([sessionZst, sessionZst.subarray(0, 40)]),
};

for (const [name, bytes] of Object.entries(damaged)) {
  test(`I4: a damaged compressed transcript is refused and nothing is stored (${name})`, async t => {
    const path = await fileOf(t, 'damaged.jsonl.zst', bytes);
    const store = openStore(':memory:');
    const refused = error => error instanceof InputError && error.message === damagedZstd;
    await assert.rejects(store.importTranscriptFile({ provider: 'codex', path }), refused);
    assert.throws(() => store.importTranscript({ provider: 'codex', source: 'damaged.jsonl.zst', zstd: Buffer.from(bytes).toString('base64') }), refused);
    assert.throws(() => inflateSync(bytes), refused);
    await assert.rejects(inflated([...bytes].map(byte => Buffer.from([byte]))), refused);
    assert.deepEqual(store.list('', null), []);
    store.close();
  });
}

test('I4: the fixed sentence for a damaged file says what happened and names no file', () => {
  assert.equal(damagedZstd, 'This transcript is zstd-compressed and cannot be decompressed: the file is damaged or cut off. Nothing was imported.');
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

test('I4: a frame that asks for a window above 128 MiB is refused before the window is allocated', async t => {
  assert.equal(windowTooLarge, 'This compressed transcript needs more than 128 MiB of memory to decompress, more than an import allows. Nothing was imported.');
  const refused = error => error instanceof InputError && error.message === windowTooLarge;
  for (const windowLog of [28, 31, 41]) {
    const before = process.memoryUsage().arrayBuffers;
    assert.throws(() => inflateSync(windowOf(windowLog)), refused);
    await assert.rejects(inflated([windowOf(windowLog)]), refused);
    assert.ok(process.memoryUsage().arrayBuffers - before < 64 * 1024 * 1024, 'no window was allocated');
  }
  // A single-segment frame's window is its stated content size.
  const single = Buffer.from(stored('x'));
  single.writeUInt32LE(0xffffffff, 5);
  assert.throws(() => inflateSync(single), refused);
  await assert.rejects(inflated([single]), refused);
  // A window of 128 MiB itself is allowed: an empty frame that names it decompresses to nothing.
  assert.equal(inflateSync(windowOf(27)).length, 0);
  assert.equal((await inflated([windowOf(27)])).length, 0);
  // Through a file and a request, with nothing stored.
  const path = await fileOf(t, 'long-window.jsonl.zst', Buffer.concat([sessionZst, windowOf(28)]));
  const store = openStore(':memory:');
  await assert.rejects(store.importTranscriptFile({ provider: 'codex', path }), refused);
  assert.throws(() => store.importTranscript({ provider: 'codex', source: 'w.zst', zstd: windowOf(28).toString('base64') }), refused);
  assert.deepEqual(store.list('', null), []);
  store.close();
});

test('I4: a request holds the transcript as text or as zstd bytes, and says what is wrong otherwise', () => {
  const store = openStore(':memory:');
  const zstd = sessionZst.toString('base64');
  const cases = [
    [{ transcript: sessionText, zstd }, 'Send the transcript as text or as zstd bytes, not both.'],
    [{ zstd: 7 }, 'A compressed transcript must be sent as base64.'],
    [{ zstd: zstd.slice(0, -1) + '*' }, 'A compressed transcript must be sent as base64.'],
    [{ zstd: ' ' + zstd }, 'A compressed transcript must be sent as base64.'],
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

  const sessions = await (await fetch(`${origin}/api/sessions`, { headers: auth })).json();
  assert.equal(sessions.sessions.length, 1);
});

// A skippable frame: one of sixteen magic numbers, a four-byte size, and that many bytes.
const skippable = (content, magicLow = 0x50) => {
  const frame = Buffer.concat([Buffer.from([magicLow, 0x2a, 0x4d, 0x18, 0, 0, 0, 0]), Buffer.from(content)]);
  frame.writeUInt32LE(Buffer.byteLength(content), 4);
  return frame;
};

test('I4: skippable frames between the frames of a file are passed over', async () => {
  const frames = [sessionZst, skippable('not transcript text'), stored('second frame\n'), skippable(''), skippable('x', 0x5f)];
  const file = Buffer.concat(frames);
  const expected = sessionText + 'second frame\n';
  assert.equal(text(inflateSync(file)), expected);
  assert.equal(text(await inflated([file])), expected);
  assert.equal(text(await inflated([...file].map(byte => Buffer.from([byte])))), expected);
  // Cut inside a skippable frame, the file is cut off like any other.
  const refused = error => error instanceof InputError && error.message === damagedZstd;
  const cut = Buffer.concat([sessionZst, skippable('four').subarray(0, 10)]);
  assert.throws(() => inflateSync(cut), refused);
  await assert.rejects(inflated([cut]), refused);
});

test('I4: a frame that names a dictionary, or sets the reserved header bit, is refused', async () => {
  assert.equal(needsDictionary, 'This compressed transcript was made with a zstd dictionary, which the ledger does not have. Nothing was imported.');
  const refused = message => error => error instanceof InputError && error.message === message;
  // Single-segment, a one-byte dictionary ID of 7, a one-byte content size of 1, one raw block.
  const withDictionary = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x21, 0x07, 0x01, 0x09, 0x00, 0x00, 0x78]);
  // The same frame without a dictionary decompresses, so the dictionary is what is refused.
  const without = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x01, 0x09, 0x00, 0x00, 0x78]);
  assert.equal(text(inflateSync(without)), 'x');
  // A dictionary ID field that says zero means no dictionary.
  const zeroDictionary = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x21, 0x00, 0x01, 0x09, 0x00, 0x00, 0x78]);
  assert.equal(text(inflateSync(zeroDictionary)), 'x');
  const reservedBit = Buffer.from(without);
  reservedBit[4] |= 0x08;
  for (const [frame, message] of [[withDictionary, needsDictionary], [reservedBit, damagedZstd]]) {
    assert.throws(() => inflateSync(frame), refused(message));
    await assert.rejects(inflated([frame]), refused(message));
    await assert.rejects(inflated([...frame].map(byte => Buffer.from([byte]))), refused(message));
  }
});

test('I4: an error while the file is read is passed on as it is, not reported as damage', async () => {
  const failure = new Error('synthetic read error');
  const failing = at => (async function* chunks() {
    yield sessionZst.subarray(0, at);
    throw failure;
  })();
  for (const at of [2, 4, 200]) {
    const seen = [];
    const reading = (async () => { for await (const chunk of inflate(failing(at))) seen.push(chunk); })();
    await assert.rejects(reading, error => error === failure);
  }
});

test('I4: a reader that stops early ends the stream of chunks it was given', async () => {
  let ended = false;
  const chunks = (async function* each() {
    try {
      for (const byte of sessionZst) yield Buffer.from([byte]);
    } finally {
      ended = true;
    }
  })();
  await assert.rejects((async () => {
    for await (const chunk of inflate(chunks, { limit: 10 })) assert.ok(chunk.length <= 10);
  })(), { message: tooLargeFile });
  assert.equal(ended, true);
});

// These run on every Node: what a Node without zstd answers.
nodeTest('I4: without a zstd decoder a compressed transcript is refused with the Node version needed', async () => {
  const old = zstdWith({}, '22.14.0');
  assert.equal(old.supported, false);
  const message = 'This transcript is zstd-compressed, as Codex keeps finished sessions. Reading it needs Node 22.15 or later, '
    + 'and this is Node 22.14.0. Nothing was imported.';
  const refused = error => error instanceof InputError && error.message === message;
  assert.throws(() => old.inflateSync(sessionZst), refused);
  await assert.rejects((async () => { for await (const chunk of old.inflate((async function* each() { yield sessionZst; })())) assert.fail(String(chunk.length)); })(), refused);
  // A module with only half of the interface is not used either.
  assert.equal(zstdWith({ createZstdDecompress() {} }).supported, false);
  assert.match(unsupportedZstd, new RegExp(`and this is Node ${process.versions.node.replaceAll('.', '\\.')}\\. Nothing was imported\\.$`, 'u'));
});

nodeTest('I4: on a Node without zstd, a compressed file is refused, plain files import as before, and nothing is stored',
  { skip: zstdSupported && 'this Node has zstd' }, async t => {
    const directory = await folder(t);
    const packed = join(directory, 'rollout.jsonl.zst');
    const plain = join(directory, 'rollout.jsonl');
    await writeFile(packed, sessionZst);
    await writeFile(plain, sessionText);
    const store = openStore(':memory:');
    const refused = error => error instanceof InputError && error.message === unsupportedZstd;
    await assert.rejects(store.importTranscriptFile({ provider: 'codex', path: packed }), refused);
    assert.throws(() => store.importTranscript({ provider: 'codex', source: 'rollout.jsonl.zst', zstd: sessionZst.toString('base64') }), refused);
    assert.deepEqual(store.list('', null), []);
    assert.equal((await store.importTranscriptFile({ provider: 'codex', path: plain })).messageCount, sessionLines.length);
    store.close();
    const database = join(directory, 'ledger.sqlite');
    const viaCli = await cli(['import', '--provider', 'codex', packed], { CONTEXT_LEDGER_DB: database, PORT: '1' });
    assert.equal(viaCli.code, 1);
    assert.equal(viaCli.stdout, '');
    assert.deepEqual(ownLines(viaCli.stderr), [unsupportedZstd]);
  });
