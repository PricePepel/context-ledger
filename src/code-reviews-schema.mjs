// Card CR1: the version 10 tables (src/migrate-steps.mjs). A code-review thread is a card of
// a project; its rounds, findings and status events are append-only, so the brief is a fold
// of what was written and nothing in it is edited in place.
const keep = table => `
  CREATE TRIGGER IF NOT EXISTS ${table}_keep BEFORE UPDATE ON ${table} BEGIN
    SELECT RAISE(ABORT, '${table} is append-only');
  END;
  CREATE TRIGGER IF NOT EXISTS ${table}_keep_rows BEFORE DELETE ON ${table} BEGIN
    SELECT RAISE(ABORT, '${table} is append-only');
  END;`;

export const codeReviewsSchema = `
  CREATE TABLE IF NOT EXISTS code_review_rounds (
    id INTEGER PRIMARY KEY,
    project TEXT NOT NULL,
    card TEXT NOT NULL,
    round INTEGER NOT NULL CHECK (round >= 1),
    reviewer TEXT NOT NULL,
    head_commit TEXT NOT NULL,
    base_commit TEXT,
    summary TEXT,
    recorded_at TEXT NOT NULL,
    UNIQUE (project, card, round)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS code_review_findings (
    round_id INTEGER NOT NULL REFERENCES code_review_rounds(id),
    number INTEGER NOT NULL CHECK (number >= 1),
    severity TEXT NOT NULL CHECK (severity IN ('high', 'medium', 'low')),
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    file TEXT,
    line INTEGER,
    repeats TEXT,
    PRIMARY KEY (round_id, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS code_review_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    round_id INTEGER NOT NULL,
    number INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'fixed', 'disputed', 'wontfix', 'duplicate')),
    commit_sha TEXT,
    note TEXT,
    actor TEXT NOT NULL,
    at TEXT NOT NULL,
    FOREIGN KEY (round_id, number) REFERENCES code_review_findings(round_id, number)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS code_review_rounds_project ON code_review_rounds (project);
  CREATE INDEX IF NOT EXISTS code_review_events_finding ON code_review_events (round_id, number);
  ${keep('code_review_rounds')}
  ${keep('code_review_findings')}
  ${keep('code_review_events')}
`;
