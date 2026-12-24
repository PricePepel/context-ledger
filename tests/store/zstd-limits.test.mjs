import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InputError, openStore } from '../../src/store.mjs';
import { damagedZstd, inflate, inflateSync, maxInflatedFileBytes, zstdWith } from '../../src/store/zstd.mjs';
import {
  fileOf, frameOf, inflated, sessionLines, sessionZst, skippable, stored, tooLargeFile,
} from '../helpers/zstd-fixtures.mjs';

// Card I4: the limits of the zstd decompressor (bytes as stored and decompressed, frames),
// and what happens to the stream of chunks when it stops. Synthetic text only. Frames and
// damage are tested in zstd-frames.test.mjs.
const text = bytes => Buffer.from(bytes).toString('utf8');

test('I4: the limit is on the whole file, as stored and once decompressed, at the byte', async () => {
  // Review round 4. Each of these frames is twenty bytes as stored and expands to eight.
  const eight = stored('abcdefgh');
  assert.equal(eight.length, 20);
  const tooLarge = error => error instanceof InputError && error.message === tooLargeFile;
  const both = async (file, options) => {
    const whole = text(inflateSync(file, options));
    assert.equal(text(await inflated([file], options)), whole);
    assert.equal(text(await inflated([...file].map(byte => Buffer.from([byte])), options)), whole);
    return whole;
  };
  const neither = async (file, options) => {
    assert.throws(() => inflateSync(file, options), tooLarge);
    await assert.rejects(inflated([file], options), tooLarge);
    await assert.rejects(inflated([...file].map(byte => Buffer.from([byte])), options), tooLarge);
  };
  // As stored: at the limit it decompresses, one byte under the file's size it does not.
  assert.equal(await both(eight, { limit: 20 }), 'abcdefgh');
  await neither(eight, { limit: 19 });
  // Skippable frames count as stored bytes, wherever they are: 8 + 20 + 9 = 37 bytes.
  const padded = Buffer.concat([skippable(''), eight, skippable('x')]);
  assert.equal(await both(padded, { limit: 37 }), 'abcdefgh');
  await neither(padded, { limit: 36 });
  // Decompressed: the room left after the frames before, not the limit again for each
  // frame. A run-length frame is small as stored: 13 bytes for 5,000.
  const run = frameOf([0xa0, 0x88, 0x13, 0x00, 0x00], [[1, 5000, [0x63], true]]);
  assert.equal(text(inflateSync(run)), 'c'.repeat(5000));
  const three = Buffer.concat([run, run, run]);
  assert.equal((await both(three, { limit: 15_000 })).length, 15_000);
  await neither(three, { limit: 14_999 });
  // Each frame alone fits in 10,000; together they do not.
  await neither(three, { limit: 10_000 });
  // Two frames of raw blocks are larger as stored than their text: 636 bytes for 600.
  const two = Buffer.concat([stored('a'.repeat(300)), stored('b'.repeat(300))]);
  assert.equal(two.length, 636);
  assert.equal(await both(two, { limit: 636 }), 'a'.repeat(300) + 'b'.repeat(300));
  await neither(two, { limit: 635 });
});

test('I4: a frame that does not state its size is held to the room left while it is decompressed', async () => {
  // Review round 5: the frames above state their size, so the check before the decoder
  // refuses them. This one has an 8 KiB window, no stated size, and one run-length block
  // that expands to 5,000 bytes: only the decoder's own bound can stop it.
  const unsized = frameOf([0x00, 0x18], [[1, 5000, [0x64], true]]);
  const tooLarge = error => error instanceof InputError && error.message === tooLargeFile;
  for (const cut of [file => [file], file => [...file].map(byte => Buffer.from([byte]))]) {
    assert.equal(text(await inflated(cut(unsized), { limit: 5000 })), 'd'.repeat(5000));
    await assert.rejects(inflated(cut(unsized), { limit: 4999 }), tooLarge);
    // After a frame of 600 bytes the room is what is left.
    const after = Buffer.concat([stored('a'.repeat(600)), unsized]);
    assert.equal((await inflated(cut(after), { limit: 5600 })).length, 5600);
    await assert.rejects(inflated(cut(after), { limit: 5599 }), tooLarge);
  }
  assert.equal(inflateSync(unsized, { limit: 5000 }).length, 5000);
  assert.throws(() => inflateSync(unsized, { limit: 4999 }), tooLarge);
});

test('I4: frames are decompressed one at a time, as their text is taken', async () => {
  // Review round 6: 5,041 frames of one byte in one chunk were all decompressed before the
  // first text was handed on. A decoder that counts its calls.
  let calls = 0;
  const spied = zstdWith(() => {
    calls += 1;
    return Buffer.from('x');
  });
  const chunk = Buffer.concat(Array(5041).fill(stored('x')));
  const seen = [];
  for await (const text of spied.inflate((async function* each() { yield chunk; })())) {
    assert.equal(text.toString(), 'x');
    seen.push(calls);
    if (seen.length === 3) break;
  }
  // When the first text arrived one frame had been decompressed, then two, then three.
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(calls, 3);
});

test('I4: the decoder is told how much it may write, the room left, and is timed only for compressed blocks', async () => {
  // Review round 5: so the output is never taken past the limit before it is refused.
  // A decoder that records what it is asked.
  const asked = [];
  const spied = zstdWith((frame, { room, milliseconds, timed }) => {
    asked.push({ room, timed, positive: milliseconds >= 1 });
    return Buffer.alloc(100, 0x20);
  });
  const unsized = frameOf([0x00, 0x18], [[1, 5000, [0x64], true]]);
  spied.inflateSync(Buffer.concat([unsized, unsized, unsized]), { limit: 1000 });
  assert.deepEqual(asked, [{ room: 1000, timed: false, positive: true }, { room: 900, timed: false, positive: true }, { room: 800, timed: false, positive: true }]);
  asked.length = 0;
  for await (const chunk of spied.inflate((async function* each() { yield unsized.subarray(0, 4); yield unsized.subarray(4); })())) assert.equal(chunk.length, 100);
  assert.deepEqual(asked, [{ room: maxInflatedFileBytes, timed: false, positive: true }]);
  // A frame whose compressed blocks name more than a few sequences is timed: the library's
  // frame names many. Review round 10: one that names none, or a few, is not, since only
  // sequences can stall the decoder and the deadline costs time to set up; the count is in
  // one byte, in two, and in three.
  asked.length = 0;
  assert.throws(() => spied.inflateSync(sessionZst), { message: damagedZstd });
  assert.equal(asked[0].timed, true);
  const naming = count => frameOf([0x00, 0x38], [[2, count.length + 6, [0x00, ...count, 0x54, 0x00, 0x02, 0x01, 0x04], true]]);
  for (const [count, timed] of [[[16], false], [[17], true], [[0x80, 16], false], [[0x80, 17], true], [[0x81, 0], true], [[0xff, 0, 0], true]]) {
    asked.length = 0;
    spied.inflateSync(naming(count));
    assert.equal(asked[0].timed, timed, `count bytes ${count}`);
  }
  asked.length = 0;
  spied.inflateSync(frameOf([0x00, 0x00], [[2, 5, [0x18, 0x61, 0x62, 0x63, 0x00], true]]));
  assert.equal(asked[0].timed, false);
  // The count is of the whole frame: two blocks naming 8 and 8 are not timed, 9 and 9 are.
  const block = count => [2, 7, [0x00, count, 0x54, 0x00, 0x02, 0x01, 0x04]];
  for (const [first, second, timed] of [[8, 8, false], [9, 9, true], [16, 1, true]]) {
    asked.length = 0;
    spied.inflateSync(frameOf([0x00, 0x38], [[...block(first), false], [0, 1, 'x', false], [...block(second), true]]));
    assert.equal(asked[0].timed, timed, `${first} and ${second} sequences`);
  }
  // A decoder that gives more than the room is not believed.
  assert.throws(() => spied.inflateSync(unsized, { limit: 99 }), { message: tooLargeFile });
});

test('I4: a file of more frames than the limit is refused, and empty frames cost no memory', async t => {
  // Review round 2: every frame is a decoder call, whatever it expands to.
  const empty = stored('');
  const many = count => Buffer.concat(Array(count).fill(empty));
  const tooMany = error => error instanceof InputError && error.message === 'This compressed transcript has more than 1,000,000 zstd frames, more than an import reads.';
  assert.equal(inflateSync(many(50), { frames: 50 }).length, 0);
  assert.throws(() => inflateSync(many(51), { frames: 50 }), tooMany);
  // Review round 6: a decoder that counts its calls is called for the 50 frames allowed and
  // not for the 51st, whole and as a stream.
  let calls = 0;
  const counting = zstdWith(() => { calls += 1; return Buffer.alloc(0); });
  assert.throws(() => counting.inflateSync(many(51), { frames: 50 }), tooMany);
  assert.equal(calls, 50);
  await assert.rejects((async () => { for await (const chunk of counting.inflate((async function* each() { yield many(51); })(), { frames: 50 })) assert.fail(String(chunk.length)); })(), tooMany);
  assert.equal(calls, 100);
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

test('I4: a refusal ends the stream of chunks it was given, and pulls no chunk after it', async () => {
  // Review round 4: the first frame is refused when its last byte arrives (it states more
  // than the limit), so the chunk after it must never be asked for.
  let ended = false;
  let pulledAfter = false;
  const chunks = (async function* each() {
    try {
      for (const byte of sessionZst) yield Buffer.from([byte]);
      pulledAfter = true;
      yield stored('never read');
    } finally {
      ended = true;
    }
  })();
  await assert.rejects((async () => {
    for await (const chunk of inflate(chunks, { limit: 1000 })) assert.fail(String(chunk.length));
  })(), { message: tooLargeFile });
  assert.equal(ended, true);
  assert.equal(pulledAfter, false);
});

test('I4: a stream that cannot be closed does not replace the error already on its way', async () => {
  // Review round 4: the read error, the damage and the size refusal reach the caller, not "close".
  const failure = new Error('synthetic read error');
  const unclosable = (chunks, error) => ({
    [Symbol.asyncIterator]() {
      const pending = [...chunks];
      return {
        next: async () => {
          if (pending.length) return { done: false, value: pending.shift() };
          if (error) throw error;
          return { done: true, value: undefined };
        },
        return: async () => { throw new Error('close'); },
      };
    },
  });
  const read = async (source, options) => { for await (const chunk of inflate(source, options)) assert.ok(chunk.length >= 0); };
  await assert.rejects(read(unclosable([sessionZst.subarray(0, 100)], failure)), error => error === failure);
  await assert.rejects(read(unclosable([sessionZst.subarray(0, 100)])), { message: damagedZstd });
  await assert.rejects(read(unclosable([sessionZst, stored('x')], failure), { limit: 1000 }), { message: tooLargeFile });
  // And a file that is read to its end is not failed by it.
  await read(unclosable([sessionZst]));
});
