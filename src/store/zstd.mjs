// Card I4: zstd decompression for transcripts. Codex keeps a finished session as a
// zstd-compressed .jsonl.zst file. This is the only module that knows the decoder: Node's
// own, in node:zlib since Node 22.15.0 (docs/evals/I4.md). On an older Node a compressed
// transcript is refused with a sentence that says so; nothing else in the ledger needs it.
//
// The file's frames are found here (frameWalker), and the decoder is given one whole frame
// in one call, for a file and for a request alike (decodeFrame). So what a file must look
// like, and what it decompresses to, depend only on its bytes: not on how it was read in
// chunks, and not on which way it came in. Every byte belongs to a complete frame, and
// bytes after the last frame are refused, not ignored.
import { constants as bufferLimits } from 'node:buffer';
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

// What a compressed file may be: this many bytes as stored, every frame counted, and this
// many once decompressed. A frame is held whole while it is decompressed, as stored and as
// text, and Codex writes one frame a file, so the limit is what bounds the memory an import
// of a compressed file takes: about three times it at worst (review round 5). A plain
// .jsonl file is read as a stream and has no such limit, which is what the sentence says to
// do with a larger one. The I1 limits on a line and on a session's messages apply to the
// decompressed text as well.
export const maxInflatedFileBytes = 256 * 1024 * 1024;
const fileTooLarge = 'This compressed transcript is over 256 MiB, as stored or once decompressed, more than an import reads compressed. '
  + 'Decompress it first and import the .jsonl file.';
// Each frame is a decoder call, so the number of frames is bounded as well as the bytes
// they expand to: an empty frame is twelve bytes.
export const maxFileFrames = 1_000_000;
const fileTooManyFrames = 'This compressed transcript has more than 1,000,000 zstd frames, more than an import reads.';

// zstd's own default bound on the memory one frame may ask a decoder for (window log 27).
// The zstd tool writes such a frame only when asked for a longer window (--long=28 and up).
const maxWindowBytes = 128 * 1024 * 1024;
export const windowTooLarge = 'This compressed transcript needs more than 128 MiB of memory to decompress, more than an import allows. Nothing was imported.';
export const needsDictionary = 'This compressed transcript was made with a zstd dictionary, which the ledger does not have. Nothing was imported.';
// No block is larger than this, compressed or decompressed (RFC 8878, 3.1.1.2.4).
const maxBlockBytes = 128 * 1024;
// A decompressed frame is handed on in pieces of this size, so no piece is a huge string.
const pieceBytes = 64 * 1024;

/**
 * Follows the structure of one frame (RFC 8878, section 3.1) without decompressing it:
 * the magic number, the fields of the frame header, each block's three-byte header and its
 * content, and the checksum when the header announces one. A skippable frame is its magic
 * number, a four-byte size and that many bytes.
 *
 * take(bytes) returns how many of the bytes belong to this frame; ended is true once the
 * frame is complete, and skippable is known once its first four bytes were seen.
 * contentSize is the decompressed size the header states, when it states one.
 *
 * Each field is checked when its last byte has been read, so a fault is found at the field
 * it is in and in the order of the bytes: the window, then the dictionary, then the content
 * size. The caller's started() runs when the magic number is a frame's, and its headed()
 * when the frame header is complete.
 *
 * Bytes that are not a frame are refused as damage. So is what the format forbids and
 * libzstd's two decoders (one pass, and streamed) do not agree on: a block larger than the
 * frame allows, and a compressed block with no content (review rounds 2 and 3). A frame
 * that asks for a window above 128 MiB or names a dictionary is refused with a sentence of
 * its own.
 */
function frameWalker({ started = () => {}, headed = () => {} } = {}) {
  // A small field being collected (magic, a header field, a block header), or content skipped.
  let field = [];
  let need = 4;
  let stage = 'magic';
  let skip = 0;
  let checksum = false;
  let single = false;
  let dictionaryBytes = 0;
  let sizeBytes = 0;
  let windowBytes;
  let lastBlock = false;
  let blockLimit = maxBlockBytes;
  const walker = { ended: false, skippable: undefined, contentSize: undefined, take };
  const little = bytes => {
    let value = 0;
    for (let index = bytes.length - 1; index >= 0; index -= 1) value = value * 256 + bytes[index];
    return value;
  };
  const expect = (next, count) => {
    stage = next;
    need = count;
    field = [];
  };
  const checkWindow = () => {
    if (windowBytes > maxWindowBytes) throw new InputError(windowTooLarge);
  };
  // The header's fields after the descriptor, each present or not: window, dictionary, size.
  const headerDone = () => {
    blockLimit = Math.min(windowBytes, maxBlockBytes);
    headed();
    expect('block', 3);
  };
  const afterDictionary = () => (sizeBytes ? expect('size', sizeBytes) : headerDone());
  const afterWindow = () => (dictionaryBytes ? expect('dictionary', dictionaryBytes) : afterDictionary());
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
      const magic = little(field);
      if (magic === 0xfd2fb528) {
        walker.skippable = false;
        expect('descriptor', 1);
      } else if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
        walker.skippable = true;
        expect('skippableSize', 4);
      } else {
        throw damaged();
      }
      started();
    } else if (stage === 'skippableSize') {
      skip = little(field);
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
      sizeBytes = fcsFlag === 0 ? (single ? 1 : 0) : [0, 2, 4, 8][fcsFlag];
      // A single-segment frame has no window field: its window is its content size.
      if (single) afterWindow();
      else expect('window', 1);
    } else if (stage === 'window') {
      const exponent = field[0] >> 3;
      const mantissa = field[0] & 0x07;
      windowBytes = 2 ** (10 + exponent) / 8 * (8 + mantissa);
      checkWindow();
      afterWindow();
    } else if (stage === 'dictionary') {
      // No agent compresses a transcript with a dictionary, and the ledger has none to give.
      if (little(field) !== 0) throw new InputError(needsDictionary);
      afterDictionary();
    } else if (stage === 'size') {
      // A two-byte size is stored less 256. Eight bytes can pass 2^53, where the number is
      // no longer exact; such a frame is far over every limit here.
      walker.contentSize = little(field) + (sizeBytes === 2 ? 256 : 0);
      if (single) {
        windowBytes = walker.contentSize;
        checkWindow();
      }
      headerDone();
    } else if (stage === 'block') {
      const header = little(field);
      lastBlock = (header & 1) === 1;
      const type = (header >> 1) & 3;
      // For a raw or compressed block the size is its content's; for a run-length block
      // (type 1) it is how often its one byte repeats, which may be never. Type 3 is reserved.
      const size = header >> 3;
      // A compressed block (type 2) holds at least its literals and sequences headers.
      if (type === 3 || size > blockLimit || (type === 2 && size === 0)) throw damaged();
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
  const supported = typeof library.zstdDecompressSync === 'function';
  const unsupported = 'This transcript is zstd-compressed, as Codex keeps finished sessions. Reading it needs Node 22.15 or later, '
    + `and this is Node ${nodeVersion}. Nothing was imported.`;
  const requireSupport = () => {
    if (!supported) throw new InputError(unsupported);
  };

  /**
   * Decompresses one whole frame that frameWalker has followed to its end, in one decoder
   * call. room is how many bytes the file may still expand to; a frame that states more
   * was refused at its header. A frame that states its content size must decompress to
   * exactly that size: libzstd 1.5.7 does not compare the two for a frame that ends in an
   * empty block.
   */
  function decodeFrame(frame, walker, room, tooLarge) {
    let text;
    try {
      // One byte over the room is enough to know the output is too large.
      text = library.zstdDecompressSync(frame, { maxOutputLength: Math.min(room + 1, bufferLimits.MAX_LENGTH) });
    } catch (error) {
      throw error?.code === 'ERR_BUFFER_TOO_LARGE' ? new InputError(tooLarge) : damaged();
    }
    if (text.length > room) throw new InputError(tooLarge);
    if (walker.contentSize !== undefined && walker.contentSize !== text.length) throw damaged();
    // The decoder returns a view of a buffer it sized for itself: a short text is copied
    // out, so many small frames do not each keep such a buffer alive.
    return text.length * 2 < text.buffer.byteLength ? Buffer.from(text) : text;
  }

  /**
   * Reads a compressed file from its bytes, given in any pieces, in order. The one reader
   * behind inflateSync and inflate, so a file held whole and a file read as a stream are
   * read by the same steps. Every check is made when the field it concerns has been read,
   * in the order of the bytes: a frame's structure as its fields pass, the count of frames
   * at a frame's magic number, the size a frame states at its header, what it decompresses
   * to at its last byte, and the size of the file as stored at the first byte past the
   * limit. A frame's text is handed on when its last byte has been read, before any byte
   * after it is looked at. So the text a file gives, and the sentence it is refused with,
   * do not depend on how its bytes were cut into pieces (review rounds 5 and 6).
   */
  function reader({ limit = maxInflatedFileBytes, tooLarge = fileTooLarge, frames = maxFileFrames, tooManyFrames = fileTooManyFrames } = {}) {
    let walker = null;
    let held = [];
    let heldBytes = 0;
    let stored = 0;
    let total = 0;
    let count = 0;
    const checks = {
      // Bytes that are not a frame are damage, not one frame too many: a frame counts once
      // its magic number has been read.
      started() {
        count += 1;
        if (count > frames) throw new InputError(tooManyFrames);
      },
      // A frame that states more than the room left is refused here, not collected.
      headed() {
        if (walker.contentSize > limit - total) throw new InputError(tooLarge);
      },
    };
    return {
      /**
       * Takes the next bytes of the file and gives, one at a time, the text of each frame
       * they complete. The bytes after a frame are read only when the next text is asked for.
       */
      * push(chunk) {
        // Bytes past the limit on the file as stored are not read. Those before them are,
        // so a fault that comes earlier in the file is the one reported.
        const allowed = Math.min(chunk.length, limit - stored);
        stored += allowed;
        for (let bytes = chunk.subarray(0, allowed); bytes.length;) {
          walker ??= frameWalker(checks);
          const used = walker.take(bytes);
          // A skippable frame is passed over, not kept.
          if (!walker.skippable) {
            held.push(bytes.subarray(0, used));
            heldBytes += used;
          }
          bytes = bytes.subarray(used);
          if (!walker.ended) continue;
          const frame = walker.skippable ? null : held.length === 1 ? held[0] : Buffer.concat(held, heldBytes);
          const ended = walker;
          // The pieces are let go before the frame is decompressed: one copy of it is enough.
          walker = null;
          held = [];
          heldBytes = 0;
          if (frame === null) continue;
          const text = decodeFrame(frame, ended, limit - total, tooLarge);
          total += text.length;
          if (text.length) yield text;
        }
        if (allowed < chunk.length) throw new InputError(tooLarge);
      },
      /** The file has no more bytes: it must not end inside a frame. */
      end() {
        if (walker !== null) throw damaged();
      },
    };
  }

  /**
   * Decompresses a whole file held in memory, of one or more frames. More than limit
   * bytes, as stored (skippable frames too) or decompressed, is refused with the tooLarge
   * sentence, and more than frames frames with the tooManyFrames sentence.
   */
  function inflateSync(bytes, options) {
    requireSupport();
    const file = reader(options);
    const texts = [...file.push(bytes)];
    file.end();
    return texts.length === 1 ? texts[0] : Buffer.concat(texts);
  }

  /**
   * Decompresses chunks of a file as they arrive, and yields the decompressed text in
   * pieces, with inflateSync's limits. A frame's bytes are collected until the frame is
   * complete, and its text is yielded before the bytes after it are read, so a compressed
   * file is held one frame at a time. An error from reading the chunks is thrown as it is,
   * so the caller can tell an unreadable file from a damaged one.
   */
  async function* inflate(chunks, options) {
    requireSupport();
    const input = chunks[Symbol.asyncIterator]();
    const file = reader(options);
    try {
      for (let next = await input.next(); !next.done; next = await input.next()) {
        for (const text of file.push(next.value)) {
          for (let at = 0; at < text.length; at += pieceBytes) yield text.subarray(at, at + pieceBytes);
        }
      }
      file.end();
    } finally {
      // The reader stopped early or the file was refused: end the chunks too, as for await
      // would. A failure to end them must not replace the error already on its way.
      try {
        await input.return?.();
      } catch {
        // Nothing more to do with a stream that cannot be closed.
      }
    }
  }

  return { supported, unsupported, inflate, inflateSync };
}

export const { supported: zstdSupported, unsupported: unsupportedZstd, inflate, inflateSync } = zstdWith(zlib);
