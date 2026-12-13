import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { InputError } from '../../src/store.mjs';
import { inflateSync } from '../../src/store/zstd.mjs';
import { frameOf, inflated, sessionText, sessionZst, sessionZstChecksum, skippable, stored, zstdTest as test } from '../helpers/zstd-fixtures.mjs';

// Card I4, review round 3: what a compressed file decompresses to, or the sentence it is
// refused with, depends only on its bytes. It is the same for the bytes held whole (a
// request) and read as a stream (a file), however the stream is cut into chunks. libzstd's
// one-pass and streamed decoders disagree on some malformed frames, and which one ran used
// to depend on the chunks. Synthetic bytes only.

/** What happened: the hash of the decompressed bytes, or the sentence of the refusal. */
async function outcome(run) {
  try {
    return 'ok ' + createHash('sha256').update(await run()).digest('hex');
  } catch (error) {
    assert.ok(error instanceof InputError, `not an InputError: ${error?.stack}`);
    return 'refused: ' + error.message;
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

/** The file whole, one byte at a time, and cut in two and in three at places the generator picks. */
function chunkings(file, rng) {
  const cut = () => rng.below(file.length + 1);
  const ways = [[file], [...file].map(byte => Buffer.from([byte]))];
  for (let index = 0; index < 6; index += 1) {
    const [a, b] = [cut(), cut()].sort((x, y) => x - y);
    ways.push([file.subarray(0, a), file.subarray(a)], [file.subarray(0, a), file.subarray(a, b), file.subarray(b)]);
  }
  return ways;
}

async function sameHoweverCut(file, rng, name) {
  const whole = await outcome(() => inflateSync(file));
  for (const chunks of chunkings(file, rng)) {
    assert.equal(await outcome(() => inflated(chunks)), whole, `${name}, cut into ${chunks.length} chunks`);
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
    if (result.startsWith('ok ')) ok += 1;
    else refused += 1;
  }
  // The generator makes plenty of both kinds.
  assert.ok(ok >= 60 && refused >= 150, `${ok} decompressed, ${refused} refused`);
});
