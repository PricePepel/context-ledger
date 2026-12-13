// Card I4: zstd-compressed transcripts for tests. Synthetic text only.
//
// Two kinds of frame. The base64 constants were written by the real zstd library (libzstd
// through python-zstandard), so they hold compressed blocks as Codex's files do. stored()
// builds a frame of raw blocks in the test itself, for text a test makes up as it runs; it
// needs no compressor, and a decoder reads it like any other frame. The library was
// libzstd 1.5.7 (python-zstandard 0.25.0), on 2026-12-12.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflate, zstdSupported } from '../../src/store/zstd.mjs';

/** A test that decompresses: skipped on a Node without a zstd decoder (before 22.15.0). */
export const zstdTest = (name, run) => test(name, { skip: !zstdSupported && 'node:zlib has no zstd before Node 22.15' }, run);

export const tooLargeFile = 'This compressed transcript is over 256 MiB, as stored or once decompressed, more than an import reads compressed. '
  + 'Decompress it first and import the .jsonl file.';

/** A temporary folder, removed when the test ends. */
export async function folder(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ledger-i4-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** A file with these bytes in a temporary folder of its own. */
export async function fileOf(t, name, bytes) {
  const path = join(await folder(t), name);
  await writeFile(path, bytes);
  return path;
}

/** Everything inflate() yields for these chunks, as one buffer. */
export async function inflated(chunks, options) {
  const out = [];
  for await (const chunk of inflate((async function* each() { yield* chunks; })(), options)) out.push(Buffer.from(chunk));
  return Buffer.concat(out);
}

export const codexLine = (role, text) => JSON.stringify({
  type: 'response_item',
  payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
});

const turns = [
  ['user', 'Plan the Atlas rollout for the synthetic warehouse service.'],
  ['assistant', 'Start with a canary in one region, then widen it when the error rate stays flat.'],
  ['user', 'Which region takes the canary?'],
  ['assistant', 'Use the Orion region: it has the least traffic and the newest dashboards.'],
  ['user', 'What is the rollback rule?'],
  ['assistant', 'Roll back when the error rate passes two percent for five minutes.'],
  ['user', 'Who signs off on widening the rollout?'],
  ['assistant', 'The on-call lead for the synthetic warehouse service signs off.'],
  ['user', 'Write the checklist for the canary.'],
  ['assistant', 'Checklist: freeze deploys, start the canary in Orion, watch the error rate, widen or roll back.'],
  ['user', 'Add the dashboards to watch.'],
  ['assistant', 'Watch the Atlas error-rate dashboard and the Orion latency dashboard.'],
];

/**
 * A Codex rollout as text: a session_meta record, then turns, with a blank line (line 4) and
 * an unreadable line (line 7) among them, so line numbers and message order differ.
 */
export const sessionText = [
  JSON.stringify({ type: 'session_meta', payload: { id: '00000000-0000-7000-8000-000000000001', cwd: '/synthetic/atlas' } }),
  codexLine(...turns[0]),
  codexLine(...turns[1]),
  '',
  codexLine(...turns[2]),
  codexLine(...turns[3]),
  '{"type":"response_item","payload":{"cut',
  ...turns.slice(4).map(turn => codexLine(...turn)),
].join('\n') + '\n';

/** The line of each message of sessionText, in order. */
export const sessionLines = [2, 3, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15];

// How the two constants below were made, from sessionText written to session.jsonl:
//   python -c "import sys,base64,zstandard as z; print(base64.b64encode(z.ZstdCompressor(level=3).compress(sys.stdin.buffer.read())).decode())" < session.jsonl
//   python -c "import sys,base64,zstandard as z; c=z.ZstdCompressor(level=3,write_checksum=True).compressobj(); print(base64.b64encode(c.compress(sys.stdin.buffer.read())+c.flush()).decode())" < session.jsonl
// tests/store/import-zstd.test.mjs checks that each decompresses to sessionText.

/** sessionText as one frame that states its content size and has no checksum, as Codex writes. */
export const sessionZst = Buffer.from('KLUv/WCMBwURAIbcTyFAbdMBTJu9yoTmxrrQdyrFh4r/DplJroURbR50GYeh9LpIAEMARADLnf7ccrm4L7l8oHtCIPnqSF92PBsgEjnH9RiQ9FP9Rh4ApUtOQFEUgoWiKAOLhXLLMXoVyzHIK0LnksNPiGNZ3dNvuXSiv4q2ybI+si2XbdWixsVkaOoVsm/8hX/4F9/VHR8ix8ikEp1u6Q+rbISsubF/eC1uM7BUb4sr4ZZL7ifyHf84qw7L/eYHkDs6thYr5HraIhJCqD3+k5xpZAjlyNh7QrnMoiVtGuy3d8yFalnWRkhvKPCMwDeVVDUeV2Me4bvlY1tzd0L2apuMQgEAkchD5BhR2nxctmjwG2OQqPQIWfKdeMTLScaSIrMbWw4YrisipUqvzayFabFsqRj+4ccqW9Ow+T7UjVUj/1mFWEpos5k6HeNOqDEhcgaRkQqGJoiBlgMgQkKIsaweEoATPYzBmBEaIzQCIzDid4QnGLLwaAHF3GGJUJmhWVrLLbsLlgFWJTwkZb1HCaWK522NA3a8Ox5dgoPtOGWhY+jeJTasXF+T15JMT7ACCUyX6LkpnhNUqMgKE08rJGjUpivHQlbBYQEWtRlAWREN4hXlFjE8Snd5LtYTYAoPt7kQg8qbUBgg3D4iiKomFsUJQCj269vrLqUMZvIqizD0Lh5FaYA6Oz/oCn8oWXrxT2zdZVfp4I7DptFODpZLsEjWeXGfbsYBgio=', 'base64');

/** sessionText as one frame with a checksum and no stated content size (written as a stream). */
export const sessionZstChecksum = Buffer.from('KLUv/QRY/RAA9l5VIUBt0wFMm73KhObGutB3KsWHiv8OmUmuhRFtHnQZh6H0uk8ASQBIAL+cLrlOf265XNyXXD7QPSGQfHWkLzueDRCJnON6DEj6qX4jD7jlGChdcgIEC0VRBhaKoigL5ZZj9CqWY5BXhM4lh58Qx7K6p99y6UR/FQGMQrap3pJlfWRbLtuqRY2LydDUK2Tf+Av/8C++qzs+RI6RSSU63dIfVtkIWXNj//Ba3Oa43sBSvS2uhFsuuZ/Id/zjrDos95sBb57u6NharJDraYtICLEWt9rjP8mZRoZQjoy9J5TLLFrSpsF+e8dcqOzVlmVthPSGAs8IfFNJVeNxNeYRvls+tjV3ZyrIXm0zAJHIQ+QYUdp8XIsGvzEGzYlKj5Alq+aWeMTLScaSIrMbWw4YrisipUqvzWAuWwvTYtlSMfzDj1W2pmHzfagbq0b+swqxlNBmM3U6xlBDqHGdgYTIiAQiFEhJCtMBMEJCCFlGDxLIsoEKBwXHCI3ACIzwO4IomLrwaDHIWGH1UZHglgK5wbl8H2Dx4JHJwEYxQhXv2xIDVsWdGshdHwxolgUZQ4yVuNYrhZIYJlIBOqALcq6i54SHaq3CAKdRY105FbLDYQFwa3NqyrsS1YeQMaUT6Pk7hffWXIiXEk9o5g8XgXFisU4VtInxer+uQcpSTN5EZW5puODs9qBr/NBfskhyvMvBHe+9dnbLzruDkGqZPVADI1XMmQ==', 'base64');

const magic = [0x28, 0xb5, 0x2f, 0xfd];

/**
 * A zstd frame holding the bytes in raw (stored) blocks: a single-segment frame with a
 * four-byte content size, then one block for every blockSize bytes.
 */
export function stored(bytes, { blockSize = 100 } = {}) {
  const data = Buffer.from(bytes);
  const header = Buffer.from([...magic, 0xa0, 0, 0, 0, 0]);
  header.writeUInt32LE(data.length, 5);
  const parts = [header];
  const block = (content, last) => {
    const head = (content.length << 3) | (last ? 1 : 0);
    parts.push(Buffer.from([head & 0xff, (head >> 8) & 0xff, (head >> 16) & 0xff]), content);
  };
  if (data.length === 0) block(data, true);
  for (let at = 0; at < data.length; at += blockSize) block(data.subarray(at, at + blockSize), at + blockSize >= data.length);
  return Buffer.concat(parts);
}

/**
 * A frame from its header (the bytes after the magic number) and its blocks, each
 * [type, size, content, last]: type 0 is raw, 1 run-length, 2 compressed, 3 reserved. The
 * size is written as given, whatever the content is, so a test can build a malformed frame.
 */
export function frameOf(header, blocks) {
  const parts = [Buffer.from(magic), Buffer.from(header)];
  for (const [type, size, content, last] of blocks) {
    const head = (size << 3) | (type << 1) | (last ? 1 : 0);
    parts.push(Buffer.from([head & 0xff, (head >> 8) & 0xff, (head >> 16) & 0xff]), Buffer.from(content));
  }
  return Buffer.concat(parts);
}

/** A skippable frame: one of sixteen magic numbers, a four-byte size, and that many bytes. */
export function skippable(content, magicLow = 0x50) {
  const frame = Buffer.concat([Buffer.from([magicLow, 0x2a, 0x4d, 0x18, 0, 0, 0, 0]), Buffer.from(content)]);
  frame.writeUInt32LE(Buffer.byteLength(content), 4);
  return frame;
}

/**
 * A single-segment frame header that states contentSize in eight bytes, then one empty last
 * block. A single-segment frame's window is its content size.
 */
export function stating(contentSize) {
  const frame = Buffer.from([...magic, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x00, 0x00]);
  frame.writeBigUInt64LE(BigInt(contentSize), 5);
  return frame;
}

/**
 * A frame header that asks for a window of 2 to the power of windowLog bytes, then one
 * empty last block. Not single-segment, so the window comes from the descriptor byte.
 */
export function windowOf(windowLog) {
  return Buffer.from([...magic, 0x00, (windowLog - 10) << 3, 0x01, 0x00, 0x00]);
}

/**
 * A small frame that expands to count copies of one byte: run-length blocks of up to
 * 128 KiB each, four bytes a block. Single-segment, with a four-byte content size.
 */
export function repeated(byte, count) {
  const header = Buffer.from([...magic, 0xa0, 0, 0, 0, 0]);
  header.writeUInt32LE(count, 5);
  const parts = [header];
  const blockMax = 128 * 1024;
  for (let left = count; left > 0; left -= blockMax) {
    const size = Math.min(left, blockMax);
    const head = (size << 3) | 0x02 | (left <= blockMax ? 1 : 0);
    parts.push(Buffer.from([head & 0xff, (head >> 8) & 0xff, (head >> 16) & 0xff, byte]));
  }
  return Buffer.concat(parts);
}
