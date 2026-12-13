// Card H20a: the JSONL transcript parser, moved from store.mjs without changes. It turns
// a Claude Code or Codex transcript into messages with stable keys (P1c), streams large
// files (I1), skips unreadable lines (I2) and keeps Codex agent messages once (I3). Card I4:
// a zstd-compressed transcript is decompressed first, so its text, ID and lines are the
// plain file's.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { InputError } from '../errors.mjs';
import { inflate, inflateSync, isZstd, maxInflatedFileBytes } from './zstd.mjs';
// A record UUID as Claude Code writes it. Anything else gets a line-hash key.
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const codexContextKinds = new Set([
  'agents_md.instructions',
  'environments.environment_context',
  'additional_content.codex_apps_open_page',
  'skills.selected_skill_instructions',
]);

function isCodexContext(text, kind) {
  if (codexContextKinds.has(kind)) return true;
  if (typeof kind === 'string' && kind.startsWith('user.')) return false;

  // Older rollouts omit per-block metadata, so check complete reserved envelopes.
  const value = text.trim();
  return /^<(environment_context|user_instructions|turn_aborted)>[\s\S]*<\/\1>$/u.test(value)
    || /^# AGENTS\.md instructions(?: for [^\r\n]+)?\r?\n\r?\n<INSTRUCTIONS>[\s\S]*<\/INSTRUCTIONS>$/u.test(value);
}

// Card I3: an agent path is short; anything else is shown as unknown.
const agentPath = value => (typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : 'unknown');

/**
 * A Codex multi-agent message between two agents, such as /root and /root/worker. Codex
 * writes it in two forms: the model-facing response_item of type agent_message, with
 * input_text and encrypted_content blocks, and the rollout's own inter_agent_communication
 * record, with plain content and an optional encrypted_content. Only plain text is kept;
 * encrypted content is never imported. null means the record is neither form.
 */
function agentMessageAt(record, line) {
  const payload = record?.payload;
  let text;
  if (record?.type === 'response_item' && payload?.type === 'agent_message' && Array.isArray(payload.content)) {
    text = payload.content.filter(block => block?.type === 'input_text' && typeof block.text === 'string')
      .map(block => block.text).join('\n');
  } else if (record?.type === 'inter_agent_communication' && typeof payload?.content === 'string') {
    text = payload.content;
  } else {
    return null;
  }
  if (!text.trim()) return undefined;
  return { role: 'agent', author: agentPath(payload.author), recipient: agentPath(payload.recipient), text, line };
}

/**
 * The same delivery written in both Codex forms on adjacent records: opposite forms, and
 * the same original paths and text. Two records of one form are two deliveries.
 */
const bothForms = (previous, record, message) => previous?.message.text === message.text
  && previous.record.type !== record.type
  && previous.record.payload.author === record.payload.author
  && previous.record.payload.recipient === record.payload.recipient;

function messageAt(record, provider, line) {
  if (provider === 'codex') {
    const agent = agentMessageAt(record, line);
    if (agent !== null) return agent;
  }
  const message = provider === 'claude' ? record?.message : record?.payload;
  const role = message?.role;
  if (role !== 'user' && role !== 'assistant') return;

  if (provider === 'claude' && (record.type !== role || record.isMeta === true)) return;
  if (provider === 'codex' && (record.type !== 'response_item' || message.type !== 'message')) return;

  const content = message.content;
  const blockType = provider === 'claude' ? 'text' : role === 'user' ? 'input_text' : 'output_text';
  let text;
  if (provider === 'claude' && typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    const codexUser = provider === 'codex' && role === 'user';
    const contentKinds = message.internal_chat_message_metadata_passthrough?.content_item_kinds;
    const kinds = Array.isArray(contentKinds) && contentKinds.length === content.length ? contentKinds : [];
    text = content
      .filter((block, index) => block?.type === blockType && typeof block.text === 'string'
        && (!codexUser || !isCodexContext(block.text, kinds[index])))
      .map(block => block.text)
      .join('\n');
  }

  if (text?.trim()) return { role, text, line };
}

// How many skipped line numbers an import reports; the count covers all of them.
const skippedLinesShown = 10;

/** h: and 32 hex characters of sha256(session ID NUL line NUL the raw line), per docs/architecture.md section 4. */
function lineKey(sessionId, line, rawLine) {
  return 'h:' + createHash('sha256').update(`${sessionId}\0${line}\0`).update(rawLine).digest('hex').slice(0, 32);
}

// Card I1: what one session may hold, in UTF-8 bytes. The message budget counts each
// message as stored (text, role, line and JSON syntax), so it bounds many small messages
// as well as a few large ones. A line longer than the line limit is skipped like an
// unreadable one, before it is ever joined.
export const maxMessageBytes = 64 * 1024 * 1024;
export const maxLineBytes = 64 * 1024 * 1024;

/**
 * The supported messages of a transcript, each with its stable key (P1c): u:<uuid> for the
 * first Claude record with a given UUID, otherwise a line-hash key, so a turn without a
 * UUID, or one that repeats a UUID, keeps its line and gets a key of its own.
 *
 * Card I2: a line that is not JSON (often a last line cut off while the agent was still
 * writing) is skipped and counted instead of rejecting the whole file. Messages keep their
 * line numbers in the file, so citations stay true. A file with no readable line at all is
 * still refused, since it is not JSONL.
 *
 * Card I1: the parser takes one line at a time, so a file can be read as a stream. A file's
 * session ID is its hash, known only at the end, so until then a message that needs a
 * line-hash key keeps its raw line, and finish() computes the keys.
 */
function transcriptParser(provider) {
  const messages = [];
  // The count covers every skipped line; only the first few line numbers are kept.
  const skipped = { count: 0, lines: [] };
  // Card I3: the agent message on the previous readable record, if there was one.
  let previousAgent = null;
  const skip = line => {
    // Card I3: records on either side of a skipped line are not adjacent.
    previousAgent = null;
    skipped.count += 1;
    if (skipped.lines.length < skippedLinesShown) skipped.lines.push(line);
  };
  const uuids = new Set();
  let readable = 0;
  let line = 0;
  let bytes = 0;
  return {
    /** One line of the file, in order, without its line break. */
    add(rawLine) {
      line += 1;
      const value = rawLine.trim();
      if (!value) {
        // Card I3: only records on adjacent lines can be one delivery in two forms.
        previousAgent = null;
        return;
      }

      let record;
      try {
        record = JSON.parse(value);
      } catch {
        skip(line);
        return;
      }
      readable += 1;
      const message = messageAt(record, provider, line);
      const agent = message?.role === 'agent' ? { record, message } : null;
      const repeat = agent && bothForms(previousAgent, record, message);
      // A dropped repeat ends its pair: the record after it starts a new delivery.
      previousAgent = repeat ? null : agent;
      // A delivery written in both Codex forms, one right after the other, is kept once.
      if (!message || repeat) return;
      bytes += Buffer.byteLength(JSON.stringify(message), 'utf8') + 1;
      if (bytes > maxMessageBytes) {
        throw new InputError('This transcript has more than 64 MiB of messages, more than one session can hold.');
      }
      const uuid = provider === 'claude' ? record.uuid : undefined;
      // UUIDs compare without case, so a repeat in another spelling is still a repeat.
      const fresh = typeof uuid === 'string' && uuidPattern.test(uuid) && !uuids.has(uuid.toLowerCase());
      if (fresh) uuids.add(uuid.toLowerCase());
      messages.push(fresh ? { ...message, key: 'u:' + uuid } : { ...message, rawLine });
    },
    /** A line too long to read; it counts as unreadable. */
    skipLine() {
      line += 1;
      skip(line);
    },
    /** The messages with their keys, once the session ID is known. */
    finish(sessionId) {
      if (readable === 0 && skipped.count) throw new InputError(`Invalid JSONL at line ${skipped.lines[0]}.`);
      if (messages.length === 0) throw new InputError('No supported conversation messages found.');
      const keyed = messages.map(({ rawLine, ...message }) => (
        rawLine === undefined ? message : { ...message, key: lineKey(sessionId, message.line, rawLine) }
      ));
      return { messages: keyed, skipped };
    },
  };
}

// Card I4: what a transcript sent over HTTP may be once decompressed, in UTF-8 bytes: the
// bound a plain transcript has there (the 8 MiB request limit of src/server.mjs).
export const maxInflatedRequestBytes = 8 * 1024 * 1024;
const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

/**
 * Card I4: the transcript text of an import request. It is sent as text (transcript), or,
 * for a zstd-compressed file, as the file's bytes in base64 (zstd). Those are decompressed
 * and decoded as a browser's File.text() decodes a plain file (UTF-8, a leading byte-order
 * mark dropped, bad bytes replaced), so the session ID is the plain file's.
 */
export function transcriptText(input, { limit = maxInflatedRequestBytes } = {}) {
  const { provider, transcript, zstd } = input ?? {};
  if (zstd === undefined) {
    if (typeof transcript !== 'string') throw new InputError('Transcript must be JSONL text.');
    return transcript;
  }
  if (transcript !== undefined) throw new InputError('Send the transcript as text or as zstd bytes, not both.');
  if (typeof zstd !== 'string' || !base64Pattern.test(zstd)) throw new InputError('A compressed transcript must be sent as base64.');
  const bytes = Buffer.from(zstd, 'base64');
  if (!isZstd(bytes)) throw new InputError('The zstd field must hold a zstd-compressed transcript.');
  const tooLarge = 'This compressed transcript is over 8 MiB once decompressed, the limit for an import through the browser. '
    + `Import the file from the command line: import --provider ${provider} <file>`;
  return new TextDecoder('utf-8').decode(inflateSync(bytes, { limit, tooLarge }));
}

/**
 * Card I4: a file's chunks, decompressed when the file starts with the zstd magic number.
 * The name is not looked at: JSONL text cannot start with those four bytes.
 */
async function* transcriptBytes(chunks, inflateLimit) {
  const iterator = chunks[Symbol.asyncIterator]();
  try {
    // The first four bytes can come in more than one chunk.
    const first = [];
    let length = 0;
    let ended = false;
    while (length < 4 && !ended) {
      const next = await iterator.next();
      if (next.done) {
        ended = true;
      } else {
        first.push(next.value);
        length += next.value.length;
      }
    }
    const head = Buffer.concat(first, length);
    async function* whole() {
      if (head.length) yield head;
      if (ended) return;
      for (let next = await iterator.next(); !next.done; next = await iterator.next()) yield next.value;
    }
    if (isZstd(head)) yield* inflate(whole(), { limit: inflateLimit });
    else yield* whole();
  } finally {
    // The reader stopped early or failed: end the file's stream too, as for await would.
    await iterator.return?.();
  }
}

export function parseTranscript(transcript, provider, sessionId) {
  const parser = transcriptParser(provider);
  for (const rawLine of transcript.split('\n')) parser.add(rawLine);
  return parser.finish(sessionId);
}

/**
 * Card I1: parse a transcript file as a stream, so a file far larger than the 8 MiB HTTP
 * limit never sits in memory whole. The text is decoded the way a browser File.text()
 * decodes it (UTF-8, a leading byte-order mark dropped, bad bytes replaced), so the
 * session ID matches a browser import of the same file. Card I4: a zstd-compressed file is
 * decompressed as it is read, and everything after that sees the decompressed bytes.
 */
export async function parseTranscriptFile(path, provider, { lineLimit = maxLineBytes, inflateLimit = maxInflatedFileBytes } = {}) {
  const unreadable = () => new InputError('Cannot read the transcript file.');
  const notAFile = () => new InputError('The transcript must be a regular file.');
  // The path is checked before it is opened, so a FIFO or device is never opened; the
  // descriptor is checked again in case the path was swapped in between.
  let info;
  try {
    info = await stat(path);
  } catch {
    throw unreadable();
  }
  if (!info.isFile()) throw notAFile();

  let file;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    throw unreadable();
  }
  const closeQuietly = () => file.close().catch(() => {});

  const hash = createHash('sha256').update(`${provider}\0`);
  const parser = transcriptParser(provider);
  const decoder = new TextDecoder('utf-8');
  // The current line, as fragments joined once it ends; dropped if it passes the limit.
  let fragments = [];
  let length = 0;
  let tooLong = false;
  const append = piece => {
    if (tooLong || !piece) return;
    length += Buffer.byteLength(piece, 'utf8');
    if (length > lineLimit) {
      tooLong = true;
      fragments = [];
    } else {
      fragments.push(piece);
    }
  };
  const endLine = () => {
    if (tooLong) parser.skipLine();
    else parser.add(fragments.join(''));
    fragments = [];
    length = 0;
    tooLong = false;
  };
  const take = text => {
    hash.update(text);
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      append(text.slice(start, end));
      endLine();
      start = end + 1;
    }
    append(text.slice(start));
  };
  try {
    if (!(await file.stat()).isFile()) throw notAFile();
    try {
      const chunks = transcriptBytes(file.createReadStream({ autoClose: false }), inflateLimit);
      for await (const chunk of chunks) take(decoder.decode(chunk, { stream: true }));
    } catch (error) {
      throw error instanceof InputError ? error : unreadable();
    }
  } catch (error) {
    throw error instanceof InputError ? error : unreadable();
  } finally {
    await closeQuietly();
  }
  take(decoder.decode());
  endLine();
  const id = hash.digest('hex');
  return { id, ...parser.finish(id) };
}

export function titleFor(messages) {
  const first = messages.find(message => message.role === 'user') ?? messages[0];
  // The first 120 code points with runs of white space as one space, read only as far as
  // needed, so a title never ends in half of a surrogate pair and a huge message is not copied.
  const title = [];
  let space = false;
  for (const character of first.text.trim()) {
    if (/\s/u.test(character)) {
      space = true;
      continue;
    }
    if (space) title.push(' ');
    space = false;
    if (title.length >= 120) break;
    title.push(character);
    if (title.length >= 120) break;
  }
  return title.join('');
}
