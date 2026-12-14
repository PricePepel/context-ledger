// Card I4: zstd decompression for transcripts. Codex keeps a finished session as a
// zstd-compressed .jsonl.zst file.
//
// Three modules. src/store/zstd-frame.mjs follows a file's frames without decompressing
// them. src/store/zstd-decoder.mjs is the decoder (fzstd, ADR-25), and the only module that
// knows it. This one reads a file with the two: every byte must belong to a complete
// frame, bytes after the last frame are refused, and the decoder is given one whole frame
// in one call, for a file and for a request alike. So what a file decompresses to, and the
// sentence it is refused with, depend only on its bytes: not on how it was read in chunks,
// and not on which way it came in. (The one exception is the time limit below, which stops
// a file made to keep the decoder busy.)
import { InputError } from '../errors.mjs';
import { decodeFrame as fzstdFrame, TooLarge, TooSlow } from './zstd-decoder.mjs';
import { damagedZstd, frameWalker, needsDictionary, windowTooLarge } from './zstd-frame.mjs';
import { xxh64Low32 } from './xxh64.mjs';

export { damagedZstd, needsDictionary, windowTooLarge, TooLarge, TooSlow };

/**
 * True when the bytes start a zstd file: the magic number of a frame (0xFD2FB528,
 * little-endian), or of a skippable frame (0x184D2A50 to 0x184D2A5F), which may come first.
 * A JSONL record cannot start with either: both hold a byte that JSON text cannot.
 */
export const isZstd = bytes => bytes.length >= 4 && (
  (bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd)
  || (bytes[0] >= 0x50 && bytes[0] <= 0x5f && bytes[1] === 0x2a && bytes[2] === 0x4d && bytes[3] === 0x18));

const damaged = () => new InputError(damagedZstd);
const mebibyte = 1024 * 1024;

// What a compressed file may be: this many bytes as stored, every frame counted, and this
// many once decompressed. A frame is held whole while it is decompressed, as stored and as
// text, and Codex writes one frame a file, so the limit is what bounds the memory an import
// of a compressed file takes: about four times it at worst, since each of the two buffers
// may have grown to twice what it holds (review rounds 5 and 9). A plain
// .jsonl file is read as a stream and has no such limit, which is what the sentence says to
// do with a larger one. The I1 limits on a line and on a session's messages apply to the
// decompressed text as well.
export const maxInflatedFileBytes = 256 * mebibyte;
const fileTooLarge = 'This compressed transcript is over 256 MiB, as stored or once decompressed, more than an import reads compressed. '
  + 'Decompress it first and import the .jsonl file.';
// Each frame is a decoder call, so the number of frames is bounded as well as the bytes
// they expand to: an empty frame is twelve bytes.
export const maxFileFrames = 1_000_000;
const fileTooManyFrames = 'This compressed transcript has more than 1,000,000 zstd frames, more than an import reads.';
// A decompressed frame is handed on in pieces of this size, so no piece is a huge string.
const pieceBytes = 64 * 1024;

// How long a file may keep the decoder, and how much work it may ask of it (ADR-25).
// - The decoder moves its whole window once for each block, so a file's blocks times their
//   windows is bounded outright. 32 GiB, a few seconds of moving, covers a single-segment
//   frame of 64 MiB (512 blocks of 128 KiB, each moving 64 MiB) and 256 MiB of text behind
//   an 8 MiB window; a larger one is refused with the sentence below.
// - The time allowed grows with what the file holds (a base, and so much for each MiB of
//   its frames as stored, each MiB of text, each GiB moved and each frame that is run
//   under a deadline), at many times the pace the decoder works at, about 100 MiB of text
//   a second. Only a file made to stall it is stopped. At the very most, for a file at
//   every limit at once, that is about six minutes (2 s, 64 s for 256 MiB as stored, 32 s
//   for 256 MiB of text, 16 s for 32 GiB moved, 250 s for 1,000,000 frames run under a
//   deadline); for a request, about 4 seconds. The last term is more than the deadlines
//   cost, and what is left over carries to later frames (card I4b).
// - What can stall the decoder is a compressed block's sequences: each can make it copy
//   some 260,000 bytes, about 3 ms. A frame that names more than a few is run under a
//   deadline, which costs about 0.1 ms to set up; one that names fewer is not, and cannot
//   take long (review round 10).
export const slowZstd = 'This compressed transcript takes longer to decompress than an import allows. Decompress it first and import the .jsonl file.';
export const fileWork = { moveBytes: 32 * 1024 * mebibyte, baseMs: 2000, storedMs: 250, textMs: 125, movedMs: 500, timedMs: 0.25 };
// A frame whose compressed blocks name at most this many sequences is not run under a deadline.
const untimedSequences = 16;

/**
 * The decompressor on top of a decoder: a function that takes one whole frame and
 * { room, milliseconds, timed } and returns its text, or throws TooLarge, TooSlow or its
 * own error for a frame it cannot read. Tests pass a decoder that records what it is given.
 * A decoder's own message is never shown: its error is reported as a damaged file.
 */
export function zstdWith(decoder) {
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
  function reader({
    limit = maxInflatedFileBytes, tooLarge = fileTooLarge, frames = maxFileFrames, tooManyFrames = fileTooManyFrames, work = fileWork,
  } = {}) {
    let walker = null;
    // The bytes of the frame being collected, in one buffer that grows: a frame that
    // arrives in very many small pieces leaves no object behind for each (review round 9).
    let held = Buffer.allocUnsafe(0);
    let heldBytes = 0;
    let stored = 0;
    let read = 0;
    let total = 0;
    let count = 0;
    let moved = 0;
    let timedFrames = 0;
    let spentMs = 0;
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

    /**
     * Decompresses one whole frame that the walker has followed to its end, in one decoder
     * call, and checks what the decoder does not: that a frame which states its content
     * size decompressed to exactly that size, and that its checksum, when it has one, is
     * the checksum of its text.
     */
    function textOf(frame, ended) {
      const room = limit - total;
      // The decoder moves its window once for each block.
      moved += ended.blocks * ended.windowBytes;
      if (moved > work.moveBytes) throw new InputError(slowZstd);
      const expected = Math.min(room, ended.contentSize ?? ended.textBound);
      const timed = ended.sequences > untimedSequences;
      if (timed) timedFrames += 1;
      // The bytes are those of the frames given to the decoder: a skippable frame, which
      // costs nothing to pass over, buys no time (review round 10).
      read += frame.length;
      // Time is earned by text the file has given, not by text a frame is expected to give
      // (review round 10): this frame's own text counts once it is there.
      const allowedMs = text => work.baseMs + (read / mebibyte) * work.storedMs + (text / mebibyte) * work.textMs
        + (moved / (1024 * mebibyte)) * work.movedMs + timedFrames * work.timedMs;
      const milliseconds = allowedMs(total) - spentMs;
      if (milliseconds < 1) throw new InputError(slowZstd);
      const startedAt = performance.now();
      let text;
      let checksum;
      try {
        // Only a compressed block's sequences can stall the decoder, so only a frame with
        // more than a few is stopped while it runs. The rest cost what they hold, which the
        // bounds on text and on window moves limit, and the time is checked when they end.
        text = decoder(frame, { room, expected, milliseconds, timed });
        if (text.length > room) throw new TooLarge();
        if (ended.checksum) checksum = xxh64Low32(text);
      } catch (error) {
        if (error instanceof TooLarge) throw new InputError(tooLarge);
        if (error instanceof TooSlow) throw new InputError(slowZstd);
        throw damaged();
      } finally {
        spentMs += performance.now() - startedAt;
      }
      // The time is the file's, and a frame that ran over it is refused when it ends too,
      // whether or not another frame follows (review round 8).
      if (spentMs > allowedMs(total + text.length)) throw new InputError(slowZstd);
      if (ended.contentSize !== undefined && ended.contentSize !== text.length) throw damaged();
      if (ended.checksum && frame.readUInt32LE(frame.length - 4) !== checksum) throw damaged();
      return text;
    }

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
            if (heldBytes + used > held.length) {
              // At least twice the size, so the copying stays in proportion.
              const larger = Buffer.allocUnsafe(Math.max(heldBytes + used, held.length * 2));
              held.copy(larger, 0, 0, heldBytes);
              held = larger;
            }
            held.set(bytes.subarray(0, used), heldBytes);
            heldBytes += used;
          }
          bytes = bytes.subarray(used);
          if (!walker.ended) continue;
          const frame = walker.skippable ? null : held.subarray(0, heldBytes);
          const ended = walker;
          // The next frame is collected in a buffer of its own.
          walker = null;
          held = Buffer.allocUnsafe(0);
          heldBytes = 0;
          if (frame === null) continue;
          const text = textOf(frame, ended);
          total += text.length;
          if (text.length) yield text;
        }
        if (allowed < chunk.length) throw new InputError(tooLarge);
      },
      /** The file has no more bytes: it must not end inside a frame, and it has at least one. */
      end() {
        if (walker !== null || count === 0) throw damaged();
      },
    };
  }

  /**
   * Decompresses a whole file held in memory, of one or more frames. More than limit
   * bytes, as stored (skippable frames too) or decompressed, is refused with the tooLarge
   * sentence, and more than frames frames with the tooManyFrames sentence.
   */
  function inflateSync(bytes, options) {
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

  return { inflate, inflateSync };
}

export const { inflate, inflateSync } = zstdWith(fzstdFrame);
