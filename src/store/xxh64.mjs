// Card I4: the checksum of a zstd frame is the low 32 bits of XXH64 of its content, seed 0
// (RFC 8878, 3.1.1). The decoder the ledger uses does not check it, so the ledger does.
// Written with BigInt for 64-bit arithmetic: about 40 MiB a second, and only frames that
// carry a checksum pay for it (Codex writes none).
const mask = (1n << 64n) - 1n;
const prime1 = 11400714785074694791n;
const prime2 = 14029467366897019727n;
const prime3 = 1609587929392839161n;
const prime4 = 9650029242287828579n;
const prime5 = 2870177450012600261n;
const rotate = (value, bits) => ((value << bits) | (value >> (64n - bits))) & mask;
const round = (sum, input) => (rotate((sum + input * prime2) & mask, 31n) * prime1) & mask;

/** The low 32 bits of XXH64 of the bytes, as an unsigned number. */
export function xxh64Low32(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { length } = bytes;
  let at = 0;
  let hash;
  if (length >= 32) {
    let v1 = (prime1 + prime2) & mask;
    let v2 = prime2;
    let v3 = 0n;
    let v4 = (mask + 1n - prime1) & mask;
    for (; at + 32 <= length; at += 32) {
      v1 = round(v1, view.getBigUint64(at, true));
      v2 = round(v2, view.getBigUint64(at + 8, true));
      v3 = round(v3, view.getBigUint64(at + 16, true));
      v4 = round(v4, view.getBigUint64(at + 24, true));
    }
    hash = (rotate(v1, 1n) + rotate(v2, 7n) + rotate(v3, 12n) + rotate(v4, 18n)) & mask;
    for (const value of [v1, v2, v3, v4]) hash = ((hash ^ round(0n, value)) * prime1 + prime4) & mask;
  } else {
    hash = prime5;
  }
  hash = (hash + BigInt(length)) & mask;
  for (; at + 8 <= length; at += 8) {
    hash = (rotate(hash ^ round(0n, view.getBigUint64(at, true)), 27n) * prime1 + prime4) & mask;
  }
  if (at + 4 <= length) {
    hash = (rotate(hash ^ ((BigInt(view.getUint32(at, true)) * prime1) & mask), 23n) * prime2 + prime3) & mask;
    at += 4;
  }
  for (; at < length; at += 1) hash = (rotate(hash ^ ((BigInt(bytes[at]) * prime5) & mask), 11n) * prime1) & mask;
  hash ^= hash >> 33n;
  hash = (hash * prime2) & mask;
  hash ^= hash >> 29n;
  hash = (hash * prime3) & mask;
  hash ^= hash >> 32n;
  return Number(hash & 0xffffffffn);
}
