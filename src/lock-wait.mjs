// Card H27: how long a ledger connection waits for another process's lock before it fails
// with "database is locked". SQLite's busy handler is not fair: a waiter sleeps between
// tries (up to 100 ms), while a writer that commits back to back takes the lock again at
// once, and on a slow disk one write can also hold it long. Either way a waiter on a loaded
// Windows CI runner lost the lock for more than 5 s. SQLite counts the sleeps it asked for
// at each lock event, so on Windows the real wait runs somewhat longer.

// What openStore uses by default: a CLI command, a script or a test runs one job and
// can wait. A lock that is never released still fails, only later.
export const busyTimeoutMs = 30_000;

// What the server uses. It answers every request on one synchronous connection, so while
// it waits for a lock no other request is answered, and its clients (the console, the
// MCP server, the CLI) give up after 5 to 8 s. It keeps the 5 s it had, so no request
// blocks it longer than before H27. A request that meets a longer write still fails, and
// a client with a 5 s deadline may give up before the server answers.
export const serverBusyTimeoutMs = 5_000;
