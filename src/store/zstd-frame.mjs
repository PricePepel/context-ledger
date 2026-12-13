// Card I4: the structure of a zstd frame, followed without decompressing it. No decoder is
// used here: src/store/zstd.mjs checks a file with this before a decoder sees any of it.
import { InputError } from '../errors.mjs';

export const damagedZstd = 'This transcript is zstd-compressed and cannot be decompressed: the file is damaged or cut off. Nothing was imported.';
const damaged = () => new InputError(damagedZstd);

// zstd's own default bound on the memory one frame may ask a decoder for (window log 27).
// The zstd tool writes such a frame only when asked for a longer window (--long=28 and up).
const maxWindowBytes = 128 * 1024 * 1024;
export const windowTooLarge = 'This compressed transcript needs more than 128 MiB of memory to decompress, more than an import allows. Nothing was imported.';
export const needsDictionary = 'This compressed transcript was made with a zstd dictionary, which the ledger does not have. Nothing was imported.';
// No block is larger than this, compressed or decompressed (RFC 8878, 3.1.1.2.4).
const maxBlockBytes = 128 * 1024;

/**
 * Follows the structure of one frame (RFC 8878, section 3.1) without decompressing it:
 * the magic number, the fields of the frame header, each block's three-byte header and its
 * content, and the checksum when the header announces one. A skippable frame is its magic
 * number, a four-byte size and that many bytes.
 *
 * take(bytes) returns how many of the bytes belong to this frame; ended is true once the
 * frame is complete, and skippable is known once its first four bytes were seen.
 * contentSize is the decompressed size the header states, when it states one. For the
 * bounds the decoder is held to, the walker also counts as it goes: windowBytes, blocks,
 * textBound (the most the blocks can decompress to), sequences (how many its compressed
 * blocks name), and whether any block is compressed and whether a checksum follows the
 * last one.
 *
 * Each field is checked when its last byte has been read, so a fault is found at the field
 * it is in and in the order of the bytes: the window, then the dictionary, then the content
 * size. The caller's started() runs when the magic number is a frame's, and its headed()
 * when the frame header is complete.
 *
 * Bytes that are not a frame are refused as damage. So is what the format forbids and
 * decoders do not agree on or do not notice: a block larger than the frame allows, and a
 * compressed block whose two section headers do not fit it (review rounds 2, 3 and 8). A
 * frame that asks for a window above 128 MiB or names a dictionary is refused with a
 * sentence of its own.
 *
 * Inside a compressed block the walker reads the literals section's header and the
 * sequences section's count and modes, and checks that they fit the block (RFC 8878,
 * 3.1.1.3). What they describe, the entropy-coded literals and sequences, is the decoder's
 * to read: a fault there is seen only by the frame's stated size or checksum.
 */
export function frameWalker({ started = () => {}, headed = () => {} } = {}) {
  // A small field being collected (magic, a header field, a block header), or content skipped.
  let field = [];
  let need = 4;
  let stage = 'magic';
  let skip = 0;
  let single = false;
  let dictionaryBytes = 0;
  let sizeBytes = 0;
  let lastBlock = false;
  let blockLimit = maxBlockBytes;
  // Bytes of the compressed block being read that have not been reached yet.
  let blockLeft = 0;
  // The first byte of that block's count of sequences.
  let countByte = 0;
  const walker = {
    ended: false, skippable: undefined, contentSize: undefined, take,
    windowBytes: 0, blocks: 0, textBound: 0, sequences: 0, compressed: false, checksum: false,
  };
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
    if (walker.windowBytes > maxWindowBytes) throw new InputError(windowTooLarge);
  };
  // The header's fields after the descriptor, each present or not: window, dictionary, size.
  const headerDone = () => {
    blockLimit = Math.min(walker.windowBytes, maxBlockBytes);
    headed();
    expect('block', 3);
  };
  const afterDictionary = () => (sizeBytes ? expect('size', sizeBytes) : headerDone());
  const afterWindow = () => (dictionaryBytes ? expect('dictionary', dictionaryBytes) : afterDictionary());
  // A field inside a compressed block: it must fit in what the block has left.
  const expectInBlock = (next, count) => {
    if (count > blockLeft) throw damaged();
    blockLeft -= count;
    expect(next, count);
  };
  const afterContent = () => {
    if (stage === 'literals') {
      // After the literals comes the sequences section, which has at least its count.
      expectInBlock('sequences', 1);
    } else if (stage === 'checksum' || stage === 'skippable' || (lastBlock && !walker.checksum)) {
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
      walker.checksum = (descriptor & 0x04) !== 0;
      dictionaryBytes = [0, 1, 2, 4][descriptor & 0x03];
      sizeBytes = fcsFlag === 0 ? (single ? 1 : 0) : [0, 2, 4, 8][fcsFlag];
      // A single-segment frame has no window field: its window is its content size.
      if (single) afterWindow();
      else expect('window', 1);
    } else if (stage === 'window') {
      const exponent = field[0] >> 3;
      const mantissa = field[0] & 0x07;
      walker.windowBytes = 2 ** (10 + exponent) / 8 * (8 + mantissa);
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
        walker.windowBytes = walker.contentSize;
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
      walker.blocks += 1;
      // A raw or run-length block decompresses to its size; a compressed one to a block at most.
      walker.textBound += type === 2 ? blockLimit : size;
      if (type === 2) walker.compressed = true;
      if (type === 2) {
        blockLeft = size;
        expectInBlock('literalsType', 1);
      } else {
        skip = type === 1 ? 1 : size;
        stage = 'content';
        if (skip === 0) afterContent();
      }
    } else if (stage === 'literalsType') {
      // The literals header is 1 to 5 bytes: two bits of type, two of size format, then
      // the sizes. Raw (0) and run-length (1) literals have one size; compressed (2) and
      // treeless (3) literals have the regenerated size and the compressed size.
      const format = (field[0] >> 2) & 3;
      const rest = (field[0] & 3) < 2 ? [0, 1, 0, 2][format] : [2, 2, 3, 4][format];
      if (rest > blockLeft) throw damaged();
      blockLeft -= rest;
      // The first byte stays in the field; the rest of the header follows it.
      stage = 'literalsHeader';
      need = 1 + rest;
      if (rest === 0) fieldDone();
    } else if (stage === 'literalsHeader') {
      const type = field[0] & 3;
      const format = (field[0] >> 2) & 3;
      const header = little(field);
      let regenerated;
      let content;
      if (type < 2) {
        // A size of 5, 12 or 20 bits; raw literals are that many bytes, run-length ones are one.
        regenerated = format === 1 || format === 3 ? Math.floor(header / 16) : header >> 3;
        content = type === 0 ? regenerated : 1;
      } else {
        // Two sizes of 10, 10, 14 or 18 bits each, after the four bits of type and format.
        const bits = [10, 10, 14, 18][format];
        regenerated = Math.floor(header / 16) % 2 ** bits;
        content = Math.floor(header / 2 ** (4 + bits));
      }
      if (regenerated > blockLimit || content > blockLeft) throw damaged();
      blockLeft -= content;
      skip = content;
      stage = 'literals';
      if (skip === 0) afterContent();
    } else if (stage === 'sequences') {
      // The count of sequences is 1 to 3 bytes. None: the block ends here. Otherwise a
      // byte of modes follows, whose two low bits are reserved, and then the sequences.
      const more = field[0] === 0 ? 0 : field[0] < 128 ? 1 : field[0] < 255 ? 2 : 3;
      if (more === 0) {
        if (blockLeft !== 0) throw damaged();
        stage = 'content';
        afterContent();
      } else {
        [countByte] = field;
        expectInBlock('modes', more);
      }
    } else if (stage === 'modes') {
      const modes = field.at(-1);
      if (modes & 3) throw damaged();
      // The count: its first byte alone, two bytes (less 128 in the first), or 255 and two more.
      walker.sequences += field.length === 1 ? countByte : field.length === 2 ? ((countByte - 128) << 8) + field[0] : field[0] + (field[1] << 8) + 0x7f00;
      // Three tables follow, for literal lengths, offsets and match lengths, each in the
      // mode two bits name: a run-length table (1) is one byte and a compressed one (2) at
      // least one. Then the sequences, a bit stream read from its last byte: at least one.
      const tables = [modes >> 6, (modes >> 4) & 3, (modes >> 2) & 3].filter(mode => mode === 1 || mode === 2).length;
      if (blockLeft < tables + 1) throw damaged();
      skip = blockLeft;
      blockLeft = 0;
      stage = 'content';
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
