// Card I4: how the library page reads the file a person chose. It loads before app.js,
// which calls transcriptContent when the import form is sent.
//
// Codex keeps finished sessions zstd-compressed (.jsonl.zst). Such a file starts with the
// zstd magic number, 28 B5 2F FD, or with a skippable frame's, 5x 2A 4D 18 (isZstd in
// src/store/zstd.mjs); its name is not looked at. It is sent as its bytes in base64 and the
// ledger decompresses it, so nothing here needs a decoder. Any other file is sent as text,
// as before.

/** The file's bytes as base64. */
function base64Of(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // A data URL is "data:<type>;base64,<bytes>".
    reader.addEventListener('load', () => resolve(reader.result.slice(reader.result.indexOf(',') + 1)));
    reader.addEventListener('error', () => reject(new Error('The file could not be read.')));
    reader.readAsDataURL(file);
  });
}

/** The part of an import request that holds the transcript: { transcript } or { zstd }. */
async function transcriptContent(file) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const zstd = head.length === 4 && ((head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd)
    || (head[0] >= 0x50 && head[0] <= 0x5f && head[1] === 0x2a && head[2] === 0x4d && head[3] === 0x18));
  return zstd ? { zstd: await base64Of(file) } : { transcript: await file.text() };
}
