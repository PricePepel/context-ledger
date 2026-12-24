import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { graphContext } from './context.mjs';
import { ConflictError, InputError } from './errors.mjs';
import { diffGraphs } from './diff.mjs';
import { checkSince } from './since.mjs';
import { graphPrefixLength, nodeLinkBundle } from './export.mjs';
import { mountArtifacts } from './artifacts.mjs';
import { mountCodeReviews } from './code-reviews.mjs';
import { mountReviews, nodeHashes } from './reviews.mjs';
import { canonicalPacket, isPartyGraph, packetCitations, resolveCitations, serializeGraphPacket, validateGraph } from './graph.mjs';
import { groundNodes } from './grounding.mjs';
import { busyTimeoutMs, serverBusyTimeoutMs } from './lock-wait.mjs';
import { defaultProject, migrate, refuseNewerSchema, schemaVersion } from './migrate.mjs';
import { byLine, checkParcel, compatibleTurns, sameTurn } from './parcel.mjs';
import { mountRooms, roomsSchema } from './rooms.mjs';
import { mountRoomSync } from './room-sync.mjs';
import { sourceName } from './text.mjs';
import { transcriptText } from './store/import-request.mjs';
import { parseTranscript, parseTranscriptFile, titleFor } from './store/transcript.mjs';

export { busyTimeoutMs, ConflictError, InputError, serverBusyTimeoutMs };

const secureDeleteModes = ['OFF', 'ON', 'FAST'];
// Journal modes in which a committed delete leaves no copy of the old pages behind.
// WAL keeps them in the main file until a checkpoint and in older frames, and PERSIST
// keeps the journal file, so a delete is refused there. The ledger never sets either.
const deleteJournalModes = new Set(['delete', 'truncate', 'memory', 'off']);

// A summary names its project by slug; project IDs stay inside the database.
// Card R1: excerpts is 1 for a session received in a parcel; summaryRow() turns that into
// excerpts: true and leaves the field out of every other summary.
const summaryColumns = 's.id, s.provider, s.source, s.title, s.message_count AS messageCount, p.slug AS project, '
  + 'EXISTS (SELECT 1 FROM session_excerpts e WHERE e.session_id = s.id) AS excerpts';
function summaryRow(row) {
  if (!row) return row;
  if (row.excerpts) row.excerpts = true;
  else delete row.excerpts;
  return row;
}
const sessionRows = 'sessions s LEFT JOIN projects p ON p.id = s.project_id';
const projectPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;


export function isProvider(value) {
  return value === 'claude' || value === 'codex';
}

/** A project slug: at most 64 lowercase letters, digits and single inner hyphens. */
export function isProjectSlug(value) {
  return typeof value === 'string' && value.length <= 64 && projectPattern.test(value);
}

export const projectSlugRule = 'project must be a slug of at most 64 lowercase letters, digits and single hyphens.';



function withSkipped(summary, skipped) {
  if (!skipped.count) return summary;
  return { ...summary, skipped: { count: skipped.count, lines: skipped.lines } };
}

function sessionFilter(query, provider, project) {
  const tokens = [...new Set(query.toLowerCase().split(/\s+/u).filter(Boolean))];
  const conditions = tokens.map(() => 'instr(s.search_text, ?) > 0');
  const values = [...tokens];
  if (provider) {
    conditions.push('s.provider = ?');
    values.push(provider);
  }
  if (project) {
    conditions.push('p.slug = ?');
    values.push(project);
  }
  return { conditions, values };
}

const whereClause = conditions => (conditions.length ? `WHERE ${conditions.join(' AND ')}` : '');

const searchTextFor = (title, messages) => [title, ...messages.map(message => message.text)].join('\n').toLowerCase();


/**
 * Opens the ledger. With readOnly (card P3c), the file must already exist at this build's
 * schema: the connection cannot create, migrate or write it, and an older or newer file is
 * refused with an error whose code is LEDGER_SCHEMA and whose version is the file's.
 * waitMs is how long it waits for another process's lock (card H27, src/lock-wait.mjs).
 */
export function openStore(path, { readOnly = false, waitMs = busyTimeoutMs } = {}) {
  // SQLite keeps busy_timeout in a 32-bit int and treats a larger value as 0, no wait at all.
  if (!Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > 2 ** 31 - 1) throw new TypeError('waitMs must be a whole number of milliseconds, at most 2^31 - 1.');
  if (!readOnly && path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const database = readOnly ? new DatabaseSync(path, { readOnly: true }) : new DatabaseSync(path);
  database.exec(`PRAGMA busy_timeout = ${waitMs}; PRAGMA foreign_keys = ON;`);
  // The version 0 tables, created under the migration's lock after its version check,
  // so a newer file is refused before any DDL. The migration then upgrades them.
  const bootstrap = () => database.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      message_count INTEGER NOT NULL,
      messages TEXT NOT NULL,
      search_text TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS graphs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id),
      payload TEXT NOT NULL
    ) STRICT;
    ${roomsSchema}
  `);
  try {
    if (readOnly) {
      const version = database.prepare('PRAGMA user_version').get().user_version;
      if (version !== schemaVersion) {
        throw Object.assign(new Error(`Ledger schema ${version}, not ${schemaVersion}.`), { code: 'LEDGER_SCHEMA', version });
      }
    } else {
      migrate(database, bootstrap);
    }
  } catch (error) {
    database.close();
    throw error;
  }
  // Card P3c review: a statement that fails to prepare (a damaged file, say) must not
  // leave the connection open, which on Windows keeps the file from being replaced.
  try {
    return storeOn(database);
  } catch (error) {
    database.close();
    throw error;
  }
}

/** The store's methods over an open, current-schema connection. */
function storeOn(database) {
  // A graph stored before G7 has no quoted or inferred marks, and a version 3 graph
  // stored before P2c no node hashes; publishing the same packet again adds them. The ID,
  // row and created_at stay as they were.
  const insertGraph = database.prepare(`
    INSERT INTO graphs (id, session_id, payload)
    VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET payload = excluded.payload
      WHERE json_valid(graphs.payload) AND (json_type(graphs.payload, '$.quotedNodeIds') IS NULL
        OR (json_extract(graphs.payload, '$.packet.version') = 3 AND json_type(graphs.payload, '$.nodeHashes') IS NULL))
  `);
  const getGraph = database.prepare('SELECT payload FROM graphs WHERE id = ?');
  const countCitingGraphs = database.prepare('SELECT count(*) AS graphs FROM graphs WHERE session_id = ?');
  const selectSessionGraphs = database.prepare('SELECT payload FROM graphs WHERE session_id = ?');
  // A key of the form l:<line> is what an upgrade from before message keys gave a turn
  // (schema version 3). A fresh import of the same file keys that turn by its UUID or hash.
  const legacyKey = key => key.startsWith('l:');
  /** The message keys the stored version 3 graphs of a session cite; a cited key must stay. */
  const keysCitedByGraphs = sessionId => {
    const keys = new Set();
    for (const { payload } of selectSessionGraphs.iterate(sessionId)) {
      const { packet } = JSON.parse(payload);
      if (packet.version === 3) for (const key of packetCitations(packet).keys) keys.add(key);
    }
    return keys;
  };
  const deleteSessionRow = database.prepare('DELETE FROM sessions WHERE id = ?');
  const readGraph = id => {
    const row = getGraph.get(id);
    if (row) return { id, ...JSON.parse(row.payload) };
  };
  // Schema version 1 adds the listing columns. Its triggers stamp created_at and party
  // on every new graph and room row, whichever build inserts it (src/migrate.mjs).
  // Card G11: two snapshots of one party's graph, older first.
  const diff = (id, fromId) => {
    const newer = readGraph(id);
    const older = readGraph(fromId);
    if (!newer || !older) return;
    if (!isPartyGraph(newer.packet) || !isPartyGraph(older.packet) || newer.packet.party !== older.packet.party) {
      throw new InputError('Both graphs must be version 2 or 3 graphs of the same party.');
    }
    return diffGraphs(older, newer);
  };
  // Card P2a (ADR-7a): a graph's project is the project of the session it cites.
  const selectGraphProject = database.prepare(`
    SELECT p.slug AS project FROM graphs g JOIN sessions s ON s.id = g.session_id LEFT JOIN projects p ON p.id = s.project_id
    WHERE g.id = ?
  `);
  const graphProject = id => selectGraphProject.get(id)?.project ?? null;
  const graphOrder = database.prepare('SELECT rowid AS n FROM graphs WHERE id = ?');
  const rooms = mountRooms(database, readGraph, graphProject);
  const artifacts = mountArtifacts(database, defaultProject);
  const reviews = mountReviews(database, readGraph);
  const roomSync = mountRoomSync(database, readGraph, rooms.getRoom);

  // Version 2 adds projects and sessions.project_id. Version 3 adds one messages row per
  // turn; sessions.messages is still written for builds from before versions. Sessions are
  // read from rows; only the version 3 step and the older-build trigger read the column.
  const insert = database.prepare(`
    INSERT INTO sessions (id, provider, source, title, message_count, messages, search_text, project_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `);
  const insertMessage = database.prepare(`
    INSERT INTO messages (session_id, seq, line, role, text_json, key, author_json, recipient_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const writeRows = (id, messages) => {
    for (const [seq, message] of messages.entries()) {
      // Paths are JSON string literals, like the text, because SQLite cuts a string at a NUL.
      insertMessage.run(id, seq, message.line, message.role, JSON.stringify(message.text), message.key,
        message.role === 'agent' ? JSON.stringify(message.author) : null,
        message.role === 'agent' ? JSON.stringify(message.recipient) : null);
    }
  };
  // Card I3: the copy in sessions.messages, for builds from before versions, leaves agent
  // turns out: those builds know only user and assistant turns.
  const legacyCopy = messages => JSON.stringify(messages.filter(message => message.role !== 'agent')
    .map(({ role, text, line }) => ({ role, text, line })));
  const deleteRows = database.prepare('DELETE FROM messages WHERE session_id = ?');
  const refreshSession = database.prepare('UPDATE sessions SET message_count = ?, messages = ?, search_text = ? WHERE id = ?');
  const selectSummary = database.prepare(`SELECT ${summaryColumns} FROM ${sessionRows} WHERE s.id = ?`);
  const getSummary = { get: id => summaryRow(selectSummary.get(id)) };
  // Card R1 (ADR-19): the mark of a session that holds only received excerpts.
  const markExcerpts = database.prepare(`
    INSERT INTO session_excerpts (session_id, received_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT (session_id) DO NOTHING
  `);
  const unmarkExcerpts = database.prepare('DELETE FROM session_excerpts WHERE session_id = ?');
  const completeSession = database.prepare(`
    UPDATE sessions SET provider = ?, source = ?, title = ?, message_count = ?, messages = ?, search_text = ? WHERE id = ?
  `);
  const selectMessages = database.prepare('SELECT role, text_json, line, key, author_json, recipient_json FROM messages WHERE session_id = ? ORDER BY seq');
  // Plain objects, as the JSON column gave. The text is a JSON string literal, because
  // node:sqlite cuts a string at a NUL when reading and replaces lone surrogates when
  // binding; the JSON form keeps every turn exactly as imported.
  const readMessages = id => selectMessages.all(id).map(({ role, text_json: text, line, key, author_json: author, recipient_json: recipient }) => (
    role === 'agent'
      ? { role, author: JSON.parse(author), recipient: JSON.parse(recipient), text: JSON.parse(text), line, key }
      : { role, text: JSON.parse(text), line, key }));
  // The summary and the messages come from one snapshot (card F1, Codex round 7): read in two
  // statements, a session deleted and imported again between them could pair one project's
  // summary with another's messages. A savepoint works inside a transaction and outside one.
  const readDetail = id => {
    database.exec('SAVEPOINT read_detail');
    try {
      const row = getSummary.get(id);
      if (row) return { ...row, messages: readMessages(id) };
    } finally {
      database.exec('RELEASE read_detail');
    }
  };
  const insertProject = database.prepare(`
    INSERT INTO projects (id, slug, name, created_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT (slug) DO NOTHING
  `);
  const projectId = database.prepare('SELECT id FROM projects WHERE slug = ?');

  // A list cursor is a row ID from an earlier page, resolved to its rowid at query time.
  const cursors = {
    sessions: database.prepare('SELECT rowid FROM sessions WHERE id = ?'),
    graphs: database.prepare('SELECT rowid FROM graphs WHERE id = ?'),
  };
  const before = (table, after) => {
    if (after === undefined || after === null) return null;
    const row = cursors[table].get(after);
    if (!row) throw new InputError('Unknown cursor.');
    return row.rowid;
  };
  const page = (rows, limit) => ({ rows: rows.slice(0, limit), next: rows.length > limit ? rows[limit - 1].id : null });
  const selectGraphs = database.prepare(`
    SELECT g.id, g.session_id AS sessionId, s.title AS sessionTitle, g.party, p.slug AS project,
      CASE WHEN json_valid(g.payload) THEN json_extract(g.payload, '$.packet.version') END AS version,
      g.created_at AS createdAt,
      CASE WHEN json_valid(g.payload) THEN json_array_length(g.payload, '$.packet.nodes') END AS nodes,
      CASE WHEN json_valid(g.payload) THEN json_array_length(g.payload, '$.packet.edges') END AS edges,
      CASE WHEN json_valid(g.payload) THEN coalesce(json_array_length(g.payload, '$.packet.links'), 0) END AS links
    FROM graphs g LEFT JOIN sessions s ON s.id = g.session_id LEFT JOIN projects p ON p.id = s.project_id
    WHERE ($sessionId IS NULL OR g.session_id = $sessionId)
      AND ($party IS NULL OR g.party = $party)
      AND ($project IS NULL OR p.slug = $project)
      AND ($before IS NULL OR g.rowid < $before)
    ORDER BY g.rowid DESC LIMIT $n
  `);
  // A current file opens without the lock, so a newer build may have upgraded it while
  // the statements above were prepared. Refuse it now rather than hand out the store.
  // (An upgrade after this point, while the store is open, is not detected.) openStore
  // closes the connection when this throws (card P3c review: closing here too threw
  // ERR_INVALID_STATE and hid this error).
  refuseNewerSchema(database);

  /**
   * Card I3: a Codex file imported before agent messages were read gains them when it is
   * imported again. Its ID stays, and every turn it had is matched by line, role and text
   * and keeps its key, an l:<line> key from the version 3 copy included, so graphs that
   * cite it hold. A session whose turns would change in any other way is left as it is.
   * Runs inside save's transaction.
   */
  function addAgentTurns(id, messages, searchText) {
    const old = readMessages(id);
    const atLine = new Map(messages.map(message => [message.line, message]));
    const same = message => atLine.get(message.line)?.role === message.role && atLine.get(message.line).text === message.text;
    if (messages.some(message => message.role === 'agent') && !old.some(message => message.role === 'agent')
        && old.length < messages.length && old.every(same)) {
      const keyAt = new Map(old.map(message => [message.line, message.key]));
      const merged = messages.map(message => (keyAt.has(message.line) ? { ...message, key: keyAt.get(message.line) } : message));
      // A new turn's key could equal an old one only by a hash collision; leave the session as it is then.
      if (new Set(merged.map(message => message.key)).size === merged.length) {
        deleteRows.run(id);
        writeRows(id, merged);
        refreshSession.run(merged.length, legacyCopy(merged), searchText, id);
      }
    }
  }

  const excerptsMismatch = 'This ledger holds excerpts received from another machine under this transcript\'s ID, '
    + 'and the file\'s lines do not match them. Nothing was changed.';
  const keyClash = 'A graph received from another machine cites one line of this transcript by the key the file gives '
    + 'another line, so the file was not imported. Nothing was changed.';

  /**
   * Card R1 (ADR-19): the full transcript of a session that so far held only excerpts
   * received in a parcel. The whole session replaces them; a line the excerpts had keeps
   * its key when a stored graph cites that key, so the graph holds, and otherwise takes the
   * file's own key; the mark is removed. Every excerpt must
   * be a turn of the file: the same line and role, and the same text or that text with
   * values replaced by redaction markers (sameTurn). Any other file is refused, so text
   * someone else sent is never swapped for different text without a word. Runs inside
   * save's transaction.
   */
  function completeExcerpts(id, provider, name, messages, title, searchText) {
    const old = readMessages(id);
    const atLine = new Map(messages.map(message => [message.line, message]));
    if (!old.every(message => atLine.has(message.line) && sameTurn(message, atLine.get(message.line)))) throw new ConflictError(excerptsMismatch);
    // A key that came in a parcel and that no stored graph cites by key is only a
    // placeholder, legacy or not: a parcel's keys are not checked against any file, so the
    // file's own key replaces it (Codex review of the refresh, rounds 2 and 3).
    const cited = keysCitedByGraphs(id);
    const kept = old.filter(message => cited.has(message.key));
    const keyAt = new Map(kept.map(message => [message.line, message.key]));
    const merged = messages.map(message => (keyAt.has(message.line) ? { ...message, key: keyAt.get(message.line) } : message));
    // A key a received graph cites can be the file's key of another line: a version 3
    // parcel's keys are checked only against the lines it carries. The file is refused,
    // with that reason, rather than the graph losing its citation (accepted in the Codex
    // review of the refresh, round 4: it needs a forged parcel and changes nothing).
    if (new Set(merged.map(message => message.key)).size !== merged.length) throw new ConflictError(keyClash);
    deleteRows.run(id);
    writeRows(id, merged);
    completeSession.run(provider, name, title, merged.length, legacyCopy(merged), searchText, id);
    unmarkExcerpts.run(id);
  }

  /**
   * Stores a parsed transcript, or returns the session these bytes already are. The whole
   * decision runs under one write lock (card R1 review), so a parcel another process
   * receives cannot arrive between the look and the write: a new session is inserted,
   * received excerpts are completed, and a session imported before gains agent turns.
   */
  function save(id, provider, name, project, { messages, skipped }) {
    const title = titleFor(messages);
    const searchText = searchTextFor(title, messages);
    database.exec('BEGIN IMMEDIATE');
    let pending = true;
    try {
      const stored = getSummary.get(id);
      if (!stored) {
        insertProject.run(randomBytes(16).toString('hex'), project, project);
        // Rows first: the foreign key is deferred, and a session inserted with rows
        // already in place is left alone by the trigger for older builds.
        writeRows(id, messages);
        insert.run(id, provider, name, title, messages.length, legacyCopy(messages), searchText, projectId.get(project).id);
      } else if (stored.excerpts) {
        completeExcerpts(id, provider, name, messages, title, searchText);
      } else {
        addAgentTurns(id, messages, searchText);
      }
      const summary = getSummary.get(id);
      database.exec('COMMIT');
      pending = false;
      return withSkipped(summary, skipped);
    } finally {
      if (pending) database.exec('ROLLBACK');
    }
  }

  // The messages a packet is checked against, the check and the insert run under one write
  // lock, so a parcel or an import in another process cannot re-key an excerpt between the
  // check and the insert (Codex review of the R1 refresh, round 6). receiveParcel already
  // holds the lock when it publishes.
  let holdingWriteLock = false;
  function publishUnderLock(packet) {
    const sessionId = packet?.sessionId;
    if (typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/u.test(sessionId)) {
      throw new InputError('Graph requires a valid transcript session ID.');
    }
    if (!getSummary.get(sessionId)) throw new InputError('Graph transcript session not found.');

    // P1c: the messages come from their rows; G7 grounds each node in them.
    const messages = readMessages(sessionId);
    const sourceLines = messages.map(message => message.line);
    // P2a: a link must stay in the project of the session this graph cites.
    // A session or graph without a resolved project matches nothing (P2a review).
    const project = getSummary.get(sessionId).project ?? null;
    // P2b: version 3 cites this session's messages by key and this project's artifacts.
    const options = {
      lookupGraph: id => readGraph(id),
      sameProject: id => project !== null && graphProject(id) === project,
      messageKeys: messages.map(message => message.key),
      hasArtifact: id => artifacts.artifactInProject(id, project),
    };
    validateGraph(packet, sourceLines, options);
    // Derive from the canonical form so derived ID lists follow its order.
    const ordered = canonicalPacket(packet);
    const derived = validateGraph(ordered, sourceLines, options);
    const canonical = serializeGraphPacket(ordered);
    const id = createHash('sha256').update(canonical).digest('hex');
    // P2b: a version 3 graph stores what its citations resolved to, so every reader
    // gets lines (and artifacts) without parsing keys again; G7 grounds on those lines.
    let citations;
    if (ordered.version === 3) {
      const lineAt = new Map(messages.map(message => [message.key, message.line]));
      citations = resolveCitations(ordered, key => lineAt.get(key), id => artifacts.getArtifact(id));
    }
    const linesOf = citations ? node => citations.find(entry => entry.id === node.id).lines : undefined;
    // P2c: and the hash a person approves or rejects, per node.
    const versionThree = citations ? { citations, nodeHashes: nodeHashes(ordered) } : {};
    const payload = { packet: JSON.parse(canonical), ...derived, ...versionThree, ...groundNodes(ordered, messages, linesOf) };
    try {
      insertGraph.run(id, sessionId, JSON.stringify(payload));
    } catch (error) {
      // Another connection deleted the session after it was read above.
      if (/FOREIGN KEY constraint failed/u.test(error?.message)) throw new InputError('Graph transcript session not found.');
      throw error;
    }
    return { id, ...JSON.parse(getGraph.get(id).payload) };
  }

  const store = {
    /**
     * Stores a transcript in a project (the default one when none is named), creating
     * the project on first use. The session ID depends only on the provider and the
     * bytes, so bytes already stored return the stored session, in the project it
     * already has; nothing is moved or created (docs/evals/P1b.md, P1b). Card I4: the
     * bytes are the transcript's text, also when it arrives zstd-compressed (transcriptText).
     */
    importTranscript(input) {
      const { provider, source } = input ?? {};
      const project = input?.project ?? defaultProject;
      if (!isProvider(provider)) throw new InputError('Choose Claude Code or Codex as the provider.');
      const transcript = transcriptText(input);
      const name = sourceName(source);
      if (!isProjectSlug(project)) throw new InputError('P' + projectSlugRule.slice(1));
      const id = createHash('sha256').update(`${provider}\0`).update(transcript).digest('hex');
      // Parsed before the duplicate check, so a repeated import reports the same skipped lines.
      return save(id, provider, name, project, parseTranscript(transcript, provider, id));
    },

    /**
     * Card I1: import a transcript file by path, read as a stream; see parseTranscriptFile.
     * Like importTranscript, it stores into the named project or the default one.
     */
    async importTranscriptFile(input, options) {
      const { provider, path } = input ?? {};
      const project = input?.project ?? defaultProject;
      if (!isProvider(provider)) throw new InputError('Choose Claude Code or Codex as the provider.');
      const name = sourceName(path);
      if (!isProjectSlug(project)) throw new InputError('P' + projectSlugRule.slice(1));
      const { id, ...parsed } = await parseTranscriptFile(path, provider, options);
      return save(id, provider, name, project, parsed);
    },

    list(query, provider, project) {
      const { conditions, values } = sessionFilter(query, provider, project);
      return database.prepare(`SELECT ${summaryColumns} FROM ${sessionRows} ${whereClause(conditions)} ORDER BY s.rowid DESC`).all(...values)
        .map(summaryRow);
    },

    /** One page of list(), newest first; next is the last ID shown when more rows match. */
    listSessionsPage({ query, provider, project, limit, after }) {
      const { conditions, values } = sessionFilter(query, provider, project);
      const rowid = before('sessions', after);
      if (rowid !== null) {
        conditions.push('s.rowid < ?');
        values.push(rowid);
      }
      const rows = database.prepare(`SELECT ${summaryColumns} FROM ${sessionRows} ${whereClause(conditions)} ORDER BY s.rowid DESC LIMIT ?`)
        .all(...values, limit + 1).map(summaryRow);
      const { rows: sessions, next } = page(rows, limit);
      return { sessions, next };
    },

    /** Published graphs, newest first, optionally for one session, party and/or project (P2a). */
    listGraphs({ sessionId = null, party = null, project = null, limit, after }) {
      const rows = selectGraphs.all({ $sessionId: sessionId, $party: party, $project: project, $before: before('graphs', after), $n: limit + 1 });
      const { rows: graphs, next } = page(rows, limit);
      return { graphs, next };
    },

    /** A summary and its messages in order, each with its stable key. */
    get(id) {
      return readDetail(id);
    },

    /**
     * Delete one imported session: true when it was deleted, false when there is no
     * such session. Refused with a ConflictError while any graph cites it; rooms refer
     * to graphs, so a session in a room is refused through its graph. The whole
     * transcript, its title and its search text are in this one row.
     */
    deleteSession(id) {
      // SQLite leaves deleted rows' bytes in free space unless secure_delete is on.
      // Turn it on for this delete only, so the transcript text is overwritten.
      const previous = database.prepare('PRAGMA secure_delete').get().secure_delete;
      database.exec('PRAGMA secure_delete = ON');
      try {
        // IMMEDIATE takes the write lock first, so no graph can cite the session
        // between the check and the delete.
        database.exec('BEGIN IMMEDIATE');
        let deleted = false;
        try {
          if (getSummary.get(id)) {
            const { graphs } = countCitingGraphs.get(id);
            if (graphs > 0) {
              throw new ConflictError(`This session is cited by ${graphs} ${graphs === 1 ? 'graph' : 'graphs'}, so it cannot be deleted.`, { graphs });
            }
            const { journal_mode: journalMode } = database.prepare('PRAGMA journal_mode').get();
            if (!deleteJournalModes.has(journalMode)) {
              throw new ConflictError(`This ledger database uses journal mode ${journalMode}, so a delete could leave copies of the transcript in the file. Deleting needs the default rollback journal.`, { journalMode });
            }
            deleted = deleteSessionRow.run(id).changes === 1;
          }
          database.exec('COMMIT');
        } catch (error) {
          database.exec('ROLLBACK');
          throw error;
        }
        return deleted;
      } finally {
        database.exec(`PRAGMA secure_delete = ${secureDeleteModes[previous] ?? 'OFF'}`);
      }
    },

    publishGraph(packet) {
      if (holdingWriteLock) return publishUnderLock(packet);
      database.exec('BEGIN IMMEDIATE');
      holdingWriteLock = true;
      let pending = true;
      try {
        const graph = publishUnderLock(packet);
        database.exec('COMMIT');
        pending = false;
        return graph;
      } finally {
        holdingWriteLock = false;
        if (pending) database.exec('ROLLBACK');
      }
    },

    getGraph: readGraph,

    /**
     * Card R1 (ADR-19): store a checked parcel (parcel.mjs) in one transaction, so a
     * parcel that fails any check changes nothing. The session keeps the sender's ID.
     * A new session holds the parcel's lines and is marked as excerpts. Excerpts already
     * here gain the lines they lack. A session imported here from its file stays as it is,
     * and the parcel's lines must be in it. A line both have must be the same turn: the
     * same key, line and role, and the same text or one a redaction of the other
     * (sameTurn). Then the artifacts are registered in the parcel's project and the graph
     * is published as any graph is; its ID must be the one the parcel names. Returns the
     * stored graph, the session's summary and how many lines were added.
     */
    receiveParcel(parcel) {
      // Checked here too, so no caller can store a parcel that was not checked.
      const { project, session, graph } = checkParcel(parcel);
      const name = sourceName(session.source);
      // A version 1 or 2 graph cites lines, so the keys its parcel carries are checked
      // against nothing and could be any other line's real key. Its lines are stored under
      // the placeholder l:<line>, which no other line can hold, and a version 3 parcel or the
      // full transcript supplies the real key later (Codex review of the refresh, round 5).
      const incoming = (graph.packet.version === 3 ? [...session.messages] : session.messages.map(message => ({ ...message, key: `l:${message.line}` })))
        .sort(byLine);
      database.exec('BEGIN IMMEDIATE');
      holdingWriteLock = true;
      let pending = true;
      try {
        const stored = getSummary.get(session.id);
        let added = 0;
        if (!stored) {
          const title = titleFor(incoming);
          insertProject.run(randomBytes(16).toString('hex'), project, project);
          // Rows first, as an import writes them (see save).
          writeRows(session.id, incoming);
          insert.run(session.id, session.provider, name, title, incoming.length, legacyCopy(incoming),
            searchTextFor(title, incoming), projectId.get(project).id);
          markExcerpts.run(session.id);
          added = incoming.length;
        } else {
          if (stored.provider !== session.provider || stored.project !== project) {
            throw new ConflictError('This ledger has the parcel\'s session under another provider or project, so the parcel was not stored.');
          }
          const old = readMessages(session.id);
          const byKey = new Map(old.map(message => [message.key, message]));
          const byLineHere = new Map(old.map(message => [message.line, message]));
          const lines = new Set(old.map(message => message.line));
          // Two sources may key one turn differently: one may be legacy (l:<line>, see
          // legacyKey), and a line-cited parcel's keys are checked against nothing. A version
          // 3 graph cites the key, so excerpts here whose key no stored graph cites take the
          // parcel's key. A version 1 or 2 graph cites only lines, so its keys are not
          // evidence: the turn on the same line is the same turn and the key already here is
          // kept (Codex review of the refresh, rounds 3 and 4).
          const citesLines = graph.packet.version !== 3;
          let citedHere;
          const rekey = new Map();
          const fresh = [];
          for (const message of incoming) {
            let have = byKey.get(message.key);
            const onLine = have ? undefined : byLineHere.get(message.line);
            if (onLine && !citesLines && stored.excerpts
              && !(citedHere ??= keysCitedByGraphs(session.id)).has(onLine.key)) {
              have = onLine;
              rekey.set(onLine.line, message.key);
            } else if (onLine && citesLines && (legacyKey(onLine.key) || legacyKey(message.key))) {
              have = onLine;
            }
            // Against a transcript imported here, the parcel shows the turn or a redaction
            // of it. Of two sets of excerpts, either may be the more redacted one.
            const same = have && (stored.excerpts ? compatibleTurns(message, have) : sameTurn(message, have));
            if (have ? !same : lines.has(message.line) || !stored.excerpts) {
              throw new ConflictError('The parcel\'s lines do not match the session of the same ID in this ledger, so the parcel was not stored.');
            }
            if (!have) fresh.push(message);
          }
          if (fresh.length > 0 || rekey.size > 0) {
            const rekeyed = old.map(message => (rekey.has(message.line) ? { ...message, key: rekey.get(message.line) } : message));
            const merged = [...rekeyed, ...fresh].sort(byLine);
            const title = titleFor(merged);
            deleteRows.run(session.id);
            writeRows(session.id, merged);
            completeSession.run(stored.provider, stored.source, title, merged.length, legacyCopy(merged), searchTextFor(title, merged), session.id);
            added = fresh.length;
          }
        }
        for (const artifact of parcel.artifacts) artifacts.insertArtifact({ ...artifact, project });
        // Said here, in words a person can act on; validateGraph would refuse it too.
        const linked = Array.isArray(graph.packet.links) ? graph.packet.links.map(link => link?.graph) : [];
        if (linked.some(id => typeof id === 'string' && !readGraph(id))) {
          throw new InputError('This graph links to a graph that is not in this ledger. Receive that graph first.');
        }
        const published = store.publishGraph(graph.packet);
        if (published.id !== graph.id) throw new InputError('The parcel\'s graph ID does not match its packet.');
        const summary = getSummary.get(session.id);
        database.exec('COMMIT');
        pending = false;
        return { graph: published, session: summary, added };
      } finally {
        holdingWriteLock = false;
        if (pending) database.exec('ROLLBACK');
      }
    },

    diffGraphs: diff,

    ...rooms,

    ...artifacts,

    ...reviews,
    ...roomSync,
    // Card CR1: code-review threads that an author and a reviewer both read and write.
    ...mountCodeReviews(database),

    close() {
      database.close();
    },

    /** Card G12: one or more graphs as one node-link file for code-graph tools; undefined if one is unknown. */
    exportGraphs(ids) {
      const graphs = ids.map(readGraph);
      if (graphs.some(graph => !graph)) return;
      const prefixes = new Set(graphs.map(graph => graph.id.slice(0, graphPrefixLength)));
      if (prefixes.size !== graphs.length && new Set(ids).size === ids.length) {
        throw new InputError('Two of these graphs share the first 16 characters of their IDs; export them apart.');
      }
      // Only the transcript's file name is needed, so the summary row, not its messages.
      return nodeLinkBundle(graphs, graph => getSummary.get(graph.packet.sessionId));
    },

    /** Card A4: with since, an older graph of the same party, the briefing holds only what changed. */
    getGraphContext(id, { question, budget, since } = {}) {
      const graph = readGraph(id);
      if (!graph) return;
      const older = since === undefined ? undefined
        : checkSince(graph, readGraph(since), { project: graphProject, order: graphId => graphOrder.get(graphId).n });
      return graphContext(graph, readDetail(graph.packet.sessionId), { lookupGraph: readGraph, question, budget, since: older });
    },
  };
  return store;
}
