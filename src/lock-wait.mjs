// Card H27: how long the ledger waits for another process's lock, and how long its HTTP
// clients wait for the ledger. No node:sqlite here, so the CLI and the MCP server can load
// it without the store.

// How long a connection waits for another process's lock before it fails with "database
// is locked". SQLite's busy handler is not fair: a waiter sleeps between tries (up to
// 100 ms), while writers that commit back to back take the lock again at once, so on a
// slow disk one process can lose every try for seconds although no single write is slow.
// With 5 s, Windows CI runners lost review appends that way. 30 s outlasts such a burst;
// a lock that is never released still fails, only later. SQLite counts the sleeps it asked
// for, so on Windows the real wait runs somewhat longer.
export const busyTimeoutMs = 30_000;

// An HTTP client of the ledger (the MCP server, the CLI) waits longer than the ledger may
// wait for a lock, so it does not report a failure for a write the ledger then commits.
// The 10 s above the lock wait cover the sleeps' overshoot and the write itself.
export const clientDeadlineMs = busyTimeoutMs + 10_000;
