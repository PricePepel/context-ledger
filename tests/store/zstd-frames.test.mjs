import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InputError, openStore } from '../../src/store.mjs';
import { damagedZstd, inflateSync, isZstd, needsDictionary, windowTooLarge, zstdWith } from '../../src/store/zstd.mjs';
import {
  fileOf, frameOf, inflated, sessionLines, sessionText, sessionZst, sessionZstChecksum, skippable, stating, stored, tooLargeFile, windowOf,
} from '../helpers/zstd-fixtures.mjs';

// Card I4: the zstd decompressor of src/store/zstd.mjs: frames, chunking and damaged
// files. Synthetic text only. Imports are tested in import-zstd.test.mjs.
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
  // Review round 3: a block may not be larger than the frame's window. libzstd's two
  // decoders did not agree on it.
  'a raw block larger than the window of its frame': frameOf([0x00, 0x00], [[0, 1111, Buffer.alloc(1111, 0x20), true]]),
  'a block larger than 128 KiB': frameOf([0x00, 0x60], [[0, 128 * 1024 + 1, Buffer.alloc(128 * 1024 + 1, 0x20), true]]),
  'a run-length block cut before its one byte': frameOf([0x00, 0x00], [[1, 5, [], true]]),
  // Review round 8: a compressed block holds a literals section and then a sequences
  // section, which has at least its count. fzstd reads a missing count as none.
  'a compressed block with no sequences section': frameOf([0x00, 0x00], [[2, 1, [0x00], true]]),
  'the same after a transcript': Buffer.concat([sessionZst, frameOf([0x00, 0x00], [[2, 1, [0x00], true]])]),
  'a byte after a count of no sequences': frameOf([0x00, 0x00], [[2, 3, [0x00, 0x00, 0x99], true]]),
  'literals longer than their block': frameOf([0x00, 0x00], [[2, 2, [0x28, 0x61], true]]),
  'literals that state more than a block holds': frameOf([0x00, 0x00], [[2, 4, [0x0d, 0x80, 0x61, 0x00], true]]),
  'sequences with reserved mode bits': frameOf([0x00, 0x00], [[2, 4, [0x00, 0x01, 0x01, 0x00], true]]),
  'sequences with no bit stream': frameOf([0x00, 0x00], [[2, 3, [0x00, 0x01, 0x00], true]]),
  'sequences whose three tables do not fit the block': frameOf([0x00, 0x00], [[2, 4, [0x00, 0x01, 0x54, 0x01], true]]),
  'sequences with their tables and no bit stream': frameOf([0x00, 0x00], [[2, 6, [0x00, 0x01, 0x54, 0x00, 0x02, 0x01], true]]),
  'a literals header cut by the end of its block': frameOf([0x00, 0x00], [[2, 2, [0x0e, 0x00], true]]),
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
// allocated. A decoder that records what it is given can.
test('I4: the decoder is given one whole frame in one call, and nothing of a frame that is refused', async () => {
  const given = [];
  const spied = zstdWith(frame => {
    given.push(Buffer.from(frame));
    return Buffer.alloc(0);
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
  // A frame that states more than the room left is refused before the call: sixteen bytes
  // as stored, well within a limit of 100, stating 1,000.
  await assert.rejects(drain(bytewise(stating(1000)), { limit: 100 }), { message: tooLargeFile });
  assert.throws(() => spied.inflateSync(stating(1000), { limit: 100 }), { message: tooLargeFile });
  // A file over the limit as stored is refused as it is read, before its frame is complete.
  const unsized = frameOf([0x00, 0x38], [[0, 100_000, Buffer.alloc(100_000, 0x20), false], [0, 100_000, Buffer.alloc(100_000, 0x20), true]]);
  await assert.rejects(drain([unsized.subarray(0, 150_000), unsized.subarray(150_000)], { limit: 150_000 }), { message: tooLargeFile });
  assert.throws(() => spied.inflateSync(unsized, { limit: 150_000 }), { message: tooLargeFile });
  assert.deepEqual(given, []);
});

test('I4: a run-length block that repeats its byte no times is a block of nothing, not damage', async t => {
  // Review round 4: the format allows it (RFC 8878, 3.1.1.2.2), and the decoder takes it,
  // in a frame with a window and in one that states a content size of zero.
  const windowed = frameOf([0x00, 0x00], [[1, 0, [0x41], true]]);
  const stated = frameOf([0x20, 0x00], [[1, 0, [0x41], true]]);
  const among = frameOf([0x00, 0x00], [[0, 2, 'a\n', false], [1, 0, [0x41], false], [1, 3, [0x62], false], [0, 1, '\n', true]]);
  for (const [frame, expected] of [[windowed, ''], [stated, ''], [among, 'a\nbbb\n']]) {
    assert.equal(text(inflateSync(frame)), expected);
    assert.equal(text(await inflated([frame])), expected);
    assert.equal(text(await inflated([...frame].map(byte => Buffer.from([byte])))), expected);
  }
  // After a transcript it changes nothing: the file imports, by file and by request.
  const file = Buffer.concat([sessionZst, windowed, stated]);
  const store = openStore(':memory:');
  const path = await fileOf(t, 'rle.jsonl.zst', file);
  const fromFile = await store.importTranscriptFile({ provider: 'codex', path });
  assert.equal(fromFile.messageCount, sessionLines.length);
  assert.equal(store.importTranscript({ provider: 'codex', source: 'rle.zst', zstd: file.toString('base64') }).id, fromFile.id);
  store.close();
});

test('I4: a compressed block made by hand, with its two sections in order, decompresses', async () => {
  // Review round 8: the frame check reads a compressed block's section headers, and must
  // not refuse a block that is right. Raw literals and no sequences; run-length literals and
  // no sequences; and the library's own blocks, which have Huffman literals and sequences.
  const raw = frameOf([0x00, 0x00], [[2, 5, [0x18, 0x61, 0x62, 0x63, 0x00], true]]);
  const repeated5 = frameOf([0x00, 0x00], [[2, 3, [0x29, 0x7a, 0x00], true]]);
  const twelveBit = frameOf([0x00, 0x00], [[2, 43, [0x84, 0x02, ...Buffer.alloc(40, 0x71), 0x00], true]]);
  for (const [frame, expected] of [[raw, 'abc'], [repeated5, 'zzzzz'], [twelveBit, 'q'.repeat(40)], [sessionZst, sessionText], [sessionZstChecksum, sessionText]]) {
    assert.equal(text(inflateSync(frame)), expected);
    assert.equal(text(await inflated([...frame].map(byte => Buffer.from([byte])))), expected);
  }
});

test('I4: a file with no frame in it is not a compressed file', async () => {
  // Review round 7: nothing at all is damage, like a file cut before its first byte.
  const refused = error => error instanceof InputError && error.message === damagedZstd;
  assert.throws(() => inflateSync(Buffer.alloc(0)), refused);
  await assert.rejects(inflated([]), refused);
  await assert.rejects(inflated([Buffer.alloc(0), Buffer.alloc(0)]), refused);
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
