// Card I4: zstd decompression for transcripts. Codex keeps a finished session as a
// zstd-compressed .jsonl.zst file. This is the only module that knows the decoder: Node's
// own, in node:zlib since Node 22.15.0 (docs/evals/I4.md). On an older Node a compressed transcript is
// refused with a sentence that says so; nothing else in the ledger needs the decoder.
//
// The file's frames are found here (frameWalker), and the decoder is given one whole frame
// at a time. So what a file must look like does not depend on the Node version: every byte
// belongs to a complete frame, and bytes after the last frame are refused, not ignored.
import { constants as bufferLimits } from 'node:buffer';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as zlib from 'node:zlib';
import { InputError } from '../errors.mjs';

/**
 * True when the bytes start a zstd file: the magic number of a frame (0xFD2FB528,
 * little-endian), or of a skippable frame (0x184D2A50 to 0x184D2A5F), which may come first.
 * A JSONL record cannot start with either: both hold a byte that JSON text cannot.
 */
export const isZstd = bytes => bytes.length >= 4 && (
  (bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd)
  || (bytes[0] >= 0x50 && bytes[0] <= 0x5f && bytes[1] === 0x2a && bytes[2] === 0x4d && bytes[3] === 0x18));

export const damagedZstd = 'This transcript is zstd-compressed and cannot be decompressed: the file is damaged or cut off. Nothing was imported.';
const damaged = () => new InputError(damagedZstd);

// What a compressed file may expand to when it is read as a stream. The I1 limits on a
// line and on a session's messages apply to the decompressed text as well.
export const maxInflatedFileBytes = 4 * 1024 * 1024 * 1024;
const fileTooLarge = 'This compressed transcript expands to more than 4 GiB, more than an import reads.';
// Each frame gets a decoder of its own, so the number of frames is bounded as well as the
// bytes they expand to: an empty frame is twelve bytes. Codex writes one frame a file.
export const maxFileFrames = 1_000_000;
const fileTooManyFrames = 'This compressed transcript has more than 1,000,000 zstd frames, more than an import reads.';

// zstd's own default bound on the memory one frame may ask a decoder for (window log 27).
// The zstd tool writes such a frame only when asked for a longer window (--long=28 and up).
const maxWindowBytes = 128 * 1024 * 1024;
export const windowTooLarge = 'This compressed transcript needs more than 128 MiB of memory to decompress, more than an import allows. Nothing was imported.';
export const needsDictionary = 'This compressed transcript was made with a zstd dictionary, which the ledger does not have. Nothing was imported.';

/**
 * Follows the structure of one frame (RFC 8878, section 3.1) without decompressing it:
 * the magic number, the frame header, each block's three-byte header and its content, and
 * the checksum when the header announces one. A skippable frame is its magic number, a
 * four-byte size and that many bytes.
 *
 * take(bytes) returns how many of the bytes belong to this frame; ended is true once the
 * frame is complete. skippable is known once its first four bytes were seen, and checked is
 * true once a frame's header has passed: until then nothing of it goes to a decoder.
 * contentSize is the decompressed size the header states, when it states one. Bytes that
 * are not a frame are refused as damage; a frame that asks for a window above 128 MiB or
 * names a dictionary is refused with a sentence of its own.
 */
function frameWalker() {
  // A small field being collected (magic, header bytes, a block header), or content skipped.
  let field = [];
  let need = 4;
  let stage = 'magic';
  let skip = 0;
  let checksum = false;
  let single = false;
  let dictionaryBytes = 0;
  let lastBlock = false;
  const walker = { ended: false, skippable: undefined, checked: false, contentSize: undefined, take };
  const little = (bytes, from, count) => {
    let value = 0;
    for (let index = count - 1; index >= 0; index -= 1) value = value * 256 + bytes[from + index];
    return value;
  };
  const expect = (next, count) => {
    stage = next;
    need = count;
    field = [];
  };
  const afterContent = () => {
    if (stage === 'checksum' || stage === 'skippable' || (lastBlock && !checksum)) {
      walker.ended = true;
    } else if (lastBlock) {
      stage = 'checksum';
      skip = 4;
    } else {
      expect('block', 3);
    }
  };

  function fieldDone() {
    if (stage === 'magic') {
      const magic = little(field, 0, 4);
      if (magic === 0xfd2fb528) {
        walker.skippable = false;
        expect('descriptor', 1);
      } else if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
        walker.skippable = true;
        expect('skippableSize', 4);
      } else {
        throw damaged();
      }
    } else if (stage === 'skippableSize') {
      skip = little(field, 0, 4);
      stage = 'skippable';
      if (skip === 0) walker.ended = true;
    } else if (stage === 'descriptor') {
      const [descriptor] = field;
      // Bit 3 is reserved and must be zero.
      if (descriptor & 0x08) throw damaged();
      const fcsFlag = descriptor >> 6;
      single = (descriptor & 0x20) !== 0;
      checksum = (descriptor & 0x04) !== 0;
      dictionaryBytes = [0, 1, 2, 4][descriptor & 0x03];
      const fcsBytes = fcsFlag === 0 ? (single ? 1 : 0) : [0, 2, 4, 8][fcsFlag];
      expect('header', (single ? 0 : 1) + dictionaryBytes + fcsBytes);
    } else if (stage === 'header') {
      let at = 0;
      let windowBytes;
      if (!single) {
        const exponent = field[0] >> 3;
        const mantissa = field[0] & 0x07;
        windowBytes = 2 ** (10 + exponent) / 8 * (8 + mantissa);
        at = 1;
      }
      // No agent compresses a transcript with a dictionary, and the ledger has none to give.
      if (dictionaryBytes && little(field, at, dictionaryBytes) !== 0) throw new InputError(needsDictionary);
      at += dictionaryBytes;
      const sizeBytes = field.length - at;
      // A two-byte size is stored less 256. Eight bytes can pass 2^53, where the number is
      // no longer exact; such a frame is far over every limit here.
      if (sizeBytes) walker.contentSize = little(field, at, sizeBytes) + (sizeBytes === 2 ? 256 : 0);
      // The window of a single-segment frame is its content size.
      if (single) windowBytes = walker.contentSize;
      if (windowBytes > maxWindowBytes) throw new InputError(windowTooLarge);
      walker.checked = true;
      expect('block', 3);
    } else if (stage === 'block') {
      const header = little(field, 0, 3);
      lastBlock = (header & 1) === 1;
      const type = (header >> 1) & 3;
      const size = header >> 3;
      // Type 3 is reserved. A compressed block (type 2) holds at least its literals and
      // sequences headers, so an empty one is malformed (RFC 8878, 3.1.1.3); libzstd's
      // stream decoder takes it as an empty block, and its one-pass decoder refuses it.
      if (type === 3 || (type === 2 && size === 0)) throw damaged();
      // A run-length block holds one byte, whatever size it expands to.
      skip = type === 1 ? 1 : size;
      stage = 'content';
      if (skip === 0) afterContent();
    }
  }

  function take(bytes) {
    let at = 0;
    while (at < bytes.length && !walker.ended) {
      if (skip > 0) {
        const passed = Math.min(skip, bytes.length - at);
        skip -= passed;
        at += passed;
        if (skip === 0) afterContent();
      } else {
        field.push(bytes[at]);
        at += 1;
        if (field.length === need) fieldDone();
      }
    }
    return at;
  }
  return walker;
}

/**
 * The decompressor on top of a zlib module. Tests pass a module without zstd to see what
 * an older Node answers. Any decoder error is reported as a damaged file: the decoder's
 * own message is never shown.
 */
export function zstdWith(library, nodeVersion = process.versions.node) {
  const supported = typeof library.createZstdDecompress === 'function' && typeof library.zstdDecompressSync === 'function';
  const unsupported = 'This transcript is zstd-compressed, as Codex keeps finished sessions. Reading it needs Node 22.15 or later, '
    + `and this is Node ${nodeVersion}. Nothing was imported.`;
  const requireSupport = () => {
    if (!supported) throw new InputError(unsupported);
  };

  /**
   * True when a frame states its content size and did not decompress to it. The decoder
   * checks this itself, except for a frame that ends in an empty block (libzstd 1.5.7).
   */
  const sizeDiffers = (walker, size) => walker.contentSize !== undefined && walker.contentSize !== size;

  /**
   * Decompresses a whole file held in memory, of one or more frames. More than limit
   * bytes of output is refused with the tooLarge sentence, and more than frames frames
   * with the tooManyFrames sentence.
   */
  function inflateSync(bytes, { limit = maxInflatedFileBytes, tooLarge = fileTooLarge, frames = maxFileFrames, tooManyFrames = fileTooManyFrames } = {}) {
    requireSupport();
    const parts = [];
    let total = 0;
    let count = 0;
    for (let at = 0; at < bytes.length;) {
      count += 1;
      if (count > frames) throw new InputError(tooManyFrames);
      const walker = frameWalker();
      const frame = bytes.subarray(at, at + walker.take(bytes.subarray(at)));
      if (!walker.ended) throw damaged();
      at += frame.length;
      if (walker.skippable) continue;
      let part;
      try {
        // One byte over the limit is enough to know the output is too large.
        part = library.zstdDecompressSync(frame, { maxOutputLength: Math.min(limit - total + 1, bufferLimits.MAX_LENGTH) });
      } catch (error) {
        throw error?.code === 'ERR_BUFFER_TOO_LARGE' ? new InputError(tooLarge) : damaged();
      }
      total += part.length;
      if (total > limit) throw new InputError(tooLarge);
      if (sizeDiffers(walker, part.length)) throw damaged();
      if (part.length) parts.push(part);
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, total);
  }

  /**
   * Decompresses one frame, given as an async iterator of its bytes, through a decoder of
   * its own. pipeline() feeds the decoder at the pace the output is read and destroys both
   * streams when either fails. An error from the iterator is thrown as it is.
   */
  async function* inflateFrame(frameBytes) {
    // A skippable frame gives no bytes, and needs no decoder.
    const first = await frameBytes.next();
    if (first.done) return;
    const source = Readable.from((async function* whole() {
      yield first.value;
      yield* frameBytes;
    })(), { objectMode: false });
    let sourceError;
    source.once('error', error => { sourceError = error; });
    const decoder = library.createZstdDecompress();
    // The promise repeats the error the loop below already sees.
    const piped = pipeline(source, decoder).catch(() => {});
    try {
      yield* decoder;
    } catch (error) {
      // The frame's own bytes can fail too: a read error, or a refusal from frameWalker.
      throw sourceError !== undefined && error === sourceError ? error : damaged();
    } finally {
      decoder.destroy();
      source.destroy();
      await piped;
    }
  }

  /**
   * Decompresses chunks of a file as they arrive, and yields the decompressed chunks. An
   * error from reading the chunks is thrown as it is, so the caller can tell an unreadable
   * file from a damaged one.
   */
  async function* inflate(chunks, { limit = maxInflatedFileBytes, tooLarge = fileTooLarge, frames = maxFileFrames, tooManyFrames = fileTooManyFrames } = {}) {
    requireSupport();
    const input = chunks[Symbol.asyncIterator]();
    // Bytes of the current chunk that the frame before did not use.
    let rest = null;
    const nextPiece = async () => {
      if (rest !== null) {
        const piece = rest;
        rest = null;
        return piece;
      }
      for (let next = await input.next(); !next.done; next = await input.next()) {
        if (next.value.length) return next.value;
      }
      return null;
    };
    let total = 0;
    let count = 0;
    try {
      for (let piece = await nextPiece(); piece !== null; piece = await nextPiece()) {
        rest = piece;
        count += 1;
        if (count > frames) throw new InputError(tooManyFrames);
        const walker = frameWalker();
        // This frame's bytes, held back until its header has passed the check, so a decoder
        // is given nothing of a frame that is refused there.
        const frameBytes = (async function* frameBytes() {
          const held = [];
          while (!walker.ended) {
            const bytes = await nextPiece();
            // The file ended inside a frame.
            if (bytes === null) throw damaged();
            const used = walker.take(bytes);
            if (used < bytes.length) rest = bytes.subarray(used);
            held.push(bytes.subarray(0, used));
            if (walker.checked) yield* held.splice(0);
            // A skippable frame is passed over, not kept.
            else if (walker.skippable) held.length = 0;
          }
        })();
        let frameTotal = 0;
        for await (const chunk of inflateFrame(frameBytes)) {
          total += chunk.length;
          frameTotal += chunk.length;
          if (total > limit) throw new InputError(tooLarge);
          yield chunk;
        }
        if (walker.skippable === false && sizeDiffers(walker, frameTotal)) throw damaged();
      }
    } finally {
      // The reader stopped early or the file was refused: end the chunks too, as for await would.
      await input.return?.();
    }
  }

  return { supported, unsupported, inflate, inflateSync };
}

export const { supported: zstdSupported, unsupported: unsupportedZstd, inflate, inflateSync } = zstdWith(zlib);
