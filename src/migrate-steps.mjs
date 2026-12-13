// Schema steps from version 8 on, kept out of src/migrate.mjs so that file stays within its
// size budget (card H18). They run inside the transaction migrate() holds, after the steps
// before them, and each checks the schema itself, so they are safe to repeat.
import { codeReviewsSchema } from './code-reviews-schema.mjs';
import { roomSyncSchema } from './room-sync-schema.mjs';

/** Steps 8 and later for a file at `version`. */
export function laterSteps(database, version) {
  if (version < 8) {
    // Card R1 (ADR-19): a session received in a parcel holds only the lines a shared
    // graph cites. A side table, so sessions and its triggers stay as they are; the row
    // goes with its session when that is deleted.
    database.exec(`
      CREATE TABLE IF NOT EXISTS session_excerpts (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        received_at TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version = 8;
    `);
  }
  // Card R3 (ADR-24): a log of room choices, and what other machines sent, kept apart.
  if (version < 9) database.exec(`${roomSyncSchema} PRAGMA user_version = 9;`);
  // Card CR1: code-review threads, the memory an author and a reviewer of a card share.
  if (version < 10) database.exec(`${codeReviewsSchema} PRAGMA user_version = 10;`);
}
