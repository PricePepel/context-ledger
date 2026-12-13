// Card I4 (ADR-25): the zstd decoder. This is the only module that knows it: fzstd, a
// decoder written in JavaScript, which runs on every Node the package allows. When the
// Node floor has moved to a Node with zstd in node:zlib (ADR-21, card P1h), this module can
// call that instead; nothing else changes.
//
// fzstd decompresses, and checks little: it does not verify a frame's checksum or its
// stated size, it does not stop at the end of its output buffer, and it does not notice
// when a block's bit stream runs out. src/store/zstd.mjs therefore gives it only frames
// whose structure it has followed itself (src/store/zstd-frame.mjs), counts what comes out,
// and checks the size and the checksum. Two things can only be done here:
//
// - The text is taken block by block (fzstd's stream interface), so the count is of bytes
//   really produced, and a frame that expands past the room it has is stopped at the block
//   that passes it. The blocks are copied into one buffer that grows, so a frame of very
//   many small blocks does not leave an object behind for each (review round 8).
// - A compressed block made by hand can keep fzstd in its copy loop for minutes: a block of
//   8 bytes took 2.7 seconds for 1,000 sequences, and one can name 98,047. So a frame with a
//   compressed block is run under a time limit, in this thread, with node:vm's timeout.
import vm from 'node:vm';
import { Decompress } from 'fzstd';

/** The frame expands to more than the room it was given. */
export class TooLarge extends Error {}
/** The frame was not decompressed within its time. */
export class TooSlow extends Error {}

// A script that calls whatever the context holds as run: runInContext's timeout stops it,
// and the function it calls, when the time is up.
const context = vm.createContext(Object.create(null));
const call = new vm.Script('run()');

/**
 * Decompresses one whole zstd frame. room is the most bytes it may give, expected is how
 * many it is thought to give (what its header states, or the most its blocks can hold),
 * and with timed set it has milliseconds to do it in. Throws TooLarge or TooSlow, or the
 * decoder's own error for a frame it cannot read.
 */
export function decodeFrame(frame, { room, expected = 64 * 1024, milliseconds, timed }) {
  let text = Buffer.allocUnsafe(Math.min(room, expected, 64 * 1024 * 1024));
  let total = 0;
  const run = () => {
    new Decompress(block => {
      const size = total + block.length;
      if (size > room) throw new TooLarge();
      if (size > text.length) {
        // At least twice the size, so the copying stays in proportion; never past the room.
        const larger = Buffer.allocUnsafe(Math.min(room, Math.max(size, text.length * 2)));
        text.copy(larger, 0, 0, total);
        text = larger;
      }
      text.set(block, total);
      total = size;
    }).push(frame, true);
  };
  if (!timed) {
    run();
  } else {
    context.run = run;
    try {
      call.runInContext(context, { timeout: Math.max(1, Math.ceil(milliseconds)) });
    } catch (error) {
      throw error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? new TooSlow() : error;
    } finally {
      context.run = undefined;
    }
  }
  // A text much shorter than the buffer it was written in is copied out, so a file of very
  // many small frames does not keep a buffer for each (review round 9).
  return total * 2 < text.length ? Buffer.from(text.subarray(0, total)) : text.subarray(0, total);
}
