import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { InputError } from '../../src/store.mjs';
import { inflate, inflateSync } from '../../src/store/zstd.mjs';
import { frameOf, sessionText, sessionZst, sessionZstChecksum, skippable, stored } from '../helpers/zstd-fixtures.mjs';

// Card I4, review round 3: what a compressed file decompresses to, or the sentence it is
// refused with, depends only on its bytes. It is the same for the bytes held whole (a
// request) and read as a stream (a file), however the stream is cut into chunks. libzstd's
// one-pass and streamed decoders disagree on some malformed frames, and which one ran used
// to depend on the chunks. Synthetic bytes only.

const hashOf = bytes => createHash('sha256').update(bytes).digest('hex');

/** What happened to a file held whole: the hash of the decompressed bytes, or the sentence of the refusal. */
function wholeOutcome(file, options) {
  try {
    return 'ok ' + hashOf(inflateSync(file, options));
  } catch (error) {
    assert.ok(error instanceof InputError, `not an InputError: ${error?.stack}`);
    return 'refused: ' + error.message;
  }
}

/**
 * What happened to a file read as a stream: the same, and for a refusal also how much text
 * was handed on before it and its hash (review round 6: a reader may act on that text).
 */
async function streamOutcome(chunks, options) {
  const out = [];
  try {
    for await (const chunk of inflate((async function* each() { yield* chunks; })(), options)) out.push(Buffer.from(chunk));
    return { result: 'ok ' + hashOf(Buffer.concat(out)), before: '' };
  } catch (error) {
    assert.ok(error instanceof InputError, `not an InputError: ${error?.stack}`);
    const text = Buffer.concat(out);
    return { result: 'refused: ' + error.message, before: `${text.length} bytes ${hashOf(text)}` };
  }
}

/** A small, repeatable random number generator (mulberry32): the same frames on every run. */
function random(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return { below: count => Math.floor(next() * count), chance: share => next() < share };
}

/**
 * The file one byte at a time (a long file in pieces of one to eight bytes), and cut in two
 * and in three at places the generator picks.
 */
function chunkings(file, rng) {
  const cut = () => rng.below(file.length + 1);
  const small = [];
  for (let at = 0; at < file.length;) {
    const size = file.length <= 1500 ? 1 : 1 + rng.below(8);
    small.push(file.subarray(at, at + size));
    at += size;
  }
  const ways = [small];
  for (let index = 0; index < 4; index += 1) {
    const [a, b] = [cut(), cut()].sort((x, y) => x - y);
    ways.push([file.subarray(0, a), file.subarray(a)], [file.subarray(0, a), file.subarray(a, b), file.subarray(b)]);
  }
  return ways;
}

async function sameHoweverCut(file, rng, name, options) {
  const whole = wholeOutcome(file, options);
  const asOneChunk = await streamOutcome([file], options);
  assert.equal(asOneChunk.result, whole, `${name}, as a stream`);
  for (const chunks of chunkings(file, rng)) {
    assert.deepEqual(await streamOutcome(chunks, options), asOneChunk, `${name}, cut into ${chunks.length} chunks`);
  }
  return whole;
}

test('I4 review: the frames the reviews named decompress, or are refused, the same however they are cut', async () => {
  const rng = random(3);
  const named = {
    'a raw block larger than its window': frameOf([0x00, 0x00], [[0, 1111, Buffer.alloc(1111, 0x20), true]]),
    'an empty compressed block': frameOf([0x00, 0x00], [[2, 0, [], true]]),
    'a stated size with an empty last block': frameOf([0xa0, 0x40, 0x0d, 0x03, 0x00], [[0, 0, [], true]]),
    'a frame followed by bytes that are not a frame': Buffer.concat([sessionZst, Buffer.from('abcd')]),
  };
  for (const [name, file] of Object.entries(named)) {
    assert.match(await sameHoweverCut(file, rng, name), /^refused: /u, name);
  }
  const good = {
    'the library frame': sessionZst,
    'the library frame with a checksum': sessionZstChecksum,
    'raw blocks of seven bytes': stored(sessionText, { blockSize: 7 }),
    'three frames and skippable frames': Buffer.concat([skippable('a'), sessionZst, skippable(''), stored('x\n'), sessionZstChecksum]),
    // Review rounds 3 and 4: a run-length block of no bytes is allowed, and reads the same however it arrives.
    'a run-length block of no bytes, stated size zero': frameOf([0x20, 0x00], [[1, 0, [0x41], true]]),
    'the same after a skippable frame and a transcript': Buffer.concat([skippable('x'.repeat(40)), sessionZst, frameOf([0x20, 0x00], [[1, 0, [0x41], true]])]),
  };
  for (const [name, file] of Object.entries(good)) assert.match(await sameHoweverCut(file, rng, name), /^ok /u, name);
});

test('I4 review: when a file is wrong in two ways, the one that comes first in its bytes is reported, however it is cut', async () => {
  // Review round 5: a file over the limit as stored whose fifth byte has the reserved bit set
  // was "too large" held whole and "damaged" cut after that byte.
  const rng = random(5);
  const reservedBit = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x08, 0x00, 0x00, 0x00]);
  assert.match(await sameHoweverCut(reservedBit, rng, 'reserved bit, then too long', { limit: 7 }), /^refused: .*damaged or cut off/u);
  // The limit comes first when the fault is past it.
  assert.match(await sameHoweverCut(reservedBit, rng, 'too long before the reserved bit', { limit: 4 }), /^refused: .*over 256 MiB/u);
  // Too many frames, too long as stored, a window too large and stray bytes, in each order.
  const empty = stored('');
  const cases = [
    [Buffer.concat([empty, empty, empty, Buffer.from('stray')]), { frames: 2 }, /more than 1,000,000 zstd frames/u],
    [Buffer.concat([empty, empty, empty, Buffer.from('stray')]), { frames: 3 }, /damaged or cut off/u],
    [Buffer.concat([empty, empty, empty, Buffer.from('stray')]), { frames: 5, limit: 30 }, /over 256 MiB/u],
    [Buffer.concat([empty, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xf8]), empty]), { limit: 17 }, /over 256 MiB/u],
    [Buffer.concat([empty, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xf8]), empty]), { limit: 18 }, /more than 128 MiB of memory/u],
    // What a frame expands to is known at its last byte: before the stray bytes after it.
    [Buffer.concat([stored('abcdefgh'), Buffer.from('stray')]), { limit: 21, frames: 9 }, /over 256 MiB/u],
    [Buffer.concat([frameOf([0x00, 0x00], [[1, 500, [0x61], true]]), Buffer.from('stray')]), { limit: 499 }, /over 256 MiB/u],
    [Buffer.concat([frameOf([0x00, 0x00], [[1, 500, [0x61], true]]), Buffer.from('stray')]), { limit: 500 }, /damaged or cut off/u],
  ];
  for (const [index, [file, options, expected]] of cases.entries()) {
    assert.match(await sameHoweverCut(file, rng, `case ${index}`, options), expected, `case ${index}`);
  }
});

test('I4 review: the fields of a frame header are checked one at a time, in their order', async () => {
  // Review round 6. Byte 6 asks for a 256 MiB window and byte 7 names dictionary 1.
  const rng = random(6);
  const windowThenDictionary = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x01, 0x90, 0x01, 0x01, 0x00, 0x00]);
  assert.match(await sameHoweverCut(windowThenDictionary, rng, 'window before dictionary'), /more than 128 MiB of memory/u);
  // The window is known at byte 6, so a limit of 6 stored bytes does not hide it; 5 does.
  assert.match(await sameHoweverCut(windowThenDictionary, rng, 'window at the limit', { limit: 6 }), /more than 128 MiB of memory/u);
  assert.match(await sameHoweverCut(windowThenDictionary, rng, 'limit before the window', { limit: 5 }), /over 256 MiB/u);
  // A small window, then the dictionary, then a content size over the limit: the dictionary comes first.
  const dictionaryThenSize = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x41, 0x00, 0x07, 0xff, 0xff, 0x01, 0x00, 0x00]);
  assert.match(await sameHoweverCut(dictionaryThenSize, rng, 'dictionary before size', { limit: 100 }), /zstd dictionary/u);
  // A frame that states 100 bytes at byte 6 and has a reserved block type at byte 9 is too
  // large under a limit of 20: the size is refused at the header, also when the file ends there.
  const sizeThenBlock = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x64, 0x07, 0x00, 0x00]);
  assert.match(await sameHoweverCut(sizeThenBlock, rng, 'size before block', { limit: 20 }), /over 256 MiB/u);
  assert.match(await sameHoweverCut(sizeThenBlock.subarray(0, 6), rng, 'ending at the size', { limit: 20 }), /over 256 MiB/u);
  assert.match(await sameHoweverCut(sizeThenBlock.subarray(0, 5), rng, 'ending before the size', { limit: 20 }), /damaged or cut off/u);
  // With room for what it states, the block is the fault.
  assert.match(await sameHoweverCut(sizeThenBlock, rng, 'block', { limit: 100 }), /damaged or cut off/u);
});

test('I4 review: the text of a frame is handed on before the bytes after it are read', async () => {
  // Review round 6: a frame of "x" and then four bytes that are no frame gave nothing in one
  // chunk and "x" when cut at the frame's end. A reader may act on the text it is given.
  const rng = random(66);
  const file = Buffer.concat([stored('x'), Buffer.alloc(4)]);
  const expected = { result: 'refused: This transcript is zstd-compressed and cannot be decompressed: the file is damaged or cut off. Nothing was imported.', before: `1 bytes ${hashOf(Buffer.from('x'))}` };
  assert.deepEqual(await streamOutcome([file]), expected);
  assert.deepEqual(await streamOutcome([file.subarray(0, 13), file.subarray(13)]), expected);
  for (const chunks of chunkings(file, rng)) assert.deepEqual(await streamOutcome(chunks), expected);
  // A reader that stops at the first text never causes the bytes after that frame to be read.
  for (const chunks of [[file], [...file].map(byte => Buffer.from([byte]))]) {
    const texts = [];
    for await (const chunk of inflate((async function* each() { yield* chunks; })())) {
      texts.push(chunk.toString());
      break;
    }
    assert.deepEqual(texts, ['x']);
  }
});

/**
 * A frame of one to five blocks from the generator, well formed or not, with the bytes it
 * should decompress to when it is well formed (raw and run-length blocks within the window,
 * a last block, a true stated size, no checksum), else null.
 */
function generated(rng) {
  // Half of the frames are built to be well formed; the rest take every wrong turn on offer.
  const wild = rng.chance(0.5);
  const windowLog = 10 + rng.below(8);
  const single = rng.chance(0.4);
  const blocks = [];
  const expected = [];
  let wellFormed = true;
  const count = 1 + rng.below(5);
  for (let index = 0; index < count; index += 1) {
    const kind = wild ? rng.below(20) : rng.below(15);
    // Mostly small sizes; now and then nothing, or more than a small window holds.
    const size = wild && rng.chance(0.15) ? 0 : wild && rng.chance(0.1) ? 1000 + rng.below(3000) : 1 + rng.below(300);
    const last = index === count - 1 ? !(wild && rng.chance(0.08)) : wild && rng.chance(0.04);
    const filler = Buffer.alloc(size, 0x61 + rng.below(26));
    if (kind < 10) {
      blocks.push([0, size, filler, last]);
      expected.push(filler);
    } else if (kind < 15) {
      blocks.push([1, size, [filler[0] ?? 0x61], last]);
      expected.push(filler);
    } else if (kind < 19) {
      // A compressed block of made-up content: not a block any encoder wrote.
      blocks.push([2, size, filler, last]);
      wellFormed = false;
    } else {
      blocks.push([3, size, filler, last]);
      wellFormed = false;
    }
    if (last !== (index === count - 1)) wellFormed = false;
  }
  const text = Buffer.concat(expected);
  const stated = wild && rng.chance(0.2) ? text.length + 1 + rng.below(3) : text.length;
  const window = single ? stated : 2 ** windowLog;
  if (stated !== text.length || blocks.some(([, size]) => size > Math.min(window, 128 * 1024))) wellFormed = false;
  const checksum = wild && rng.chance(0.1);
  if (checksum) wellFormed = false;
  const size = Buffer.alloc(4);
  size.writeUInt32LE(stated);
  const flags = checksum ? 0x04 : 0x00;
  const header = single ? [0xa0 | flags, ...size] : rng.chance(0.5) ? [0x80 | flags, (windowLog - 10) << 3, ...size] : [flags, (windowLog - 10) << 3];
  // Without a stated size nothing says the text is short, so only the blocks decide.
  if (header.length === 2 && !checksum && blocks.every(([type, blockSize], index) => type < 2 && blockSize <= Math.min(window, 128 * 1024)
      && (index === count - 1) === blocks[index][3])) wellFormed = true;
  const frame = Buffer.concat([frameOf(header, blocks), checksum ? Buffer.from([1, 2, 3, 4]) : Buffer.alloc(0)]);
  return { frame, text: wellFormed ? text : null };
}

test('I4 review: 400 generated files, well formed and not, give the same result whole and however they are cut', async () => {
  const rng = random(20261212);
  const limited = new Set();
  let ok = 0;
  let refused = 0;
  for (let index = 0; index < 400; index += 1) {
    // One to three frames; now and then a skippable frame or stray bytes among them.
    const parts = [];
    let text = [];
    for (let frames = 1 + rng.below(3); frames > 0; frames -= 1) {
      if (rng.chance(0.1)) parts.push(skippable('s'.repeat(rng.below(9))));
      if (rng.chance(0.02)) {
        parts.push(Buffer.from('stray'));
        text = null;
      }
      const made = generated(rng);
      parts.push(made.frame);
      text = text === null || made.text === null ? null : [...text, made.text];
    }
    const file = Buffer.concat(parts);
    const result = await sameHoweverCut(file, rng, `file ${index}`);
    // A well-formed file decompresses to the bytes its blocks were built from.
    if (text !== null) assert.equal(result, 'ok ' + createHash('sha256').update(Buffer.concat(text)).digest('hex'), `file ${index}`);
    // Review round 5: the same holds with limits in play, which add refusals of their own:
    // a limit on bytes near the file's size, and on frames near its count.
    const tight = { limit: 1 + rng.below(2 * file.length), frames: 1 + rng.below(4) };
    limited.add((await sameHoweverCut(file, rng, `file ${index} with limits`, tight)).slice(0, 40));
    if (result.startsWith('ok ')) ok += 1;
    else refused += 1;
  }
  // The generator makes plenty of both kinds, and the limits bring every kind of refusal.
  assert.ok(ok >= 60 && refused >= 150, `${ok} decompressed, ${refused} refused`);
  for (const start of ['ok ', 'refused: This transcript is zstd-compressed and c', 'refused: This compressed transcript is ov', 'refused: This compressed transcript has ']) {
    assert.ok([...limited].some(result => result.startsWith(start.slice(0, 40))), `no file with limits gave: ${start}`);
  }
});
