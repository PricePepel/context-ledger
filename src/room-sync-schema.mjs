// Card R3 (ADR-24): the version 9 tables (src/migrate-steps.mjs). Existing choices start the
// log in the order they were made.
export const roomSyncSchema = `
  CREATE TABLE IF NOT EXISTS ledger_origin (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    id TEXT NOT NULL CHECK (length(id) = 32)
  ) STRICT;
  INSERT OR IGNORE INTO ledger_origin (one, id) VALUES (1, lower(hex(randomblob(16))));
  CREATE TABLE IF NOT EXISTS room_choice_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    proposal_id TEXT NOT NULL,
    party TEXT NOT NULL,
    choice TEXT NOT NULL CHECK (choice IN ('confirm', 'reject'))
  ) STRICT;
  INSERT INTO room_choice_log (room_id, proposal_id, party, choice)
    SELECT room_id, proposal_id, party, choice FROM room_choices
    WHERE NOT EXISTS (SELECT 1 FROM room_choice_log) ORDER BY rowid;
  CREATE TRIGGER IF NOT EXISTS room_choices_log_insert AFTER INSERT ON room_choices BEGIN
    INSERT INTO room_choice_log (room_id, proposal_id, party, choice) VALUES (NEW.room_id, NEW.proposal_id, NEW.party, NEW.choice);
  END;
  CREATE TRIGGER IF NOT EXISTS room_choices_log_update AFTER UPDATE OF choice ON room_choices WHEN OLD.choice IS NOT NEW.choice BEGIN
    INSERT INTO room_choice_log (room_id, proposal_id, party, choice) VALUES (NEW.room_id, NEW.proposal_id, NEW.party, NEW.choice);
  END;
  CREATE TRIGGER IF NOT EXISTS room_choice_log_keep BEFORE UPDATE ON room_choice_log BEGIN
    SELECT RAISE(ABORT, 'room_choice_log is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS room_choice_log_keep_rows BEFORE DELETE ON room_choice_log BEGIN
    SELECT RAISE(ABORT, 'room_choice_log is append-only');
  END;
  -- Sessions that came in a parcel, kept when the full transcript later replaces the
  -- excerpts, so a room still knows which of its graphs was made here (Codex round 7).
  CREATE TABLE IF NOT EXISTS received_sessions (
    session_id TEXT PRIMARY KEY
  ) STRICT;
  INSERT OR IGNORE INTO received_sessions (session_id) SELECT session_id FROM session_excerpts;
  CREATE TRIGGER IF NOT EXISTS session_excerpts_received AFTER INSERT ON session_excerpts BEGIN
    INSERT OR IGNORE INTO received_sessions (session_id) VALUES (NEW.session_id);
  END;
  CREATE TRIGGER IF NOT EXISTS sessions_received_gone AFTER DELETE ON sessions BEGIN
    DELETE FROM received_sessions WHERE session_id = OLD.id;
  END;
  CREATE TABLE IF NOT EXISTS room_sync_self (
    room_id TEXT PRIMARY KEY REFERENCES rooms(id),
    party TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS synced_room_choices (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    seq INTEGER NOT NULL,
    proposal_id TEXT NOT NULL,
    party TEXT NOT NULL,
    choice TEXT NOT NULL CHECK (choice IN ('confirm', 'reject')),
    PRIMARY KEY (origin, room_id, seq)
  ) STRICT;
  -- The latest choice of each origin for each proposal and party, found by index (Codex round 7).
  CREATE INDEX IF NOT EXISTS synced_room_choices_latest ON synced_room_choices (origin, room_id, proposal_id, party, seq);
  CREATE TABLE IF NOT EXISTS synced_review_events (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    seq INTEGER NOT NULL,
    hash TEXT NOT NULL,
    prev TEXT NOT NULL,
    session_id TEXT NOT NULL,
    party TEXT NOT NULL,
    node_id TEXT NOT NULL,
    node_sha256 TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('approve', 'edit', 'reject')),
    label_json TEXT,
    reviewer TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    PRIMARY KEY (origin, room_id, seq)
  ) STRICT;
  -- Per node of a room's graph, each origin's latest event, found by index (Codex round 8).
  CREATE INDEX IF NOT EXISTS synced_review_events_latest ON synced_review_events (room_id, session_id, party, node_id, node_sha256, origin, seq);
  CREATE TABLE IF NOT EXISTS synced_links (
    origin TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    kind TEXT NOT NULL CHECK (kind IN ('choices', 'reviews')),
    seq INTEGER NOT NULL,
    link TEXT NOT NULL,
    hash TEXT,
    PRIMARY KEY (origin, room_id, kind, seq)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS synced_links_hash ON synced_links (origin, room_id, kind, hash);
  CREATE TABLE IF NOT EXISTS room_sync_peers (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    origin TEXT NOT NULL,
    got_choices INTEGER NOT NULL DEFAULT 0,
    got_reviews INTEGER NOT NULL DEFAULT 0,
    acked_choices INTEGER NOT NULL DEFAULT 0,
    acked_reviews INTEGER NOT NULL DEFAULT 0,
    heard INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, origin)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_sync_forgotten (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    origin TEXT NOT NULL,
    PRIMARY KEY (room_id, origin)
  ) STRICT;
`;
