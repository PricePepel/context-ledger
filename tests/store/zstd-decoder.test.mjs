import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InputError, openStore } from '../../src/store.mjs';
import { xxh64Low32 } from '../../src/store/xxh64.mjs';
import { decodeFrame, TooLarge, TooSlow } from '../../src/store/zstd-decoder.mjs';
import { damagedZstd, fileWork, inflate, inflateSync, slowZstd } from '../../src/store/zstd.mjs';
import { frameOf, inflated, sessionText, sessionZst, sessionZstChecksum, stored } from '../helpers/zstd-fixtures.mjs';

// Card I4 (ADR-25): the decoder, fzstd, and what the ledger does around it because fzstd
// does not: the checksum, the time limit and the bound on its work. Synthetic bytes only.

const refusedWith = message => error => error instanceof InputError && error.message === message;

test('I4: XXH64 gives the checksums the zstd library writes', () => {
  // The last four bytes of a frame python-zstandard 0.25.0 (libzstd 1.5.7) wrote with
  // write_checksum=True, for bytes((i * 7 + 3) % 251 for i in range(n)), read as a
  // little-endian number. Lengths on both sides of 4, 8 and 32, where the function changes step.
  const written = {
    0: 0x51d8e999, 1: 0xbc1f4bb6, 3: 0x52e564c9, 4: 0x66ee9fda, 7: 0x59ce60d8, 8: 0xc6f90092, 31: 0xcc4a6119,
    32: 0xf790fd97, 33: 0xba588784, 63: 0xb9ed16e9, 64: 0xbeed6894, 100: 0x8290f456, 1000: 0x24085ea4,
  };
  for (const [length, checksum] of Object.entries(written)) {
    const bytes = Buffer.from(Array.from({ length: Number(length) }, (_, index) => (index * 7 + 3) % 251));
    assert.equal(xxh64Low32(bytes), checksum, `${length} bytes`);
    // A view into a larger buffer gives the same.
    assert.equal(xxh64Low32(Buffer.concat([Buffer.alloc(3), bytes, Buffer.alloc(5)]).subarray(3, 3 + bytes.length)), checksum, `${length} bytes, as a view`);
  }
  assert.equal(xxh64Low32(Buffer.from(sessionText)), sessionZstChecksum.readUInt32LE(sessionZstChecksum.length - 4));
});

test('I4: a frame with a checksum is refused unless its text has that checksum, whatever byte is changed', async () => {
  // The decoder does not check the checksum, and a changed byte inside a compressed block
  // often decompresses to other text of the same length. With a checksum, no change gets through.
  let refused = 0;
  for (let at = 4; at < sessionZstChecksum.length; at += 1) {
    const changed = Buffer.from(sessionZstChecksum);
    changed[at] ^= 0x55;
    try {
      assert.equal(inflateSync(changed).toString(), sessionText, `byte ${at} changed, and other text was accepted`);
    } catch (error) {
      assert.ok(error instanceof InputError, `byte ${at}: ${error?.stack}`);
      refused += 1;
    }
  }
  // Nearly every change is refused; the few that are not left the text as it was.
  assert.ok(refused > (sessionZstChecksum.length - 4) * 0.95, `${refused} refused`);
  // Raw blocks with the right checksum, and with one of its bytes wrong.
  const text = Buffer.from('checked text\n');
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32LE(xxh64Low32(text));
  const good = Buffer.concat([frameOf([0x04, 0x00], [[0, text.length, text, true]]), checksum]);
  assert.equal(inflateSync(good).toString(), 'checked text\n');
  assert.equal((await inflated([...good].map(byte => Buffer.from([byte])))).toString(), 'checked text\n');
  for (let at = good.length - 4; at < good.length; at += 1) {
    const bad = Buffer.from(good);
    bad[at] ^= 0x01;
    assert.throws(() => inflateSync(bad), refusedWith(damagedZstd));
  }
});

test('I4: without a checksum, a changed byte in a compressed block can go unseen, with this decoder as with the zstd library', () => {
  // Recorded, not wished for: Codex writes no checksum. Of the single-byte changes to the
  // library's frame, some are refused (the frame no longer has its stated size, or its
  // structure is broken) and many give other text of the same length.
  let refused = 0;
  let otherText = 0;
  for (let at = 6; at < sessionZst.length; at += 1) {
    const changed = Buffer.from(sessionZst);
    changed[at] ^= 0x55;
    try {
      const text = inflateSync(changed).toString();
      assert.equal(Buffer.byteLength(text), Buffer.byteLength(sessionText), 'a text of another length is never accepted');
      if (text !== sessionText) otherText += 1;
    } catch (error) {
      assert.ok(error instanceof InputError, `byte ${at}: ${error?.stack}`);
      refused += 1;
    }
  }
  assert.ok(refused > 100 && otherText > 100, `${refused} refused, ${otherText} other text`);
});

// A compressed block of nine bytes: no literals, the most sequences a block can name
// (98,047), and all three of their tables in run-length mode with the largest codes. The
// decoder copies up to 196,000 bytes for each, past the end of its buffer, for minutes.
const stalling = frameOf([0x00, 0x38], [[2, 9, [0x00, 0xff, 0xff, 0xff, 0x54, 35, 31, 52, 0x01], true]]);

test('I4: the decoder is stopped when a frame keeps it past its time, and works again afterwards', () => {
  const started = performance.now();
  assert.throws(() => decodeFrame(stalling, { room: 1 << 20, milliseconds: 100, timed: true }), TooSlow);
  assert.ok(performance.now() - started < 5000, 'stopped near the limit, not minutes later');
  assert.equal(decodeFrame(sessionZst, { room: 1 << 20, milliseconds: 5000, timed: true }).toString(), sessionText);
  assert.equal(decodeFrame(sessionZst, { room: 1 << 20, timed: false }).toString(), sessionText);
  // The room is held at the block that passes it: this frame's first block is 100 bytes.
  const blocks = stored(sessionText, { blockSize: 100 });
  assert.throws(() => decodeFrame(blocks, { room: 99, timed: false }), TooLarge);
  assert.throws(() => decodeFrame(blocks, { room: 99, milliseconds: 5000, timed: true }), TooLarge);
  assert.equal(decodeFrame(blocks, { room: sessionText.length, timed: false }).length, sessionText.length);
  // A frame it cannot read gives its own error, which the reader reports as damage.
  assert.throws(() => decodeFrame(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x00, 0x07, 0x00, 0x00]), { room: 10, timed: false }), error => !(error instanceof TooLarge) && !(error instanceof TooSlow));
});

test('I4: a file made to stall the decoder is refused with the time sentence, by file limits and by a request', async () => {
  const quick = { ...fileWork, baseMs: 100 };
  const slow = refusedWith(slowZstd);
  assert.equal(slowZstd, 'This compressed transcript takes longer to decompress than an import allows. Decompress it first and import the .jsonl file.');
  assert.throws(() => inflateSync(stalling, { work: quick }), slow);
  await assert.rejects(inflated([...stalling].map(byte => Buffer.from([byte])), { work: quick }), slow);
  // The time is the file's, not each frame's: after a transcript, and frame after frame.
  assert.throws(() => inflateSync(Buffer.concat([sessionZst, stalling, stalling]), { work: quick }), slow);
  // A request has half a second and what its size adds.
  const store = openStore(':memory:');
  const started = performance.now();
  assert.throws(() => store.importTranscript({ provider: 'codex', source: 'stall.jsonl.zst', zstd: Buffer.concat([sessionZst, stalling]).toString('base64') }), slow);
  assert.ok(performance.now() - started < 10_000);
  assert.deepEqual(store.list('', null), []);
  // And the store reads a good file afterwards.
  assert.equal(store.importTranscript({ provider: 'codex', source: 'ok.jsonl.zst', zstd: sessionZst.toString('base64') }).messageCount, 12);
  store.close();
});

test('I4: the work a file asks of the decoder is bounded: its blocks times their windows', async () => {
  // The decoder moves its window once for each block. 3 blocks behind a 128 MiB window is
  // 384 MiB of moving: under a bound of 400 MiB it is read, under 300 MiB it is refused
  // before the decoder is called, whole and as a stream.
  const frame = frameOf([0x00, 0x88], [[1, 2, [0x61], false], [0, 1, 'b', false], [1, 2, [0x63], true]]);
  const mebibyte = 1024 * 1024;
  assert.equal(inflateSync(frame, { work: { ...fileWork, moveBytes: 400 * mebibyte } }).toString(), 'aabcc');
  const tight = { work: { ...fileWork, moveBytes: 300 * mebibyte } };
  assert.throws(() => inflateSync(frame, tight), refusedWith(slowZstd));
  await assert.rejects(inflated([frame.subarray(0, 7), frame.subarray(7)], tight), refusedWith(slowZstd));
  // It is the file's sum: two frames of 384 MiB each pass 400 MiB at the second.
  const two = Buffer.concat([frame, frame]);
  const seen = [];
  await assert.rejects((async () => {
    for await (const chunk of inflate((async function* each() { yield two; })(), { work: { ...fileWork, moveBytes: 400 * mebibyte } })) seen.push(chunk.toString());
  })(), refusedWith(slowZstd));
  assert.deepEqual(seen, ['aabcc']);
  // A request's bound is 2 GiB: 20 one-byte blocks behind a 128 MiB window are refused.
  const store = openStore(':memory:');
  const many = frameOf([0x00, 0x88], Array.from({ length: 20 }, (_, index) => [1, 1, [0x61], index === 19]));
  assert.throws(() => store.importTranscript({ provider: 'codex', source: 'm.zst', zstd: many.toString('base64') }), refusedWith(slowZstd));
  store.close();
});
