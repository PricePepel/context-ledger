import assert from 'node:assert/strict';
import { test as nodeTest } from 'node:test';
import { InputError, openStore } from '../../src/store.mjs';
import { damagedZstd, inflate, inflateSync, isZstd, needsDictionary, unsupportedZstd, windowTooLarge, zstdWith } from '../../src/store/zstd.mjs';
import {
  fileOf, inflated, sessionText, sessionZst, sessionZstChecksum, stored, tooLargeFile, windowOf, zstdTest as test,
} from '../helpers/zstd-fixtures.mjs';

// Card I4: the zstd decompressor of src/store/zstd.mjs: frames, chunking, damaged files and
// what an older Node answers. Synthetic text only. Imports are tested in import-zstd.test.mjs.
const text = bytes => Buffer.from(bytes).toString('utf8');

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
