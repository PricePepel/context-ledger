import assert from 'node:assert/strict';
import { test as nodeTest } from 'node:test';
import { InputError, openStore } from '../../src/store.mjs';
import { damagedZstd, inflate, inflateSync, isZstd, needsDictionary, unsupportedZstd, windowTooLarge, zstdWith } from '../../src/store/zstd.mjs';
import {
  fileOf, frameOf, inflated, sessionLines, sessionText, sessionZst, sessionZstChecksum, skippable, stating, stored, tooLargeFile, windowOf, zstdTest as test,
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
const reservedBit = Buffer.from(stored('x'));
reservedBit[4] |= 0x08;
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
  // Review round 2: a compressed block must hold its two section headers. libzstd's stream
  // decoder took an empty one as an empty block, and its one-pass decoder refused it.
  'an empty compressed block, last in its frame': Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x00, 0x05, 0x00, 0x00]),
  'an empty compressed block before the last block': Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x00, 0x04, 0x00, 0x00, 0x09, 0x00, 0x00, 0x78]),
  'an empty compressed block in a later frame': Buffer.concat([sessionZst, skippable('x'), Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x00, 0x05, 0x00, 0x00])]),
  // Review round 3: a block may not be larger than the frame's window, and a run-length
  // block expands to at least one byte. libzstd's two decoders did not agree on either.
  'a raw block larger than the window of its frame': frameOf([0x00, 0x00], [[0, 1111, Buffer.alloc(1111, 0x20), true]]),
  'a block larger than 128 KiB': frameOf([0x00, 0x60], [[0, 128 * 1024 + 1, Buffer.alloc(128 * 1024 + 1, 0x20), true]]),
  'a run-length block of no bytes': frameOf([0x20, 0x00], [[1, 0, [0x41], true]]),
  'a run-length block of no bytes, in a later frame': Buffer.concat([sessionZst, frameOf([0x20, 0x00], [[1, 0, [0x41], true]])]),
  // Review round 1: these two went through the decompressor only.
  'a skippable frame cut off, after a frame': Buffer.concat([sessionZst, skippable('four').subarray(0, 10)]),
  'a skippable frame cut off, first in the file': skippable('four').subarray(0, 6),
  'the reserved bit of the frame header set': reservedBit,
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

// Frames that ask for more than 128 MiB: windows of 2^28, 2^31 and 2^41 bytes, and
// single-segment frames stating 128 MiB and one byte, and 4 GiB.
const oversized = [windowOf(28), windowOf(31), windowOf(41), stating(128 * 1024 * 1024 + 1), stating(4 * 1024 * 1024 * 1024)];
const windowRefused = error => error instanceof InputError && error.message === windowTooLarge;

test('I4: a frame that asks for a window above 128 MiB is refused, through a file and a request too', async t => {
  assert.equal(windowTooLarge, 'This compressed transcript needs more than 128 MiB of memory to decompress, more than an import allows. Nothing was imported.');
  const store = openStore(':memory:');
  for (const frame of oversized) {
    assert.throws(() => inflateSync(frame), windowRefused);
    await assert.rejects(inflated([frame]), windowRefused);
    await assert.rejects(inflated([...frame].map(byte => Buffer.from([byte]))), windowRefused);
    // After a good frame as well: every frame of a file is checked.
    const path = await fileOf(t, 'long-window.jsonl.zst', Buffer.concat([sessionZst, frame]));
    await assert.rejects(store.importTranscriptFile({ provider: 'codex', path }), windowRefused);
    assert.throws(() => store.importTranscript({ provider: 'codex', source: 'w.zst', zstd: frame.toString('base64') }), windowRefused);
  }
  assert.deepEqual(store.list('', null), []);
  store.close();
  // A window of 128 MiB itself is allowed: an empty frame that names it decompresses to nothing.
  assert.equal(inflateSync(windowOf(27)).length, 0);
  assert.equal((await inflated([windowOf(27)])).length, 0);
  // A single-segment frame stating exactly 128 MiB passes the window check. This one holds
  // no content, so it is damaged, not too large.
  const damagedFrame = error => error instanceof InputError && error.message === damagedZstd;
  assert.throws(() => inflateSync(stating(128 * 1024 * 1024)), damagedFrame);
});

test('I4: a frame that states a content size and ends in an empty block is checked against that size', async () => {
  // Review round 1, found while fixing it: libzstd 1.5.7 checks the stated size when a frame's
  // last block has content, but not when the last block is empty and the size is too large
  // for one pass. The ledger compares the size itself.
  const refused = error => error instanceof InputError && error.message === damagedZstd;
  for (const size of [1, 1000, 200_000, 1024 * 1024]) {
    assert.throws(() => inflateSync(stating(size)), refused, String(size));
    await assert.rejects(inflated([stating(size)]), refused, String(size));
    await assert.rejects(inflated([...stating(size)].map(byte => Buffer.from([byte]))), refused, String(size));
  }
  // The same in the second frame of a file, and the size is right when it is zero.
  assert.throws(() => inflateSync(Buffer.concat([sessionZst, stating(300_000)])), refused);
  await assert.rejects(inflated([Buffer.concat([sessionZst, stating(300_000)])]), refused);
  assert.equal(inflateSync(stating(0)).length, 0);
  assert.equal((await inflated([stating(0)])).length, 0);
  // A text cut after a whole block and closed with an empty last block: the header's size gives it away.
  const whole = stored(sessionText, { blockSize: 100 });
  const closedEarly = Buffer.concat([whole.subarray(0, 9 + 103 * 3), Buffer.from([0x01, 0x00, 0x00])]);
  assert.throws(() => inflateSync(closedEarly), refused);
  await assert.rejects(inflated([closedEarly]), refused);
});

// Review rounds 1 to 3: memory use measured after a refusal cannot show that nothing was
// allocated. A decoder that records what it is given can: this runs on every Node.
nodeTest('I4: the decoder is given one whole frame in one call, and nothing of a frame that is refused', async () => {
  const given = [];
  const spied = zstdWith({
    zstdDecompressSync(frame) {
      given.push(Buffer.from(frame));
      return Buffer.alloc(0);
    },
  });
  const drain = async (chunks, options) => {
    for await (const chunk of spied.inflate((async function* each() { yield* chunks; })(), options)) assert.fail(String(chunk.length));
  };
  const bytewise = frame => [...frame].map(byte => Buffer.from([byte]));
  const withDictionary = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x21, 0x07, 0x01, 0x09, 0x00, 0x00, 0x78]);
  for (const [frame, refused] of [...oversized.map(frame => [frame, windowRefused]), [withDictionary, { message: needsDictionary }]]) {
    assert.throws(() => spied.inflateSync(frame), refused);
    await assert.rejects(drain([frame]), refused);
    await assert.rejects(drain(bytewise(frame)), refused);
    await assert.rejects(drain([frame.subarray(0, 5), frame.subarray(5)]), refused);
  }
  assert.deepEqual(given, []);
  // A frame that is allowed arrives whole, in one call, however the file was cut. Skippable
  // frames around it are not given at all.
  const allowed = windowOf(27);
  const file = Buffer.concat([skippable('note'), allowed, skippable(''), allowed]);
  spied.inflateSync(file);
  await drain([file]);
  await drain(bytewise(file));
  await drain([file.subarray(0, 14), file.subarray(14, 15), file.subarray(15)]);
  assert.equal(given.length, 8);
  for (const frame of given) assert.deepEqual(frame, allowed);
  given.length = 0;
  // A file over the frame limit is refused at the frame after the last one allowed.
  const empties = Buffer.concat(Array(500).fill(stored('')));
  assert.throws(() => spied.inflateSync(empties, { frames: 7 }), /more than 1,000,000 zstd frames/u);
  assert.equal(given.length, 7);
  await assert.rejects(drain([empties], { frames: 7 }), /more than 1,000,000 zstd frames/u);
  assert.equal(given.length, 14);
  given.length = 0;
  // A frame that states more than the room left is refused before the call. One that states
  // nothing is no longer collected once it is larger, as stored, than any frame within the
  // limit could be.
  await assert.rejects(drain(bytewise(stating(11)), { limit: 10 }), { message: tooLargeFile });
  assert.throws(() => spied.inflateSync(stating(11), { limit: 10 }), { message: tooLargeFile });
  const unsized = frameOf([0x00, 0x38], [[0, 100_000, Buffer.alloc(100_000, 0x20), false], [0, 100_000, Buffer.alloc(100_000, 0x20), true]]);
  await assert.rejects(drain([unsized.subarray(0, 150_000), unsized.subarray(150_000)], { limit: 10 }), { message: tooLargeFile });
  assert.deepEqual(given, []);
});

test('I4: a file of more frames than the limit is refused, and empty frames cost no memory', async t => {
  // Review round 2: every frame is a decoder call, whatever it expands to.
  const empty = stored('');
  const many = count => Buffer.concat(Array(count).fill(empty));
  const tooMany = error => error instanceof InputError && error.message === 'This compressed transcript has more than 1,000,000 zstd frames, more than an import reads.';
  assert.equal(inflateSync(many(50), { frames: 50 }).length, 0);
  assert.throws(() => inflateSync(many(51), { frames: 50 }), tooMany);
  assert.equal((await inflated([many(50)], { frames: 50 })).length, 0);
  await assert.rejects(inflated([many(51)], { frames: 50 }), tooMany);
  // Skippable frames count: each is walked. Frames with text among empty ones still give it.
  assert.throws(() => inflateSync(Buffer.concat([many(25), ...Array(26).fill(skippable(''))]), { frames: 50 }), tooMany);
  const mixed = Buffer.concat([many(10), stored('a\n'), many(10), stored('b\n')]);
  assert.equal(text(inflateSync(mixed)), 'a\nb\n');
  assert.equal(text(await inflated([mixed])), 'a\nb\n');
  // Through a file, with the importer's own limit left alone: a thousand empty frames and one transcript.
  const path = await fileOf(t, 'frames.jsonl.zst', Buffer.concat([many(1000), sessionZst]));
  const store = openStore(':memory:');
  assert.equal((await store.importTranscriptFile({ provider: 'codex', path })).messageCount, sessionLines.length);
  store.close();
});

test('I4: skippable frames before, between and after the frames of a file are passed over', async t => {
  const frames = [skippable('first in the file'), sessionZst, skippable('not transcript text'), stored('second frame\n'), skippable(''), skippable('x', 0x5f)];
  const file = Buffer.concat(frames);
  const expected = sessionText + 'second frame\n';
  assert.ok(isZstd(file));
  assert.equal(text(inflateSync(file)), expected);
  assert.equal(text(await inflated([file])), expected);
  assert.equal(text(await inflated([...file].map(byte => Buffer.from([byte])))), expected);
  // Review round 1: a file that starts with a skippable frame is still a compressed file to
  // the importers, by file and by request, and is the session its text is.
  const leading = Buffer.concat([skippable('', 0x5a), sessionZst]);
  const store = openStore(':memory:');
  const path = await fileOf(t, 'leading.jsonl.zst', leading);
  const fromFile = await store.importTranscriptFile({ provider: 'codex', path });
  assert.equal(fromFile.messageCount, sessionLines.length);
  assert.equal(store.importTranscript({ provider: 'codex', source: 'l.zst', zstd: leading.toString('base64') }).id, fromFile.id);
  assert.equal(store.importTranscript({ provider: 'codex', source: 'l.jsonl', transcript: sessionText }).id, fromFile.id);
  assert.equal(store.list('', null).length, 1);
  store.close();
  // Only skippable frames: a compressed file with no text in it.
  assert.equal(inflateSync(skippable('nothing else')).length, 0);
  assert.equal((await inflated([skippable('nothing else')])).length, 0);
});

test('I4: a frame that names a dictionary, or sets the reserved header bit, is refused', async t => {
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
  const reserved = Buffer.from(without);
  reserved[4] |= 0x08;
  const store = openStore(':memory:');
  for (const [frame, message] of [[withDictionary, needsDictionary], [reserved, damagedZstd]]) {
    assert.throws(() => inflateSync(frame), refused(message));
    await assert.rejects(inflated([frame]), refused(message));
    await assert.rejects(inflated([...frame].map(byte => Buffer.from([byte]))), refused(message));
    // Review round 1: through the importers as well.
    const path = await fileOf(t, 'refused.jsonl.zst', frame);
    await assert.rejects(store.importTranscriptFile({ provider: 'codex', path }), refused(message));
    assert.throws(() => store.importTranscript({ provider: 'codex', source: 'r.zst', zstd: frame.toString('base64') }), refused(message));
  }
  assert.deepEqual(store.list('', null), []);
  store.close();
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
  // A module with zstd's other functions but not the one the ledger calls is not used either.
  assert.equal(zstdWith({ zstdDecompress() {} }).supported, false);
  assert.match(unsupportedZstd, new RegExp(`and this is Node ${process.versions.node.replaceAll('.', '\\.')}\\. Nothing was imported\\.$`, 'u'));
});
