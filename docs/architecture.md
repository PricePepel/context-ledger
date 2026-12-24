# Ledger Handover v1: target architecture

Status: proposed, 2026-11-06. Inputs: [product plan](https://github.com/PricePepel/context-ledger/blob/product/v1/docs/strategy/product-plan.md), [engineering gaps](https://github.com/PricePepel/context-ledger/blob/product/v1/docs/strategy/research-engineering-gaps.md) (both on `product/v1`), [handoff](handoff.md), [evals](evals.md).

> **Landed on `main` 2026-11-17 (card P1, design part).** The text below is the 2026-11-06 design from `product/v1`, unchanged except for these links. It stays a proposal: "accepted" in section 9 means accepted once P1's owner approves the pull request that lands it. Until ADR-003 is decided (card P1a), no new runtime dependency is added. Section 11 lists where `main` has moved since the design was written. **P1a proposes revising ADR-003 (§5.1).** Every mention of better-sqlite3 below (the §3 diagram, the §5 table and its mitigations, the supply-chain row in §6, the §7 store row and the §10 driver gate) is the original 2026-11-06 plan. While P1a is pending, the original stands. Once the user approves P1a, §5.1 supersedes those passages: they stay only as the record of the earlier plan, better-sqlite3 is not a dependency, and FTS5-only behaviour in §§4, 6 and 7 applies only where FTS5 is present. If P1a is rejected, §5.1 is removed, ADR-003 in §9 goes back to its original entry, and the lifecycle text that refers to §5.1 (this note, the sentence on newer builds in the paragraph below it, §4's store-managed index block and `fts_pending`, and the FTS5 clauses in §6) returns to the original design. **P1g (§20, proposed) goes further:** with Node 24.15 or later required (ADR-21), ADR-21a makes FTS5 required and replaces §5.1's optional index once card P1j ships its migration.

Checked locally on 2026-11-06: Node 22.14.0's `node:sqlite` bundles SQLite 3.47.2 built without FTS3, FTS4, FTS5 or R-Tree. `CREATE VIRTUAL TABLE t USING fts5(x)` fails with `no such module: fts5`. That result was the reason for the original ADR-003; §5.1 records newer builds that do have FTS5.

## 1. Constraints

- Transcripts are client IP and may hold credentials. v1 sends nothing over the network; only the agency-delivered export bundle leaves the machine.
- Every claim cites a stored message or repo artifact and is approved by a named human.
- Vendor formats are undocumented. Parsers detect the format version and fail closed on anything unknown.
- `npx` install on Windows, macOS and Linux with minimal, prebuilt dependencies.
- Team and hosted interfaces are fixed now; implementations come later.

## 2. System context

```mermaid
flowchart LR
  dev[Agency developer] -->|runs| agents[Claude Code / Codex]
  agents -->|writes JSONL| files[(local transcript files)]
  files -.->|read only on explicit import| L[Ledger Handover, local]
  agents <-->|stdio MCP| L
  reviewer[Agency reviewer] -->|loopback UI: approve, edit, redact| L
  L -->|signed bundle, delivered by agency| client[Client]
  client -->|ledger verify or openssl| bundle[(bundle + manifest.sig)]
  L -.->|stage 2+: event sync| relay[Relay / hosted tier]
  vendor[Vendor] -.->|offline signed license| L
```

## 3. Components

```mermaid
flowchart TB
  subgraph Interfaces
    CLI[CLI] --- HTTP[Loopback HTTP + UI] --- MCP[stdio MCP]
  end
  subgraph Core[createLedger application service]
    ING[Ingest pipeline] --> AD[Adapters per provider x format version]
    PKT[Packet engine: graph v2]
    APR[Approval: event fold + export gate]
    RED[Redaction + excerpt clearance]
    EXP[Export bundle] --> SIG[Ed25519 sign / verify]
    LIC[License check, Pro]
  end
  subgraph Ports[Storage ports]
    REPO[(Repos + EventLog)]
    IDX[(SearchIndex)]
    BLOB[(BlobStore)]
  end
  Interfaces --> Core --> Ports
  REPO --- DB[(better-sqlite3, WAL)]
  IDX --- FTS[(FTS5)]
  BLOB --- FS[(data dir)]
```

**Ingest adapters.** An adapter is `{ provider, detect(headLines) -> formatVersion | null, parse(lineStream) -> AsyncIterable<Record> }`, registered by `(provider, formatVersion)`.
- Detection fingerprints the first records (Claude `version`/`uuid`, Codex `session_meta.payload.cli_version`). An unknown fingerprint raises `UnsupportedFormatError` and writes nothing.
- Parsing streams through `readline` with a 16 MiB line cap, so disk import skips the 8 MiB HTTP limit (gap 3).
- Today's `messageAt` and Codex filters become the `v1` adapters. Each format version gets a contract fixture.

**Incremental import.** `sources` stores `bytes_read` and the `prefix_sha256` of those bytes. On re-import, a matching prefix means only the tail is parsed. A mismatch means the file was rewritten, and the import fails with `TranscriptRewrittenError` instead of remapping IDs.

**Ledger core.** `createLedger({ dataDir, driver })` is the only code that touches storage. The CLI, HTTP and MCP call it in-process. The CLI no longer needs a server (gap 7), and the server becomes `createServer(ledger)` (gap 6).

**Packet engine.** Graph v2 is project-scoped. Node IDs are stable slugs. A citation is either `{ session, message, range? }` or `{ artifact }`. Validation runs cheapest first:
1. Ajv schema.
2. Referential: every citation resolves, and sidechain or compact-summary messages are never primary evidence.
3. Structural: the existing edge and cycle checks.
4. Derived: ready actions and current decisions.

Version ID = SHA-256 of canonical JSON (idempotent retries). Each node has a `node_sha256` over kind, label, status and citations.

**Approval workflow.** Review state is a fold over the append-only `events` table: `node.approved`, `node.edited`, `node.rejected`, `excerpt.cleared`, `packet.exported` and `key.rotated`.
- Approvals bind to a `node_sha256`. On re-publish, unchanged nodes keep approval and changed nodes reset.
- Export is allowed only when every node's latest decision approves its current hash, and every excerpt has a hash-matched `excerpt.cleared`.

**Redaction** works on cited excerpts, never on whole sessions.
- Detectors: regex for cloud keys, GitHub, Slack, Stripe and JWT tokens, PEM blocks, connection strings, emails, IPs and home paths, plus an entropy check (20 or more characters at 4.0 or more bits per character).
- The reviewer sees a diff, adjusts it and clears each excerpt.
- Any unresolved hit blocks export.

**Export bundle.** The builder accepts only cleared excerpts and approved nodes and has no handle on the message repository, so uncited text cannot reach the bundle. Output is a deterministic directory and stored-mode zip:
- `index.html`: no JavaScript, and a CSP meta tag of `default-src 'none'` with hashed styles.
- `packet.md` and `packet.json`
- `manifest.json`, `manifest.sig` and `VERIFY.txt`

**Signing.** `manifest.json` holds each file's SHA-256 and size, the packet and version IDs, the event-log head hash, the reviewers, the key ID and the time. It is serialized with RFC 8785 (JCS) and signed with raw Ed25519 from `node:crypto`, so signing adds no dependency.
- `ledger verify <bundle> --key <fingerprint>` checks the signature and every file hash. `VERIFY.txt` gives the OpenSSL 3 equivalent (`pkeyutl -verify -rawin`).
- The trust anchor is the key fingerprint, published out of band (in the SOW or `/.well-known/ledger-keys.json`).
- A signature proves authorship and integrity, not completeness.

**Interfaces.**
- **CLI:** everything, plus `serve`, `open` and `doctor`.
- **HTTP and UI:** browse and review.
- **stdio MCP:** `ledger_search`, `ledger_handoff` and `ledger_graph_read` are read-only. `ledger_import` ingests only paths the user names, and `ledger_graph_publish` writes drafts. No MCP tool can approve, clear, sign or export.

## 4. Data model

**Identity.**
- **Session:** `<provider>:<provider session UUID>`. From Claude `sessionId` or Codex `session_meta.payload.id`; fallback `h:` plus SHA-256 of the first non-empty line, which appends never change.
- **Message key:** `u:<record uuid>` where one exists (Claude). Otherwise (Codex `response_item`s) it is `h:` plus 32 hex characters of `sha256(sessionId \0 line \0 rawLineBytes)`. The line is part of the hash so identical "ok" turns stay distinct.
- **Duplicate UUIDs:** if the bytes are identical (a resumed session), the record is skipped. If the bytes differ, the import fails with `ConflictingRecordError`.
- **Citation ID:** `<sessionId>/<key>`. `messages.id` is only the FTS rowid and is never exported. File and line stay on every message, so v1 line citations still resolve.

```sql
-- migrations/0001_init.sql: one transaction, then PRAGMA user_version = 1
-- also: schema_migrations(version, name, sha256, applied_at); settings(key, value) for token hash, license, max_seen_time
CREATE TABLE projects (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  client TEXT, retention_days INTEGER, created_at TEXT NOT NULL) STRICT;
CREATE TABLE sources (id INTEGER PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE,
  provider TEXT NOT NULL, format_version TEXT NOT NULL, file_name TEXT NOT NULL,
  bytes_read INTEGER NOT NULL, prefix_sha256 TEXT NOT NULL, imported_at TEXT NOT NULL) STRICT;
CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE,
  provider TEXT NOT NULL, provider_session_id TEXT NOT NULL, legacy_id TEXT UNIQUE, title TEXT NOT NULL,
  started_at TEXT, message_count INTEGER NOT NULL DEFAULT 0, UNIQUE (provider, provider_session_id)) STRICT;
CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE,
  key TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  text TEXT NOT NULL, source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE,
  source_line INTEGER NOT NULL, record_sha256 TEXT NOT NULL, flags INTEGER NOT NULL DEFAULT 0, -- 1 sidechain, 2 compact
  ts TEXT, UNIQUE (session_id, key), UNIQUE (session_id, seq)) STRICT;
CREATE TABLE fts_pending (message_id INTEGER PRIMARY KEY) STRICT; -- §5.1: rows written while the FTS5 index could not be updated
CREATE TABLE artifacts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('commit','pr','file')), repo TEXT NOT NULL, ref TEXT NOT NULL,
  UNIQUE (project_id, kind, repo, ref)) STRICT;
CREATE TABLE actors (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('human','agent')),
  display_name TEXT NOT NULL, public_key TEXT) STRICT;
CREATE TABLE packets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE,
  title TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
CREATE TABLE packet_versions (id TEXT PRIMARY KEY, packet_id TEXT NOT NULL REFERENCES packets ON DELETE CASCADE,
  seq INTEGER NOT NULL, schema_version INTEGER NOT NULL, payload TEXT NOT NULL,
  published_by TEXT NOT NULL REFERENCES actors, created_at TEXT NOT NULL, UNIQUE (packet_id, seq)) STRICT;
CREATE TABLE nodes (version_id TEXT NOT NULL REFERENCES packet_versions ON DELETE CASCADE, node_id TEXT NOT NULL,
  kind TEXT NOT NULL, label TEXT NOT NULL, node_sha256 TEXT NOT NULL, PRIMARY KEY (version_id, node_id)) STRICT, WITHOUT ROWID;
CREATE TABLE citations (version_id TEXT NOT NULL, node_id TEXT NOT NULL,
  message_id INTEGER REFERENCES messages, artifact_id TEXT REFERENCES artifacts,
  char_start INTEGER, char_end INTEGER, is_primary INTEGER NOT NULL,
  FOREIGN KEY (version_id, node_id) REFERENCES nodes ON DELETE CASCADE,
  CHECK ((message_id IS NULL) <> (artifact_id IS NULL))) STRICT;
CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
  packet_id TEXT NOT NULL REFERENCES packets ON DELETE CASCADE, actor_id TEXT NOT NULL REFERENCES actors,
  type TEXT NOT NULL, target TEXT, payload TEXT NOT NULL, prev_hash TEXT, hash TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
CREATE TABLE purge_guard (project_id TEXT PRIMARY KEY) STRICT; -- non-empty only inside a purge transaction
CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events WHEN NOT EXISTS (SELECT 1 FROM purge_guard)
  BEGIN SELECT RAISE(ABORT, 'append-only'); END;
CREATE TABLE signing_keys (id TEXT PRIMARY KEY, label TEXT NOT NULL, public_key_pem TEXT NOT NULL,
  private_key_pem_enc TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT) STRICT;
CREATE TABLE exports (id TEXT PRIMARY KEY, packet_id TEXT NOT NULL REFERENCES packets ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES packet_versions, key_id TEXT NOT NULL REFERENCES signing_keys,
  bundle_sha256 TEXT NOT NULL, manifest TEXT NOT NULL, signature TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
```

Under §5.1 the full-text index is not part of this migration. The store creates it, only where FTS5 is available, and keeps it in sync itself. (**ADR-21a, §20, proposed:** once P1j ships, a migration creates the index over decoded text with triggers, and `fts_pending` goes.)

```sql
-- store-managed, created on an open that finds FTS5 (§5.1); never in a migration, no triggers
CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2');
INSERT INTO messages_fts(messages_fts, rank) VALUES ('secure-delete', 1);
```

**What the schema enforces:**
- `citations.message_id` has no cascade, so retention cannot remove a cited message.
- Events are immutable. Each one stores `hash = sha256(prev_hash ‖ JCS(event))`. This catches partial or accidental tampering, though not a determined owner of the file, and the signed manifest freezes the head hash.
- `provider` has no `CHECK` constraint. The adapter registry validates it, so a new provider doesn't need a table rebuild (gap 4).

**Migrations.**
- Forward-only numbered SQL files ship in the package. Each runs in one transaction, records its checksum and bumps `PRAGMA user_version`.
- `VACUUM INTO 'backups/ledger-v<N>.sqlite'` runs before migrating. Backups expire after 7 days or on purge.
- A database newer than the code fails with `SchemaTooNewError`. Constraint changes use SQLite's 12-step rebuild.
- `0002_import_v0` turns today's `sessions` and `graphs` into legacy sessions. `legacy_id` keeps the existing `sessions.id` unchanged, which is `sha256(provider, a NUL, the decoded transcript text)` (the design first wrote `sha256(provider \0 file)`; corrected by P1a), and keys become `l:<line>`, so v1 packets still validate. Re-importing the same bytes reproduces that hash and links the legacy session to its UUID session.
- Postgres migrations live in `migrations/pg/`. One repository contract suite runs against both databases.

## 5. Storage decision and interface

| Option | FTS5 | Install | Verdict |
|---|---|---|---|
| `node:sqlite` (Node 22.14) | No (checked) | Zero deps; experimental | Rejected for v1 |
| `better-sqlite3` | Compiled in | Prebuilt binaries for Node LTS on win-x64, darwin-x64/arm64, linux-x64/arm64 | **Chosen.** Stable synchronous API close to `DatabaseSync`; `better-sqlite3-multiple-ciphers` is the SQLCipher path |
| Our own inverted index on `node:sqlite` | Hand-rolled | Zero deps | Rejected: ~70M posting rows at 1.2M messages, far larger than FTS5 doclists |
| sql.js (wasm) | Yes | Zero native | Rejected: whole database in memory, no WAL |
| Require a newer Node whose SQLite has FTS5 | Not confirmed | Forces a Node upgrade | Revisit once `node:sqlite` is stable. Taken up by ADR-21 (§20, proposed) |

Search is a v1 feature, and without FTS5 it has no ranking, snippets or acceptable latency at the §7 target. The native-binary risk is contained three ways:
- `ledger doctor` names the platform on a load failure.
- The wave-5 clean-VM install eval on 3 OSes is the gate.
- A `node:sqlite` test driver stays in CI with `LIKE` search and a named "degraded search" warning, so the port is tested on two engines.

Open sets WAL, `busy_timeout = 5000`, `foreign_keys = ON` and `secure_delete = ON`; CLI and server share the file through short single-writer transactions.

### 5.1 Storage engine decision, revisited (card P1a, 2026-11-17)

**Proposed: stay on `node:sqlite`.** ADR-003 chose better-sqlite3 because Node 22.14's `node:sqlite` had no FTS5. That reason no longer holds for current Node 22 builds:

| Build | SQLite | FTS5 | Source |
| --- | --- | --- | --- |
| Node 22.14.0, win32-x64 (local) | 3.47.2 | no | `tests/sqlite-fts5-probe.test.mjs` |
| Node 22.23.4, linux-x64 (CI, `setup-node` 22) | 3.53.4 | yes | the same probe, [CI run 44253667145](https://github.com/PricePepel/context-ledger/actions/runs/44253667145), 2026-11-17 |
| Node 22.19.0, linux-x64 | — | no | public report: colbymchenry/codegraph#1532 (not checked here) |
| Node 22.22.2, platform not stated | — | yes | public report: openclaw/openclaw#62328 (not checked here) |

These are capability checks of particular builds. They suggest, but do not prove, that FTS5 arrived in a 22.x release after 22.19, so the code must probe rather than trust a version number.

- **Decision:** keep `node:sqlite` and add no runtime dependency. At open, probe FTS5 with `CREATE VIRTUAL TABLE … USING fts5` on an in-memory database.
- **FTS5 is an optional index, never part of the canonical schema** (review round 1, high), so one database stays readable and writable on builds with and without FTS5. (**ADR-21a, §20, proposed,** replaces this bullet, its sub-bullets and the fallback and "degraded search" bullets after them once P1j ships: FTS5 becomes required, and the index moves into a migration with triggers.)
  - Migrations never create it. The store creates `messages_fts` only when the probe finds FTS5, and no trigger on `messages` refers to it, since a trigger naming a missing module would break every write on a build without FTS5.
  - The store indexes message rows itself, with no watermark over `messages.id`: that is a plain `INTEGER PRIMARY KEY`, and SQLite can reuse a deleted row's ID (review round 2, medium). Instead, every message insert made while the index cannot be updated (no FTS5 in this build, but an index exists from an earlier one) also adds the row's ID to an ordinary `fts_pending` table, in the same transaction as the insert.
  - A process with FTS5 drains `fts_pending` whenever it may be behind, not only at open (review round 3, medium): at open; for each indexed search, inside one write transaction that drains and then runs the `MATCH` query, so the search sees one snapshot that includes every message committed before it began (review round 4, medium); and inside the transaction of each delete or purge, before it issues FTS5 `delete` commands. Draining indexes those rows from `messages` and removes them from `fts_pending` in one transaction, so index changes and their bookkeeping commit together. This covers a module-free CLI appending while an FTS5 server has the same file open. The check is one indexed lookup when the table is empty. Because a delete drains first, the FTS5 `delete` command is only ever issued for rows that are indexed, with the text they were indexed with (messages are never edited in place). Deletes are refused on a build without FTS5 while an index exists (below), so a pending ID cannot be deleted and reused before it is drained.
  - When no index exists yet, nothing is logged. The first open with FTS5 builds the whole index from `messages` and empties `fts_pending` in the same transaction. A missing or damaged index is dropped and rebuilt the same way.
  - Deletion and purge with FTS5 (review round 2, high): with no triggers, nothing cascades into the index. In the same transaction as the canonical delete, and before the message rows go, the store removes each one from the index with FTS5's `delete` command and the row's original text (`INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', id, text)`), as an external-content table requires. FTS5 `optimize` runs afterwards only when an index exists.
  - Deletion and purge on a build without FTS5, when an index exists from an earlier build: the index still holds tokens of the deleted text, and it cannot be edited without the module. Such a delete is refused with a message naming the fix (open on an FTS5 build, or rebuild without the index). With no index, a delete needs nothing more.
  - The same applies to the automatic deletes in §6 (review round 3, medium). A scheduled retention run that is blocked this way deletes nothing, records a "blocked" run with its reason and the number of messages it would have removed, and the server, CLI and `ledger doctor` show that until a run succeeds. An evidence-only export still writes its bundle, but reports that the cleanup after it did not run, and why. It also records the export's pending cleanup (its project and the cited messages to keep) in `settings`, and every later retention run that can update the index carries out recorded cleanups before its own `retention_days` pass, clearing each record in the same transaction as its deletes (review round 4, medium).
  - Tests, in the card that builds this (P1c and its follow-up): a forced-fallback switch covers the application's branches, but it cannot prove downgrade compatibility, because SQLite still has the module registered (review round 2, medium). So the same database must also be reopened on a genuinely module-free build (Node 22.14.0, which CI can pin in its own job): search it, append to it, and check that delete and purge are refused; then reopen on an FTS5 build and check that the pending rows were indexed and nothing was missed. Fresh opens, upgrades, and purge in both modes are covered too.
- **The fallback search contract** (review rounds 1 and 2) is today's, unchanged: a session matches when every distinct whitespace-separated term, lowercased, appears somewhere in the session's lowercased title or message text (across messages, not within one); results are sessions in descending session `rowid` order (most recently imported first), paged by the same cursor of the last ID shown; the optional provider filter applies as today; an empty or whitespace-only query matches every session the filter allows; and there is no ranking or snippet. §7's latency targets apply only with FTS5. With FTS5, search returns ranked message hits with snippets.
- The server, CLI and `ledger doctor` name the "degraded search" mode. `doctor` tells the user to rerun its capability check after upgrading Node, rather than naming a version. CI keeps a switch that forces the fallback, so both paths stay tested.
- **Why not better-sqlite3:** it is a native addon per platform and Node ABI. Prebuilt binaries cover the common targets, but where none fits, `npm install` falls back to compiling from source, which is the riskiest part of an `npx` install on three systems (the wave-5 gate). It would also be a second runtime dependency, which AGENTS.md allows only with an approved ADR. Its synchronous API is close to `node:sqlite`'s, so switching later stays cheap if `node:sqlite` proves unstable or too slow.
- **Still open:** the same probe on Windows and macOS CI runners (P5a, #38, runs Node suites on all three, so its first run after this lands records them); and whether `package.json` should require a minimum Node 22.x once the first release with FTS5 is known. **Answered since:** CI run [46516044178](https://github.com/PricePepel/context-ledger/actions/runs/46516044178) (2026-11-30) reports Node 22.23.5 with SQLite 3.54.1 and FTS5 on linux-x64, win32-x64 and darwin-arm64. P1g (§20, proposed) answers the second question with Node 24.15 or later on an LTS line. P1h repeats the probe on Node 24 and 26, and ADR-21a then makes FTS5 required.
- **Accepted when:** P1's owner (the user, who approved the P1 takeover) approves the pull request that lands this section. Until then, ADR-003 stands as written and no dependency is added either way.

**Storage port.** Every method is async, so a Postgres implementation needs no caller changes.

```ts
interface LedgerStorage { tx<T>(scope: { workspaceId: string }, fn: (r: Repos) => Promise<T>): Promise<T> } // 'local' in v1
interface Repos {
  projects; sources; sessions; messages; artifacts; packets; actors; keys; exports;
  search: SearchIndex; // query({ q, projectId, provider, before, after, limit }) -> hits with snippets
  events: EventLog;    // append(events, expectedHeadHash), since(cursor), head(packetId)
  blobs: BlobStore;    // put(bytes) -> sha256, get, delete
}
```

Locally, blobs are files in the data directory. The hosted implementation maps the repos to Postgres with row-level security on `workspace_id`, search to `tsvector` with a GIN index, and blobs to S3-compatible storage. Domain code never sees SQL.

## 6. Security and privacy

**Authentication.**
- First run writes a 256-bit token to `<dataDir>/auth-token` (0600) in the OS data directory (0700). Only `sha256(token)` is stored; comparison is timing-safe.
- Every `/api` route, GET included, requires the bearer token or a browser session, else 401.
- The token never reaches the browser. `ledger open` mints a single-use nonce valid for 60 seconds. ~~`/auth/<nonce>` exchanges it for an `HttpOnly; SameSite=Strict` cookie.~~ **Revised by P1f (ADR-10a):** the sign-in page exchanges it for a session secret that the page keeps in its origin's storage and sends as a header; there is no cookie.
- stdio MCP has no listener, and whoever can spawn it can already read the file, so it trusts the OS user.

**Browser boundary.** Today's protections stay: the Host allowlist (which blocks DNS rebinding), the exact Origin check on writes, JSON-only bodies, the streamed body cap, CSP, `nosniff`, `no-store`, no CORS, and binding to 127.0.0.1 only.

**Data at rest.** v1 relies on OS account isolation, the 0700 directory and full-disk encryption, which `ledger doctor` checks where the OS reports it. The signing key is passphrase-encrypted PKCS#8 (AES-256 via `node:crypto`). SQLCipher is deferred to Enterprise, because key recovery for a local tool costs more than it protects once full-disk encryption is on.

**Purge and retention.**
- Purge is one transaction: set `purge_guard`, remove the project's messages from the FTS5 index with the `delete` command when an index exists (§5.1; a build without FTS5 refuses while an index exists), delete the project (cascading to sessions, messages, packets, events), clear the guard. Then FTS5 `optimize` (only when an index exists), `wal_checkpoint(TRUNCATE)`, `VACUUM`, and backup deletion. (**ADR-21a, §20, proposed:** once P1j ships, the delete trigger removes the rows from the index inside the cascade, and purge no longer issues `delete` commands or refuses on a build without FTS5.)
- The eval scans raw `.sqlite`, `-wal` and `backups/` bytes for fixture text.
- Retention removes uncited messages older than `retention_days` (startup and hourly). "Evidence-only" mode keeps only cited messages after export.

| Threat | Control | Residual |
|---|---|---|
| Another local process reads the API | Token or browser session on every route; token file mode 0600; the session is in origin-scoped storage, not a cookie other ports receive (ADR-10a) | Same-user malware reads the file or the browser profile directly |
| Website attacks 127.0.0.1 (CSRF, DNS rebinding) | Host allowlist, exact Origin, a session that only page script sends (no cookie, ADR-10a), JSON only, no CORS | Low |
| Prompt injection makes the agent draft false nodes | MCP cannot approve or sign; referential validation; human approves each node hash beside its evidence | Reviewer approves a wrong claim |
| XSS from transcript text | `textContent` only, strict CSP, no JS in the bundle, bidi and control escaping | Low |
| Secrets leak to the client | Allowlisted excerpts, detectors, per-excerpt sign-off, fail closed, a seeded 200-secret eval. Today (P4d, ADR-9a): the signed hand-off is redacted by the P4b/P4c scanner, with the count in the signed manifest | Novel secret formats; until ADR-8's allowlist ships, anything the scanner misses is signed |
| Bundle altered after delivery | Ed25519 over a manifest of file hashes; verifiable with OpenSSL | None, if the fingerprint is pinned out of band |
| Signing key stolen | Passphrase encryption, `key.rotated` events, published revocation list | Bundles signed before revocation |
| Reviewer denies approving | Named actor, hash-chained events, head hash in the signed manifest | Identity is self-asserted until stage 2 |
| Format drift drops or leaks turns | Version detection, fail closed, fixture per version, 3-OS CI | Blocked until an adapter ships |
| Supply chain | Two runtime deps (`ajv`, `better-sqlite3`), lockfile, npm provenance | Medium |

## 7. Scaling path

**Capacity per agency per year.** Assumptions: 15 developers, 220 working days, 3 client sessions per developer per day, which gives about 10k sessions. Each session averages about 120 text messages of about 700 bytes (tool output excluded).

| Case | Volume | Text | FTS5 index | DB size per year |
|---|---|---|---|---|
| Import everything | 1.2M messages | ~0.85 GB | ~0.6 GB | ~1.8 GB |
| Realistic v1 (20 projects × 100 sessions) | 240k messages | — | — | ~0.35 GB |
| Review events (50 packets × 100 nodes × 6) | ~30k events | — | — | negligible |

**Targets** (laptop SSD, 1.5M-message ceiling, ~3 GB): FTS5 bm25 search with 50 snippets p95 < 50 ms (< 150 ms filtered); import ≥ 20 MB/s; validating 100 nodes and 1,000 citations < 100 ms; 1,000-excerpt export < 2 s.

| | Stage 1: local (v1) | Stage 2: team, self-hosted relay | Stage 3: hosted SaaS and enterprise self-host |
|---|---|---|---|
| Ingest | Local, explicit | Local on each machine | Still local. The cloud never pulls transcripts |
| Store | better-sqlite3 + FTS5 | Local store plus a relay (small Node service, SQLite or Postgres) | Postgres with RLS and hash-partitioned events, S3 blobs, Postgres FTS; OpenSearch only past ~100M messages |
| Sync | None | Push/pull events since a cursor: packets, events and cleared excerpts; transcripts opt-in. Optional E2E encryption to a project X25519 key | The same protocol, multi-tenant |
| Identity | Self-asserted name | Per-reviewer Ed25519 keys sign their events; approval policies such as "2 approvals, one lead" | OIDC SSO and SCIM, roles, audit export |
| Signing | Local key with passphrase | Lead's key, or per-reviewer co-signatures | KMS/HSM where Ed25519 is available, otherwise a local signer |
| Ops | npx | Docker image for the relay | Region pinning; self-host on the same images suits data-residency rules such as Uzbekistan's personal-data localization law |

**Merging without a CRDT library.** Messages and packet versions are immutable and content-addressed, so their union is conflict-free. Review decisions are events with a ULID, device ID and hybrid logical clock. Every replica folds the same events in `(hlc, id)` order and reaches the same state. Concurrent edits to one node are never auto-merged: the node becomes `conflicted` until a human resolves it. Yjs or Automerge would merge silently and break "a named human approved exactly this".

**Stays the same at every stage:** the graph v2 contract, event types and fold, adapters, manifest format, `ledger verify`, the MCP tools and the storage port. **Changes:** the storage implementation, identity, key custody and the sync layer.

## 8. Open-core boundary

| Apache-2.0 core | Commercial Pro (source-available) |
|---|---|
| Adapters, import, incremental import, FTS search | Reviewer UI and export gate |
| Projects, delete, retention, token auth | Redaction detectors, diff and excerpt clearance |
| stdio MCP server, drafting skill | Signed HTML and Markdown bundle builder |
| Graph v2 schema, validator, Markdown handoff | White-label branding |
| `ledger verify` and the open manifest and bundle spec | Stage 2+: relay, multi-reviewer policies, SSO |

Verification stays free, so a client never needs a license to check a packet. Agencies pay for the workflow that produces it.

**Offline licenses.**
- A license is a JCS JSON document `{ licenseId, customer, plan, maxReviewers, features, issuedAt, expiresAt, graceDays: 30 }` signed with the vendor's Ed25519 key. The public key is embedded in Pro, and there is no phone-home.
- For a per-packet purchase, checkout receives only the random packet ULID. The returned token is bound to that ID, so it cannot be reused for another packet.
- If the license expires or is missing, everything stays readable and only signed export is blocked.
- A monotonic `max_seen_time` blunts clock rollback.
- A fork can strip the checks. The license serves honest agencies, not DRM. Stripe payment links trigger a vendor webhook that emails keys.

## 9. ADRs

Each is accepted once P1's owner approves this design (see the note at the top). Rejected alternatives in brackets.

1. Local-first, no egress in v1 [cloud ingest, day-one sync].
2. One in-process `createLedger` core behind CLI, HTTP and MCP [CLI as HTTP client, MCP daemon].
3. ~~better-sqlite3 with FTS5, §5 [`node:sqlite`, custom index, wasm].~~ **Proposed revision (P1a, 2026-11-17), accepted only when the user approves the P1a pull request; until then the original stands:** `node:sqlite`, with FTS5 when the running Node has it and `instr` search with a named "degraded search" warning when it does not; see §5.1 [better-sqlite3, custom index, wasm]. ADR-21a (§20, proposed) would make FTS5 required and drop the `instr` fallback once P1j ships.
4. Session is `provider:uuid`; message key is the record UUID or a line-and-bytes hash [whole-file hash breaks on append; line-only misses rewrites].
5. Forward-only migrations with backups; refuse newer schemas [`IF NOT EXISTS` drift, untested down-migrations].
6. Append-only, hash-chained review events; state is a fold [mutable status columns].
7. Content-addressed versions; approval bound to node hash [per-version approval forces full re-review].
8. Allowlist export from cleared excerpts [blocklist redaction].
9. Raw Ed25519 over a JCS manifest, fingerprint out of band [PGP for UX; Sigstore, whose public log exposes client relationships; PAdES for CA cost].
10. Loopback token exchanged for a ~~cookie~~ browser session kept in origin-scoped storage and sent as a header (ADR-10a, P1f); stdio trusts the OS user [token in the URL fragment; a cookie, which browsers send to every port of the host].
11. Fail closed on unknown formats [best-effort parsing].
12. Team sync by event-log replication [CRDT libraries merge silently; a central database means cloud custody].
13. Apache-2.0 core plus Pro; offline signed licenses and packet-bound tokens [AGPL, online activation].
14. Hosted tier on Postgres and object storage behind the same port, ingest stays local [SQLite per tenant].
15. Console fonts and agent marks ship as local static files (card U6, 2026-11-20): Jersey 15, Inter Tight and Silkscreen as WOFF2 under `docs/brand/fonts` with their SIL OFL 1.1 licences, served from the server's fixed list, with the CSP gaining only `font-src 'self'`; vendor marks are Simple Icons 16.38.0 path data (CC0) in `public/console/agent-marks.mjs`. The marks stay their owners' trademarks and are used only to name the agent shown, never to imply endorsement. No runtime dependency is added. Needs a human review because it changes the CSP [Google Fonts CDN, which breaks the no-egress rule; an icon package as a dependency].

## 10. Wave mapping

Wave 1: ADRs 2–6 and 11, migrations 0001–0002, token auth, purge. Wave 2: graph v2 (ADR 7), MCP, artifact anchors. Wave 3: event fold and reviewer UI. Wave 4: ADRs 8–9. Wave 5: driver install gate and licensing (ADR 13). Stages 2–3 start only after product-plan gate G2.

## 11. Where `main` stands against this design (2026-11-17)

This records the `main` baseline (at the time this design landed) that the wave-1 cards start from. Where it differs from sections 1–10, this section is the current state.

- **Schema versions.** The current schema is version 1, kept in `PRAGMA user_version` by `src/migrate.mjs`. It adds `created_at` and `party` to graphs and `created_at` to rooms, and an unversioned file is upgraded to it when a store opens it. Section 4's `0001_init` therefore cannot be version 1: the migration sequence must be renumbered from version 2 (P1b's projects first) and must accept a version-1 file as its legacy input.
- **Storage engine.** `main` uses `node:sqlite` and searches `search_text` with `instr`; it has no FTS5 index. Section 5 calls better-sqlite3 "chosen", but that choice (ADR-003) is still open: card P1a decides between keeping `node:sqlite` and adopting better-sqlite3 with FTS5.
- **Wave 2 is partly built.** The stdio MCP server (`src/mcp/*`) and graph v2 with parties, links and rooms (`src/graph.mjs`, `src/rooms.mjs`) exist. Citations are still file line numbers, not message keys, and there are no projects.
- **Import.** On `main`, import happens only on the user's request, through `POST /api/import`. The browser takes a selected file under 8 MiB, the server caps the whole JSON request at 8 MiB, and one malformed line rejects the import. In open PRs: I2 (#33) skips and reports malformed lines; I1 (#35, on top of I2) adds `ledger import --provider claude|codex <file>`, which streams a file into SQLite without the server; I3 (#34) keeps plain-text Codex messages between agents and never stores encrypted content. A session is still one row holding all its messages as JSON, which is what P1c replaces.
- **Not started:** projects, per-message rows and stable keys, delete and retention, the loopback token, review events, redaction, signing and licensing.

## 12. Wave 2 decisions (P2, 2026-11-21)

The user approved these on 2026-11-21, when P2 was split into P2a–P2c. Where they differ from sections 3–4, they are the current plan.

- **ADR-7a, project scope (P2a).** A graph belongs to the project of the session it cites (P1b); the packet does not name a project. A link must point at a graph in the same project, and a room needs two graphs from one project; both are refused otherwise. `session_search`, `graph_list` and `room_list` take an optional `project` slug and, without one, cover every project as before; there is no default project setting. The HTTP list routes take the same `project` parameter, and their rows name the project.
- **ADR-7b, citations (P2b).** A new packet version 3 cites evidence as `evidence: [{ message: "<P1c key>" } | { artifact: "<artifact ID>" }]` instead of `evidenceLines`. Versions 1 and 2 stay valid and keep their line citations. Artifacts (a commit, a pull request or a file in a repository) are rows of a new per-project table, registered only through the CLI or the HTTP API, never found automatically. This is schema version 4.
- **ADR-7c, approval bound to a node hash (P2c).** Each version 3 node has a `nodeSha256`, SHA-256 of the JCS form of its kind, label, status, recipient and citations. A person approves or rejects a node hash in the browser, through a POST route that needs the browser's sign-in session (a header since P1f, ADR-10a); no MCP tool can. When a graph is published again, a node whose hash is unchanged keeps its decision and a changed one has none. Decisions are plain rows for now; P3 turns them into the hash-chained events of ADR-6.
- **ADR-7d, who decides.** The ledger has no identities yet, so a decision records a reviewer name the person types. Like room parties, it is self-asserted, and the browser says so.
- **ADR-7c in practice (P2c, recommended defaults under the user's standing instruction of 2026-11-21).** `nodeSha256` is SHA-256 of the RFC 8785 JCS form (the canonicalizer P4a signs with) of the node's `kind`, `label`, `status` and `to` when present, and its canonical `evidence`; the ID is not in it. Only version 3 nodes have one, so only they are reviewed. A decision is keyed by the graph's session, party, node ID and hash: a republish of that party's graph from that session keeps it while the hash is the same, and a changed node starts unreviewed (the old row stays, for the hash it named). The latest decision for a key replaces the one before (P3 makes them events). The route is `POST /api/graphs/<id>/reviews`, which needs a browser's sign-in session (a cookie in P2c, the `X-Context-Ledger-Session` header since P1f; not the bearer token the CLI and MCP adapter hold), the local Origin and a browser's `Sec-Fetch-Site: same-origin`. This is an interface boundary, not a credential one: the CLI and the MCP adapter cannot record a decision, but whoever holds the bearer token can mint a sign-in link (`ledger login`, `POST /api/login`) and act as a browser, which ADR-10 accepts by trusting the OS user. It refuses a hash that is not the node's current one. `GET /api/graphs/<id>` returns the current decisions. The browser app has a review section; the console stays read-only (U1). Ali's P3 prototype (#52) keeps its decisions in browser storage, so nothing here clashes with it.

## 13. Packaging decisions (P5, 2026-11-21)

The user's answers of 2026-11-21, and the defaults taken under their standing instruction to use the recommended choices. ADR-13 (licensing) is not part of these.

- **ADR-15a, the package.** The package is publishable but not published: the user publishes it. Its name is `@pricepepel/context-ledger` (published with `--access public`), because `context-ledger` is taken on npm by an unrelated package; the command is `context-ledger`. A `files` allowlist ships `bin/`, `src/`, `public/`, `schemas/` and the latent rules, and nothing else. No new runtime dependency.
- **ADR-15b, one command.** `context-ledger start`, `context-ledger mcp`, and every `ledger` subcommand. Under the command an unset `CONTEXT_LEDGER_DB` is `~/.context-ledger/ledger.sqlite` (`USERPROFILE` on Windows), so the server, the CLI and the MCP adapter share one database and token file from any folder. A checkout keeps its own defaults.
- **ADR-15c, agents through npx.** Run through `npx`, `install` registers `npx -y --package <spec> context-ledger mcp` (through `cmd /c` on Windows). The spec must be a registry name (with an optional version or tag), a host shorthand such as `github:owner/repo` (with an optional `#ref`), or a local path, which is made absolute; each kind has a grammar without spaces, quotes or the characters cmd.exe treats specially, which is what matters on the two paths the command takes (one argument on POSIX, the `cmd /c` line on Windows). Anything else, every URL (it can carry credentials) and `git+ssh:` among them, is refused with the advice to install globally instead. From a checkout or a global install, `node <path>/src/mcp.mjs` as before.

## 14. Agent turns (I3, 2026-11-21)

- **ADR-16, agent turns as message rows (recommended default under the user's standing instruction of 2026-11-21).** A Codex message between two agents is a `messages` row with role `agent` and its `author_json` and `recipient_json` paths, JSON string literals like `text_json`, in their own nullable columns (schema version 6). SQLite cannot change a CHECK, so the version 6 step rebuilds the table with the same rows and recreates the `sessions_messages` trigger. Agent turns are left out of the `sessions.messages` copy that builds from before versions read. Folding the paths into the turn text was rejected: a graph would cite text the agents never wrote. A side table was rejected too: every read would need a join for a field that only agent rows have.

## 15. Review events (P3, 2026-11-21)

- **ADR-17, review events as a hash chain (recommended defaults under the user's standing instruction of 2026-11-21).** This is how ADR-6 is built. Every decision on a version 3 node is one row of `review_events` (schema version 7). `seq` counts from 1, `prev` is the hash of the event before it (64 zeros for the first) and `hash` is SHA-256 of the RFC 8785 JCS form of the event's prev, session, party, node ID, node hash, decision, label (only on an edit), reviewer and time. One chain covers the whole ledger, so `ledger reviews verify` checks every decision at once, and the head hash names the whole history. Triggers refuse UPDATE and DELETE on the table, and any insert that is not the next event after the head, so `INSERT OR REPLACE` cannot overwrite one. That stops mistakes and other builds. It does not stop a person who owns the file. The chain makes a change in the middle visible. Removing events from the end leaves a shorter chain that still checks, so `ledger reviews verify --head <hash>` checks against a head kept from earlier. Tying the head to a signature is P3b. An edit's label is stored as a JSON string literal (`label_json`), because SQLite cuts a string at a NUL. The decisions a graph shows are a fold: the latest event for each node hash. The third decision, `edit`, carries a corrected label (1 to 500 characters) and never changes the graph, which stays content-addressed. Version 7 copies P2c's `node_reviews` rows in the order they were decided, then drops the table. Rejected: one chain per graph, because a deleted graph's chain would vanish and there would be no single head to sign. Also rejected: keeping `node_reviews` as a cache beside the events, which would be two sources of truth.

- **ADR-18, the review head in signed hand-offs (P3b, recommended defaults under the user's standing instruction).** Signed manifest version 2 adds `reviews: { events, head }`, the whole ledger's chain at signing time. That is the trusted head ADR-17 needs, signed by the sender's key. Signing refuses a broken chain. `ledger reviews verify --bundle` trusts the head only after the bundle verifies, and needs it at the signed position. Version 1 bundles still verify. Rejected: a head per session, because one chain covers the ledger (ADR-17) and a per-session head would not show a removed event of another session that came before it. Also rejected: copying the session's decisions into the bundle, because the receiver needs the ledger to check them anyway, and the decisions would be a second copy to keep in step.
- **ADR-10b, the Windows token write waits instead of blocking (H15, recommended default under the user's standing instruction).** The server writes its token file in the listen callback. On Windows that is a PowerShell child, and one start on a loaded CI runner took more than the old 30 s synchronous timeout, so the server exited before serving. The write is now asynchronous: `auth` stays unset, so every request gets 503 "Context Ledger is starting." and nothing is printed until the file exists and its descriptor has been checked. Each attempt is bounded at 60 s, and only an attempt that ran out of time is tried once more, after whatever it left at the path is removed, so the second attempt still creates the file exclusively with its private descriptor. Every other failure (the path already names something, a descriptor that is not private, output that does not parse) fails closed at once and empties the record. The PowerShell runner settles only once its child has exited, even when a kill fails, and a stop during the write (Ctrl-C, SIGTERM) aborts the attempt, waits for that exit and removes the file if it holds this start's token, so no writer outlives the server to race the next start. Rejected: a longer synchronous timeout (blocks the event loop and keeps the cliff) and an ACL path without PowerShell (a native addon, or `icacls` output that depends on the display language, and the loss of the single-handle create-then-check).

- **ADR-22, how the mappers for more model pairs are trained (L5, recommended defaults under the user's standing instruction).** One recipe for every pair, half the M2b-S step counts (stage 1 8,000 steps at batch 4, stage 2 10,000 at batch 2, the M2b-S mapper size, passages of at most 256 tokens, seed 0, alignment rule 2), because the M2b-S log shows both stages flat by then and a batch of pairs has to fit in about a day on one 16 GB GPU. The first run retrains the M2b-S pair to measure the cost and to check the recipe against the registered checkpoint; if it loses more than 0.05 F1 the full step counts come back and fewer pairs are trained. Every mapper trains and is measured on the M2b document format (a ChatML user turn), whatever the receiver's own template is, because `latent_compare` sends that format through every mapper; the answer's end marker is the receiver's own end token when it has no `<|im_end|>`. The measurement is `latent_compare`'s latent phase, unchanged. Mistral-7B pairs are left out (two models do not fit beside the training state), and the 7B and 8B AWQ models are left out (vLLM does not hand over a cache). Rejected: the full M2b-S recipe for every pair, which trains four or five pairs in a day and leaves the axes uncovered. Also rejected: each receiver's own chat template in the mapper path, which is the better design but changes the harness and every mapper number already recorded, so it is a card of its own. Also rejected: precomputing sender caches to disk so a 7B sender need not sit on the GPU, which needs new training code and tens of gigabytes per pair.

## 16. Signed export decisions (P4d, 2026-11-22)

Recommended defaults taken under the user's standing instruction of 2026-11-21.

- **ADR-9a, redact before signing.** `handoff <id> --sign` runs the P4b/P4c scanner (`redactSession`) over the source name, every message and every agent turn's author and recipient (I3), and signs the redacted hand-off. There is no flag to sign without it: a signature makes text look vetted, so the safe path is the only path, and a sender who needs the raw text can still use plain `handoff`. The manifest becomes version 3: P3b's version 2 (with `reviews`, ADR-18) plus one more signed key, `redaction: { scanner, findings }`. `scanner` is the scanner's name and rule version (`context-ledger-secrets/1`, bumped whenever a rule changes), and `findings` is the number of replacements. Only counts go in the manifest: kinds and line numbers would say where the secrets were, and the inline `[REDACTED <kind>]` markers already show the receiver what was cut. `verify` accepts version 1 (P4a) and version 2 (P3b) bundles, which were not redacted, with a warning, and refuses a scanner name it does not know. A value found once, six characters or longer, is also replaced wherever else it appears in the session (Codex round 1): the scanner finds a password by its name, but a later message can paste it bare. Copies are searched for each candidate the scanner accepted, before candidates merge into findings, so a key inside a longer finding keeps its own boundaries (Codex round 3). For each candidate, a copy counts when it matches:
  - its text up to the end of any of its words or just before any quote or separator (`" ' , ; & | ( ) < > [ ] { }`), as written (for a value after a name, such as `password=`, whose finding runs to the end of the line, this matches a passphrase pasted whole);
  - its whole text;
  - the value after any further name inside it (a second `token=` on the same line), up to its closing quote or the next name, in the same way;
  - any of its words that mixes letters and digits;
  - for a quoted value, the quoted part;
  - and, for text with an escape, each of these decoded once, its decoded words counting in the same way.

  Entries come from a candidate's first 64 Ki characters. The matcher holds each entry's first 512 characters; where those match, the text is compared with the whole entry and the replacement widened to the longest counted end it repeats, so a long value is replaced whole and a name late in a long line is still seen (Codex review of 2026-11-27, which replaced the per-candidate budgets of rounds 4 to 8). The bounded entries of rounds 4 to 8 (512 characters for each kind of entry, ends worked out on the part kept) stay beside the whole ones (Codex round 3), so nothing that was replaced before is kept now. Entries are deduplicated for the session before their ends are worked out. Five budgets cover the whole session: 2^20 direct findings, 2^20 matcher nodes (about 128 MiB), 2^26 characters compared to confirm long entries (only as far as the largest end that fits in the text), 2^24 collected entry characters and 2^20 copies found. Every value of a candidate is decoded, whether or not it was collected before, and the bounded entries of every candidate are collected before any whole one, so a marker keeps the kind it had (Codex round 4). The scanner name is `context-ledger-secrets/2` from P4e on; `verify` still accepts `/1`. Past any budget, redaction throws and `handoff --sign` writes nothing: a hand-off whose copies were not all checked is not signed. A quoted value uses the quote the scanner saw, which for a JSON `"Bearer …"` stands before `Bearer`. `findings` counts replacements (markers), not values: a marker can cover a password and a token that sat together.

  The search is one Aho-Corasick pass per field over all the values at once, so its time grows with the text, the values' total length and the number of matches (Codex round 2; a grouping by the first six characters was quadratic for values sharing them). Memory grows with the matches: a session that repeats a found value a million times holds a million findings. Shorter values are replaced only where they were found, since a copy search for them would cut ordinary words. A copy search is plain text, so it also cuts the value inside longer words and in prose: `password: secret` hides every `secret` in the session. That is the safe direction, and the count says so.
- **ADR-9a against ADR-8.** ADR-8 chose allowlist export from cleared excerpts over blocklist redaction, and that stays the target for anything sent to a client. Redacting the whole hand-off with a blocklist scanner is an interim floor: it removes the credentials the scanner knows, and the sender still reads the hand-off before sending. Rejected for now: per-finding sign-off in the CLI (it needs the reviewer UI of P3), and recording kinds or lines in the manifest (see above).
- **Residual.** The scanner misses what it does not know (a value split over lines, a secret in prose, a new key format, a bare copy of a value under six characters, a copy in another letter case, with an invisible character inside or in another Unicode normalization, and a later plain word of a passphrase pasted on its own, and anything past a candidate's first 64 Ki characters). The count is the sender's claim, signed with their key. The session ID in the manifest is the unkeyed SHA-256 of the original transcript, so someone who could rebuild every other byte of it could confirm a guess of a short redacted value; changing the session identity is out of this card's scope. Folder and file names the user types, or that sit in a bundle folder, are printed as given (escaped): they are not transcript text. The passphrase-encrypted key (section 6) is not built yet.

## 17. Sharing between machines (R1, 2026-11-23)

- **ADR-19, the parcel: one graph with its cited lines (recommended defaults under the user's standing instruction).** Stage 2 (§7) syncs "packets, events and cleared excerpts", and transcripts only by choice. R1 builds the unit that carries the first and the last of those. A parcel is one JSON file: a project slug, a session ID with the messages the graph cites (key, line, role, text, and an agent turn's author and recipient), the graph's artifacts, the packet, and the graph ID. The text passes through the secret scanner first. `ledger share` writes it from a read-only connection and `ledger receive` stores it in one transaction, so nothing of a parcel that fails a check is stored. (Opening the database for a check that needs it creates or upgrades the file first, as any write command does.)
  - **The session keeps its ID.** A graph's ID covers its packet, and the packet names its session, so the receiver stores the excerpts under the sender's session ID. Only then does the graph get the same ID on both machines, and links between graphs keep working. A row in `session_excerpts` (schema version 8) marks such a session, and every summary of it says `excerpts: true`. A side table was chosen over a column on `sessions`, because that table carries triggers for older builds and a rebuild of it is the riskiest migration in the file.
  - **The project slug travels.** An artifact's ID is a hash that includes its project slug, and links and rooms stay inside one project (ADR-7a). So the receiver stores the session in the project the parcel names. Two people who want a room use the same slug.
  - **Keys (refresh, 2026-11-27).** A line-cited (version 1 or 2) parcel's keys are checked against nothing, so its lines are stored under `l:<line>`; a version 3 parcel or the full transcript replaces any excerpt key that no stored version 3 graph cites. Codex rounds 1 to 5 of the refresh found the cases in `docs/evals/R1.md`.
  - **When the full transcript arrives later,** it replaces the excerpts and keeps their keys, as I3's re-import does. A file whose lines do not match is refused: the excerpts came from someone else and a graph cites them.
  - **Not signed in version 1.** The file is trusted the way a transcript chosen for `import` is. The receiver checks that the graph is valid against the lines it came with, and cannot check that those lines are what the sender's transcript says, with or without a signature. R2's relay code authenticates the sender; a signature by the sender's P4a key is a later card.
  - **Exactly what the packet cites (Codex review, round 1).** A parcel's messages and artifacts must be the packet's citations, no more and no fewer, and its graph ID must be the packet's own. These checks need no ledger, so `receive` makes them before it opens the database, and `share` runs them on what it built. A receiver's own copy of a line or artifact never fills a gap in a parcel.
  - **The packet travels as published, so `share` guards it.** The graph's ID covers the packet, so its labels cannot be redacted. `share` refuses a graph whose own text holds what the scanner takes for a credential, or whose label repeats an uncited turn or one line of it (its first 120 characters with white space squeezed, from 20 characters up; the title is made the same way). The project slug is scanned too, since artifact IDs cover it. A paraphrase passes; a person reads the labels.
  - **The same turn, whole or redacted.** Where a parcel's line meets a stored one, or a transcript meets stored excerpts, the texts must be equal or one must be the other with values replaced by `[REDACTED <kind>]` markers. The rule looks only at the markers, so it holds across builds whose scanners differ. It works on whole characters and in linear time (a Knuth-Morris-Pratt search), because both texts come from another machine. Two excerpts redacted in different places are not recognised as one turn; that is a stated limit. Rejected: comparing against this build's own redaction, which would refuse a real transcript after a scanner change and leave its owner unable to import it.
  - **Rejected:** sending the whole transcript (it gives away far more than the graph cites, and the store does not keep the raw bytes to send); a new ID for the excerpt session (the graph's ID and every link to it would change); storing received graphs with no session (every reader of a graph resolves its lines through the session).

- **ADR-20, relay v0: an untrusted mailbox and a code that is the key (R2, recommended defaults under the user's standing instruction).** Stage 2 (§7) puts a relay between ledgers so no ledger has to accept connections. R2 builds the smallest one that moves an R1 parcel.
  - **The ledger server does not change.** It still binds to loopback and nothing in it listens for another machine. The relay is a separate command, `ledger relay serve`, in `src/relay.mjs`, which imports only Node built-ins, opens no database and reads no file. It is the one program in the repository that may listen on another address, and only when the person passes `--host`. A human security review must accept that before merge.
  - **The relay is not trusted.** `share --relay` makes a random 32-byte secret and derives two values from it with HKDF-SHA-256: an access token and an AES-256-GCM key. The parcel is sealed with the key and a random nonce, and the relay gets the sealed bytes and the token. It files them under the SHA-256 of the token, so it stores no token and learns no key. The code the sender passes on is the relay address with the secret as its fragment. Whoever has the code can read the parcel, so it travels by a channel the two people already trust, as P4a's fingerprint does.
  - **One parcel per code, held in memory.** A box takes one parcel, expires after 24 hours and is deleted by the receiver once the parcel is stored. The relay holds a bounded number of parcels and bytes, and an upload counts against both from the moment it declares its length, which it must. It keeps nothing on disk, so a restart loses what was waiting. A connection with no traffic for a minute is closed, each connection carries one request, and a request that names a web page as its origin is refused, so a page cannot fill a relay on the same machine.
  - **The code is not one-time.** Fetching does not empty the box, so a failed receive can be tried again; whoever has the code can read the parcel until the box is deleted or expires. The 24 hours are the relay's promise, and the relay is not trusted: someone who kept the sealed bytes can open them whenever the code leaks. So the code is to be kept secret for good. Making old parcels unreadable needs a key exchange, which waits for the key directory mentioned below.
  - **What the network can do.** Over plain HTTP someone on the path sees the token and the sealed bytes. They cannot read or change the parcel: opening it needs the key, and GCM refuses changed bytes. They can delete it or fill the relay, which stops a delivery. An HTTPS address in front of the relay closes that.
  - **Rejected:** letting the ledger server listen on the network (it guards transcripts with a loopback bind and an origin check, and that rule stays simple only while it has no exception); a direct connection between the two machines (one of them would have to accept connections and be reachable, which a relay avoids, and the relay protocol is the one stage 3 hosts); a project key pair (X25519) now, because there is no place yet to publish and check public keys, and a one-time secret needs none; keeping parcels on the relay's disk (a mailbox that forgets is easier to trust).

- **ADR-24, room sync: replicate each machine's own events, never merge state (R3, recommended defaults under the user's standing instruction).** ADR 12 says team sync replicates the event log. R3 does it for one room between the two machines whose parties made its graphs: one graph made here, one received in a parcel (its session holds received excerpts). `ledger room push <room-id> --out <file> | --relay <url> [--full]` writes an update; `ledger room pull <file> | --from <code> [--as <party>]` stores it (with `room status`, `room forget` and `room renew-origin`) in one transaction, or nothing. Code in `src/room-sync.mjs` (schema, push, pull), `src/room-update.mjs` (the format, its checks and its chains) and `src/cli/commands/room.mjs`; schema version 9.
  - **A choice log.** `room_choices` keeps only the latest choice, so version 9 adds `room_choice_log`, filled by triggers on `room_choices` and append-only. (A build from before version 9 refuses the file, so every write that reaches the log is this build's.) Existing choices start it in `room_choices` row order, one entry per proposal and party, so the latest choice for each is the same either way. Review events already have a sequence (ADR-17).
  - **Each ledger has an origin,** a random 128-bit ID made when the file reaches version 9 (`ledger_origin`). A copied file keeps it, so two copies of one file look like one ledger; that is a stated limit.
  - **Positions in the room, linked in a chain.** An update numbers its choices among this ledger's own party's choices in this room, and its events among the events on the nodes of the room's two graph snapshots, from 1. Writes elsewhere in the ledger, and reviews of a later graph of the same session, never move them and are never exported (Codex rounds 3 and 4). Each position is linked to the one before it: a choice's link is SHA-256 of the JCS form of the link before it and the choice, an event's of the link before it and its event hash. An update names the link at its `since` and at its `upTo` (`heads`), and its entries must cover every position between them once and link one head to the other. A review event whose label or reviewer the secret scanner flags goes as its hash alone (`withheld`), which keeps the chain whole and says nothing of the text.
  - **What a pull accepts.** Per origin and room, the receiver keeps every link it holds. An update must start where the receiver can see: at or before what it holds (a later start is a gap, refused with the advice to pull what is in between or ask for `--full`), and the link the update names at its start must be the one held there. So an update that conflicts with the history held from that origin (one rewritten behind an acknowledgement, from a ledger restored from a backup, or crafted) or that leaves a hole is refused, never stored beside the old one (Codex round 4). The chain checks continuity only: a self-consistent update under an origin not seen before is accepted, which is the unsigned trust model below. An update that continues the held history and is behind on a chain and ahead on none is an old file, or a ledger that went back and made nothing new: it is accepted and changes nothing, adding no link and moving no cursor; an update ahead on one chain and behind on the other moves the first (Codex round 7), so a full update in several batches can always start again from the beginning. A position held with another link, or an event hash held at another position, is a changed history.
  - **The cursor travels with the peer's own updates.** An update carries what its sender holds from each origin for this room (`acks`). A push starts after the acknowledgement of the peer this ledger heard from last, from the start when there is none or with `--full`, and over again when the acknowledgement is above what this ledger holds. The latest acknowledgement counts even when it is lower (the peer may have lost data), and no entry means nothing held. An old or forged acknowledgement can make a push start too late, and the chain turns that into a refused gap at the receiver, which `--full` repairs, instead of a silent loss (Codex round 4, replacing round 3's timestamps, which separate processes could not order). An update holds at most 20,000 choices and 5,000 events, and a push stops adding entries at 6 MiB as the file writes them, escapes included; the rest follows in the next update (`complete` is false). Pull refuses more than those counts. Push reads on one snapshot and walks its history with a cursor, keeping one batch in memory; pull looks hashes up through an index. `room push --out` writes a new file with mode 0600, which on Windows leaves the folder's permissions, as R1's `share` does. Rejected: a cursor the sender keeps (a lost file would skip events for good) and a reply channel (the relay is one-way).
  - **A restored ledger takes a new origin.** An unsigned ledger restored from a backup that decides nothing new cannot be told from an old file, by chains, positions or clocks (review rounds 2 to 5). So there is no in-place repair: the restored machine runs `ledger room renew-origin` (a new random origin ID), and the other machine runs `ledger room forget <room> --origin <old>` (`ledger room status` lists origins), which drops what that origin sent about the room and refuses it from then on, so no old file can bring a discarded choice back. Renewing also resets what peers acknowledged, so the next push starts from the beginning (review round 6). A room holds at most 8 other origins; more is refused with the advice to forget one. Rejected: `--replace` with discarded links and replaces in parts (round 4), which round 5 showed could finish early, accept an old continuation it had never seen, or refuse an honest repeat. Also rejected: timestamps (round 3), which separate processes cannot order.
  - **Pulled data stays apart.** Choices go to `synced_room_choices` (per origin, the latest position for each proposal and party counts) and events to `synced_review_events`, per origin and room, so forgetting an origin in one room leaves another alone. Neither touches `review_events`, so the chain and its signed head (ADR-17, ADR-18) and a graph's own reviews are unchanged. A room's view (the HTTP API and the MCP `room_read`) shows `syncedChoices` on a proposal and `syncedReviews` on a party, only when there are some; `room_read` pages `syncedReviews` like the other lists, and each origin's latest event on a node is found through an index, so a read costs what the graph and the origins cost, not what was pulled (Codex round 8). The browser marks a pulled choice and says what the other machine recorded when it differs; showing pulled review events in the browser is left to card R3b.
  - **No agent path confirms.** A pulled choice counts only for the other party, never for this machine's own, and an update that speaks for this machine's own party is refused. So a proposal becomes agreed here only after a person confirms it in this machine's browser; a crafted update can at most speak for the other party, as a crafted parcel can. This machine's own party is the one whose graph was made here while the other came in a parcel; the first pull records it (`room_sync_self`), and a parcel's session is remembered in `received_sessions` (filled by a trigger when its excerpts arrive), so importing the full transcript later, even before the first pull, does not change it (Codex round 7), and `--as` names it where the parcels cannot tell (`room forget --own-party` clears a wrong one). When this machine's own choice for a party differs from a pulled one, or two origins differ, the proposal is `disputed`. Rejected: counting pulled choices for any party (an agent could run `room pull` on a forged file and agree a room).
  - **What a receiver checks,** besides the chain: shape and fixed values; every event's own hash and the review rules for decision, reviewer and label (`decisionProblem`, shared with the browser route); sessions, parties, nodes and proposals of this room.
  - **Secrets.** An event's hash covers its label and reviewer, so they cannot be redacted. A push sends an event the secret scanner flags in either as its hash alone and says how many.
  - **Not signed,** like an R1 parcel; R2's code authenticates whoever holds it. Signing updates and parcels with the P4a key is a later card. The ledger server gains no route: push and pull are CLI commands that open the database, like `share` and `receive`.
- **ADR-24a, rooms follow the graph: a new room takes over choices made on unchanged links (A6, recommended defaults under the user's standing instruction).** A room's ID is a hash of its two graph snapshots, so a republish makes a new room. When that room is first opened, `src/room-carry.mjs` looks at every earlier room of the same two sessions and parties. A proposal is the same link when the sessions and parties of both graphs, its type and its two node IDs are the same; each room records that key for each of its proposals in `room_links` (version 11, filled for existing rooms by the upgrade). For each party, the local choice on the link that was made last decides, by when the party last chose, also when it chose the same again (`room_choice_made`, version 11, kept by triggers on `room_choices`; `room_choice_log` records changes only, review round 4; choices made before schema 9 keep the order the log was seeded in, first made rather than last changed, which can matter once, for their first carry), so a later word in an older room wins however many rooms were opened since (review rounds 2 and 3; a window of recent rooms let empty rooms push a later reject out of reach): if both end nodes have the same `nodeSha256` in both rooms (ADR-7c), the choice is copied; if not, the party starts undecided. Versions 1 and 2, and version 3 graphs stored before P2c, have no hashes, so nothing is carried.
  - **At open, once, in the room's own transaction.** A read never writes, a room that exists is never filled again, and a later change in the old room does not follow.
  - **Only local choices.** Rows of `room_choices` are copied, and only the browser's decision route and the carry, which copies only rows of `room_choices`, write those. A pulled choice (`synced_room_choices`) is never copied, so ADR-24's rule holds in the new room: what another machine said arrives again, for the other party only, when that machine carries its own choices and pushes. Where an earlier room held a pulled choice that differs from the local one, the local one is not carried either; pulled choices count for that as the room view counts them (`selfParty`). When the earlier room a party last chose in has no hashes, that choice is neither carried nor marked (Codex round 1).
  - **It syncs like a made choice.** The copy goes through the `room_choices` trigger into `room_choice_log`, so it is position 1 and on in the new room's chain and travels in an ordinary version 1 update. The update format does not say a choice was carried.
  - **Marks.** Schema version 11 adds `room_carries` (and `room_links`, above): per room, proposal and party, `carried` or `reset` (with the end that changed, or `disputed`), the earlier choice and the room it came from. The room's view shows them as `carry`; a choice made in the new room deletes that party's mark.
  - **An agent can trigger it, and decides nothing.** `room_open` and `POST /api/rooms` open rooms, so an agent's call can copy choices. What is copied is fixed by what people chose and by the hashes; the agent cannot add, change or direct a choice. A person who wants to decide again does so in the new room.

## 18. Browser credential (P1f, 2026-11-21)

Recommended defaults taken under the user's standing instruction of 2026-11-21; the change needs a human security review before merge (AGENTS.md section 4).

- **ADR-10a, an origin-scoped browser session.** P1e's session cookie was named per port, but browsers send cookies for 127.0.0.1 to every port, so any program serving a page on another local port received it. The browser session is now a 32-byte secret that the page keeps in `localStorage` under `context-ledger-session` and sends in an `X-Context-Ledger-Session` header. Browsers keep `localStorage` apart by scheme, host and port, and send a custom header only from page script, so another port neither receives nor reads it. The server reads no cookie at all. `localStorage` over `sessionStorage`: the sign-in then covers new tabs and the console link, as the cookie did; the secret lives only in memory on the server and dies with a restart or after 12 hours, and a 401 makes the page forget it, but only when storage still holds the secret that request carried, so a late answer for an old session does not sign out a newer one. A session is issued and honoured only for the origin `http://127.0.0.1:<port>`: the server also answers the name `localhost`, which may reach `::1`, where another program could take the same port and serve pages of that origin, so under `localhost` sign-in is refused and the session header is ignored (bearer clients are unaffected).
- **The sign-in flow.** The link stays `/login?code=…`, so the CLI, the start-up line and the docs keep their shape. `GET /login` is now a static page that uses up nothing; its script removes the code from the address bar and history entry and sends it once to `POST /api/session` as JSON from the ledger's own Origin (body capped at 1 KiB, exactly one `code` string). That route is open without the token, like the page, and answers `{ session, expiresInSeconds }`. A successful redemption's response also removes the port's P1e cookie (`Max-Age=0`), so a browser upgraded from P1e stops carrying it; a refused one sets nothing. Only `JSON.stringify({ code })` byte for byte is accepted, because `JSON.parse` would fold repeated or escaped keys into one.
- **What stays.** The Host allowlist, the exact Origin on writes, the strict CSP (`script-src 'self'`, no inline script), `textContent` rendering, and the node-review route's need for a browser session plus `Sec-Fetch-Site: same-origin`. **Residual:** script that runs in the ledger's own origin can read the secret, which an `HttpOnly` cookie hid; the CSP and `textContent` are the control for that, as they already were for the API responses. Same-user malware can read the browser profile, as it could read the cookie jar.

## 19. Project graph in the ledger (K2, 2026-11-30)

The recommended default, taken under the user's standing instruction.

- **ADR-23, the project's docs as artifacts and a digest session.** K1's map of the board, handoff notes, eval log and architecture notes is served through the ledger's own MCP tools as ordinary version 3 graphs.
  - **How the map gets in.** A person runs `node scripts/project-ledger.mjs --repo <owner/name>`. It registers each doc file as a `file` artifact of a project (ADR-7b). It imports one *digest session* into that project: a Claude-format transcript whose first message says what it is and whose later messages are the map's entries (a card's board line, or a section's file, lines, date, heading and first words). It then publishes the cards as graphs that cite those messages by key and the files as artifacts.
  - **Graph shape.** Cards that are not Done go in party `docs-open`, Done cards in `docs-done`. Groups over the 100-node bound are split as `-2`, `-3` and so on. Card states map onto node kinds: In progress and In review → pending action, Done → completed action, anything else → goal.
  - **Why a session.** Every graph cites a session, and its project comes from that session (ADR-7a). The digest is the smallest session that is honest about its content: its text is what the graph cites, so G7 grounding, scoped briefings (G9) and node review hashes (ADR-7c) work unchanged. `session_read` then shows an agent where in the docs each entry stands.
  - **Nothing in `src/` changes.** The script uses the existing HTTP routes and the CLI's token rules, and lives in `scripts/`, outside the package.
  - **Explicit, not collected.** Nothing runs the command on a timer, at start-up or when the docs change (AGENTS.md section 6). Unchanged docs give the same transcript, so a second run returns the same session, graphs and artifacts. Changed docs give a new snapshot beside the old one; `graph_list` shows the newest first.
  - **Labels are data.** Doc text reaches the packet with control, format and bidi characters replaced by spaces. Every reader escapes it again as before.
  - **Rejected:**
    - A graph shape with a project and no session, citing artifacts only. It needs a new packet version, store and schema paths, and review rules, for one demo.
    - One graph per card. Hundreds of graphs, and `context_for` with a question already narrows to a card.
    - Section nodes. They would cost the 100-node bound; sections are cited as digest messages instead.
    - Rebuilding on ledger start. That is background collection.
  - **Limits.** The digest is stored as a `claude` session, because the ledger has two import formats and adding a third would touch the store. Its title and first message say it is a docs digest. Card-to-card mentions have no matching edge type, so the graphs have no edges.

## 20. Node baseline (P1g, 2026-11-30)

**Proposed.** These are recommended defaults under the user's standing instruction. The change raises what every user must install, so it is accepted only when the user approves the pull request that lands this section. The evidence and sources are in [the stack research](stack-research-2026-11.md) (§3 storage, §1 typing). P1g is docs only. Three Backlog cards carry it out (P1h, P1i, P1j, below). There are three milestones, and each changes what governs:

1. **Approval of this section.** ADR-21, 21a and 21b are accepted as designs. Nothing in the code changes, and search stays today's `instr` search.
2. **P1h ships.** The baseline, the start-up check and the CI lanes are in place, and the FTS5 probe passes on every lane.
3. **P1j ships the index migration.** Only then does ADR-21a replace §5.1's optional index. Until then §5.1's index stays unbuilt, as it is today.

- **ADR-21, Node 24.15 or later on an LTS line.** `engines` becomes `^24.15.0 || >=26.0.0`. That covers both supported LTS lines, 24 (support ends 2028-04-30) and 26 (support ends 2029-04-30), and leaves out 25, an odd line with no LTS whose support ended 2026-06-01 ([release schedule](https://raw.githubusercontent.com/nodejs/Release/main/schedule.json)). There are four reasons:
  - **Node 22's support ends 2027-04-30.** Staying on 22 means another baseline change by then, five months away.
  - **`node:sqlite` is further along on 24.** On 22.x it is "1.1 Active development". On 24.15+ and on 26 it is "1.2 Release candidate" ([v24 docs](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)). `main` marked it stable on 2026-11-22 ([#67654](https://github.com/nodejs/node/pull/67654)); the research found no backport to 24 or 26 as of 2026-11-30.
  - **FTS5 is in the official builds.** Node's bundled SQLite has been compiled with FTS5 since 22.16.0 ([#57621](https://github.com/nodejs/node/pull/57621)), so every version this ADR allows has it in the build file. The current build file also enables FTS3, R-Tree and the session extension. In our own CI, run [46516044178](https://github.com/PricePepel/context-ledger/actions/runs/46516044178) (2026-11-30) reports Node 22.23.5, SQLite 3.54.1 and FTS5 on linux-x64, win32-x64 and darwin-arm64. The only build we have seen fail is 22.14 on this machine (§5.1). §5.1's unchecked report of a 22.19 build without FTS5 stays unresolved; once 22 is dropped it no longer matters. A version number is not proof, so the probe stays (ADR-21a).
  - **Type stripping is stable since 24.12.** It may be used for tests and scripts. `src/` stays plain `.mjs`, because Node does not strip types in published packages; 26.14's new flag covers only private ones (stack research §1.1).
- **P1h, the baseline in code.**
  - **`engines`** in `package.json` and `package-lock.json`, the assertion in `tests/npx-entry.test.mjs`, the README, `docs/integrations/capy.md` and `t3code.md` (all say 22.14 today), and the "Node 22" rule in AGENTS.md section 6. AGENTS.md is a shared agent rule, so its change is agreed with the coordinating session first.
  - **A start-up check that runs before anything else loads.** ES modules link and evaluate every static import before a file's own code runs, and a Node without `node:sqlite` fails at link time. So the check is a new file with no imports, `src/node-version.mjs`, and every entry runs it first and then loads its real module with `await import()`:
    - `bin/context-ledger.mjs`, whose static imports move behind the check;
    - `npm start`, through a thin wrapper around `src/server.mjs`, which imports the store statically (Playwright's `webServer` uses `npm start`);
    - `src/cli.mjs`;
    - `src/mcp.mjs`, which global installs and checkouts register directly. It never loads SQLite (it is an HTTP client of the server), but one rule for every entry is simpler to test than an exception.

    On a Node outside the range, every entry writes one line to stderr naming the range and the Node it ran (`process.execPath` and its version), writes nothing to stdout, and exits 1. Naming the path matters because an agent started from a desktop app may find an older `node` than the user's shell does. npm only warns about `engines` unless `engine-strict` is set, and `npx` runs the package anyway, so this check is what users see. Nodes too old to parse an ES module with top-level `await` are out of scope.
  - **CI.**
    - The Node suites and the probe run on `['24.15.0', '24', '26']` on all three systems, and the browser evals on `'24'`. Artifact names include the Node version, not only the system.
    - `clean-install.yml` runs the packed tarball on `'24.15.0'` and `'26'`. It drives the agent registration exactly as `ledger install` writes it, including `npx -y --package <spec> context-ledger mcp` through `cmd /c` on Windows, and checks that the MCP handshake leaves stdout with protocol messages only.
    - A rejection lane on `'22.14.0'` and `'24.14'` runs every entry above and checks the exit code, the single stderr line and the empty stdout.
    - `tests/sqlite-fts5-probe.test.mjs` changes from a report to an assertion.
    - `macos-latest` is arm64 only, so Intel Macs and the arm64 builds for Linux and Windows stay unprobed. They rely on the fail-closed probe.
  - **`src/quiet.mjs` (U9) stays.** It is harmless where Node no longer prints the notice, and it can go once CI shows 24.15+ and 26 are both silent.
- **ADR-21a, FTS5 becomes required (built by P1j).** Every official Node build this ADR allows has FTS5, so the full-text index becomes part of the canonical schema instead of something the store creates and syncs itself.
  - **The index is fed decoded text.** `messages` keeps each turn as a JSON string literal (`text_json`, P1c). Indexing the column as it is would tokenize escapes (`"a\nfoo"` becomes `nfoo` under `unicode61`) and show them in snippets. The recommended design, which P1j confirms with tests:
    - an external-content FTS5 table over a view, `messages_text(id, text)`, with `text` as `text_json ->> '$'`;
    - §4's tokenizer (`unicode61 remove_diacritics 2`) and FTS5 `secure-delete` on, so deleted text leaves the index segments;
    - an AFTER INSERT trigger that adds `new.id` with the decoded text;
    - an AFTER DELETE trigger that issues the FTS5 `delete` command with `old.id` and the same expression over `old.text_json`, so deletion always sends exactly the text that was indexed;
    - a BEFORE UPDATE OF `text_json` trigger that aborts. Messages are never edited in place today (no `UPDATE messages` in `src/`), and this enforces it.
    - Rejected: a `contentless_delete=1` table. Its deletes are simpler, but it has no `snippet()` or `highlight()`, and §7's snippet target would move into application code.
  - **The migration.**
    - The store probes FTS5 before it migrates. A Node without it gets the plain message and the file is not touched; this fails closed, as ADR-11 does for unknown formats.
    - In one transaction, the migration then creates the view, the table and the triggers, fills the index from every existing message (`'rebuild'`), runs FTS5 `'integrity-check'`, and only then advances `user_version`. If any step fails, the whole migration rolls back.
    - Tests check that a message imported before the upgrade is found right after it, and that a failed rebuild leaves the old file unchanged.
    - Any later step that rebuilds `messages` (as version 6 did) recreates the triggers and rebuilds the index in the same transaction.
  - **One path for every delete.** The delete trigger is the only thing that maintains the index. Explicit delete, the purge cascade, scheduled retention, evidence-only cleanup, and the store's delete-and-reinsert paths (the agent-turn backfill, parcel merges) all go through it inside their own transactions, and the citation protections are unchanged. Purge keeps its steps after commit: FTS5 `optimize`, `wal_checkpoint(TRUNCATE)`, `VACUUM`, backup deletion, and the eval that scans raw bytes, which now covers the index too. P1j tests each of these paths.
  - **What it removes:**
    - from §4: `fts_pending` and the store-managed index block;
    - from §5.1: the drains, the refused deletes, the "blocked" retention runs, the evidence-only export's pending-cleanup record in `settings`, the forced-fallback switch, the module-free CI job and the "degraded search" mode;
    - from §6: the purge step that issues `delete` commands itself.

    A test-only switch that makes the probe report "no FTS5" stays, so the failure message and the untouched file are both tested. §5.1 and §6 plan a `ledger doctor` that does not exist yet; P1j prints the Node version, the SQLite version and FTS5 there if it adds one.
  - **Older ledger builds.**
    - Builds from schema version 1 on refuse the migrated file (ADR-5).
    - Builds from before schema versions never read `user_version`. On a Node with FTS5 their writes go through the triggers and work; on one without, their writes fail. That case is accepted, and P1j narrows the promise in `src/migrate.mjs` to match.
    - A ledger process that opened the file before the migration keeps working on a Node with FTS5, because the triggers fire for it too. The upgrade notes still say to stop other ledger processes first.
    - Read-only opens (P3c: signing, `reviews verify`) never migrate and never need the index. Search opens the file writable, which migrates it first.
  - **If the probe fails on any lane** in milestone 2, ADR-21a is withdrawn, §5.1 stands, and ADR-21 is still worth doing for its first two reasons.
- **ADR-21b, one module opens SQLite (P1i).** `node:sqlite`'s API still changes on 26:
  - **The rename.** 26.11 renamed `DatabaseSync` and `StatementSync` to `Database` and `Statement`, keeping the old names as deprecated aliases ([DEP0210, DEP0211](https://nodejs.org/api/deprecations.html)).
  - **`undefined` binding.** 26.10 binds `undefined` as NULL. Node 22.14 refuses it with `ERR_INVALID_ARG_TYPE` (checked locally on 2026-11-30); 24.x was not checked.
  - **The rule, for `src/` only.** A new `src/sqlite.mjs` is the only file in `src/` that imports `node:sqlite`. It reads the class from a namespace import (`import * as sqlite from 'node:sqlite'`, then `sqlite.Database ?? sqlite.DatabaseSync`), because a named import of `Database` fails at link time on 24. Today `src/store.mjs` and `src/t3code.mjs` import it directly. Tests and evals may keep importing it. `tests/fixtures/count-opens.cjs` patches whichever class `src/sqlite.mjs` picks, and a test proves it still sees the opens (the P3c test depends on it).
  - **Probe scope.** The FTS5 probe applies to the ledger's own store, not to `t3code.mjs`'s read-only open of T3's database.
  - **Binding values.** Today every column of `review_events` and `messages` is `NOT NULL` or has a CHECK that refuses a stray NULL, and no table stores signatures (bundles are files). Code that binds values that feed a hash still checks each one first instead of relying on a throw, and any new nullable column in a hashed table gets a CHECK.
- **Rejected.**
  - **Require 22.16 or later:** that gets FTS5 now, but on a line with five months of support left, where `node:sqlite` is still 1.1.
  - **Require 26:** it has the longest support and the new class names, but it became Active LTS only on 2026-10-28 (release schedule), its `node:sqlite` changed twice in 26.10 and 26.11, and it would shut out the other supported LTS line.
  - **`>=24.15.0`:** this would also admit 25.x, which is out of support.
  - **Keep §5.1's optional index on 24:** we would maintain a pending table, drains and refusals for builds we no longer support.
  - **better-sqlite3 13:** its bundled prebuilds and lack of an install script lower the old install risk. But it is a native addon and a second runtime dependency, which we don't need while the built-in has FTS5. It stays the fallback if `node:sqlite` regresses, and would take an ADR of its own.
  - **A single binary (Node SEA or `bun build --compile`):** this would remove the Node requirement altogether. But SEA is still "1.1 Active development", and a binary channel is a separate distribution decision, not a baseline.
- **Consequences.**
  - A user on Node 22, on 24 below 24.15, or on 25 must upgrade Node.
  - Agent configs that `ledger install` wrote name `node` or `npx`, not a path. So they pick up the new Node only if the agent's own environment finds it. A desktop agent may not see a version manager's Node, and the start-up line shows which Node it ran.
  - A registration pinned to an older package version keeps running that version until it is reinstalled.
  - The next baseline review is due before Node 24's support ends in April 2028. Node 27, the first line on the yearly schedule, becomes LTS in October 2027 ([schedule announcement](https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule)).

## 21. Compressed transcripts (I4, 2026-12-12)

- **ADR-25, a second runtime dependency: `fzstd` 0.1.1, to read zstd-compressed transcripts (Ruslan's decision of 2026-12-12).** Codex keeps finished sessions zstd-compressed, 717 of 797 files on Ruslan's machine, and Node has a zstd decoder only from 22.15.0, above this package's floor of 22.14.0. Ruslan was asked whether to add a decoder package or to rely on Node's, and answered "Install fzstd". Card I4 builds it; the evidence is in `docs/evals/I4.md`.
  - **What it is.** A zstd decoder written in JavaScript: one file of 750 lines, MIT, no dependencies, no install scripts, one author (the author of `fflate`), last released in 2024. The version is pinned exactly, and the lockfile holds its integrity hash. It was installed with scripts off, and its source was read before it was used.
  - **Where it is used.** In `src/store/zstd-decoder.mjs` and nowhere else. `src/store/zstd.mjs` takes a decoder as a function, so tests pass their own.
  - **What it does not do, and what the ledger does instead.** Each was measured (the I4 eval):
    - It does not check a frame's stated size or checksum. The ledger counts the text block by block and compares the size, and checks the checksum with its own XXH64 (`src/store/xxh64.mjs`).
    - It does not follow a file's frames strictly. The ledger follows them itself (`src/store/zstd-frame.mjs`) and gives the decoder one whole frame at a time.
    - It does not bound its work: a compressed block of a few bytes can keep it in its copy loop for minutes, and it moves its whole window once for each block. The ledger runs a frame whose compressed blocks name more than 16 sequences under a deadline (`node:vm`'s timeout, in the same thread), checks the time again when every frame ends, and bounds a file's blocks times their windows. For a request, the decoder calls have about 4 seconds between them at the very most, and for a command-line file at every limit about six minutes, most of it the quarter millisecond each of up to 1,000,000 timed frames earns (card I4b would bring that down); the rest of the work on a request (frames of raw and run-length blocks, the checksum) is in proportion to at most 8 MiB of text and 2 GiB of window moves. A real request takes about a tenth of a second.
    - It does not check the entropy-coded content of a compressed block as libzstd does: it reads past the end of bit streams and tables as zeros, and a sequence that points before the start of the text copies zero bytes from an empty window. The ledger checks a compressed block's section headers and no further. A frame made by hand, or damaged, in that content can therefore decompress to other text, where libzstd would refuse some of them; a stated size or a checksum still catches what changes the length or the bytes. **This is not fixed** and is the main thing given up for running on Node 22.14. **Ruslan accepted it** (2026-12-13, confirmed 2026-12-24): `fzstd` stays as built, findings about hand-made or damaged frames of this kind go to card I4b and do not block, until Node's own decoder replaces `fzstd`. The rule and what still blocks are in `docs/evals/I4.md`.
  - **What it costs.** A dependency to watch, though a small and still one; about 100 MiB of text a second where libzstd gives several times that; a refusal by time, which depends on the machine as no other check does; and a 256 MiB limit on a compressed file, since a frame is held whole.
  - **Rejected.**
    - **Node's decoder alone**, with the floor as it is: it was built first and reviewed (pull request #214's first seven rounds), and on Node 22.14.0 it refuses every compressed transcript, which is most of Ruslan's Codex history.
    - **Raising the floor to 22.15 in this card:** ADR-21 moves the floor to 24.15, so `engines`, the README and the entry test would change twice.
    - **Node's decoder where the Node has it and `fzstd` elsewhere:** a damaged file could then import on one Node and be refused on another, and two decoders would need testing.
    - **A WebAssembly build of libzstd:** the reference decoder, but a binary in the package that cannot be read as this file can.
  - **When it goes.** When card P1h has moved the floor to a Node with zstd in `node:zlib` (ADR-21), `src/store/zstd-decoder.mjs` calls that instead and `fzstd` is removed. The frame check, the size and checksum checks and the tests stay; the time limit and the bound on window moves can go with the decoder they were written for.
