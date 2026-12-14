// Card I4: the transcript of an import request (POST /api/import, importTranscript), which
// arrives as text or, for a zstd-compressed file, as the file's bytes in base64.
import { InputError } from '../errors.mjs';
import { inflateSync, isZstd } from './zstd.mjs';

// Card I4: what a transcript sent over HTTP may be once decompressed, in UTF-8 bytes: the
// bound a plain transcript has there (the 8 MiB request limit of src/server.mjs).
export const maxInflatedRequestBytes = 8 * 1024 * 1024;
// A request is decompressed in one go on the server's thread, a decoder call for each
// frame, so the number of frames is bounded too. Codex writes one frame a file.
export const maxRequestFrames = 1000;
// And the decoder's work with them (src/store/zstd.mjs, fileWork): a request's text is at
// most 8 MiB, which the decoder reads in about a tenth of a second, so a request made to
// stall it is stopped after a few seconds at most.
const requestWork = { moveBytes: 2 * 1024 * 1024 * 1024, baseMs: 500, storedMs: 250, textMs: 125, movedMs: 500, timedMs: 0.25 };

/**
 * Card I4: the transcript text of an import request. It is sent as text (transcript), or,
 * for a zstd-compressed file, as the file's bytes in base64 (zstd). Those are decompressed
 * and decoded as a browser's File.text() decodes a plain file (UTF-8, a leading byte-order
 * mark dropped, bad bytes replaced), so the session ID is the plain file's.
 * The provider is the caller's to check first: the size sentence names it.
 */
export function transcriptText(input, { limit = maxInflatedRequestBytes } = {}) {
  const { provider, transcript, zstd } = input ?? {};
  if (zstd === undefined) {
    if (typeof transcript !== 'string') throw new InputError('Transcript must be JSONL text.');
    return transcript;
  }
  if (transcript !== undefined) throw new InputError('Send the transcript as text or as zstd bytes, not both.');
  // Standard base64 with its padding, as a browser writes it. Buffer skips what it cannot
  // read, so the bytes are written back and compared; a pattern over megabytes of text can
  // overflow the stack.
  const bytes = typeof zstd === 'string' ? Buffer.from(zstd, 'base64') : null;
  if (bytes === null || bytes.toString('base64') !== zstd) throw new InputError('A compressed transcript must be sent as base64.');
  if (!isZstd(bytes)) throw new InputError('The zstd field must hold a zstd-compressed transcript.');
  const commandLine = `Import the file from the command line: import --provider ${provider} <file>`;
  const tooLarge = `This compressed transcript is over 8 MiB once decompressed, the limit for an import through the browser. ${commandLine}`;
  const tooManyFrames = `This compressed transcript has more than 1,000 zstd frames, more than an import through the browser reads. ${commandLine}`;
  return new TextDecoder('utf-8').decode(inflateSync(bytes, { limit, tooLarge, frames: maxRequestFrames, tooManyFrames, work: requestWork }));
}
