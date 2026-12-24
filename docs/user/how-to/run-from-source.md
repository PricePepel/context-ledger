# Run from a checkout of the repository

*Moved from the README by card H23. Commands use a checkout of the repository, where `npm start` and `npm run --silent ledger -- …` stand in for `context-ledger start` and `context-ledger …` of an installed command.*

Requires Node.js 22.14 or later.

```sh
npm ci
npm start
```

`npm start` prints a one-time sign-in link (`http://127.0.0.1:4317/login?code=...`). Open it within 60 seconds: it works once and signs the browser in for 12 hours, or until the server restarts. The browser keeps its sign-in in the ledger page's own storage, which pages on other ports cannot read, and sends it with each request; it is not a cookie. For a new link, run `npm run --silent ledger -- login` (with the same `PORT` and `CONTEXT_LEDGER_DB` as the server). Without signing in, the page loads but every request says how to sign in.

Then choose the source agent and a JSONL file, then select **Import transcript**. Search terms are case-insensitive, and every term must appear somewhere in the session. The agent filter limits the results to Claude Code or Codex.

The browser takes files under 8 MiB. Import a larger one from a terminal. The command reads the file as a stream and writes to the same database, whether or not the server is running:

```sh
npm run --silent ledger -- import --provider claude path/to/session.jsonl
```

To find a session without knowing its file, list the ones Claude Code and Codex keep on this machine, then import one by its ID:

```sh
npm run --silent ledger -- import --list
npm run --silent ledger -- import --pick ID
```

The list shows the last 20 (`--limit 100` shows more, `--provider codex` only one agent's) from `~/.claude/projects` and `~/.codex`, or from `CLAUDE_CONFIG_DIR` and `CODEX_HOME` when they are set. It reads file names, sizes and dates only; a session is opened when you pick it. `import --latest` takes the session changed last, which is the one you are in when an agent is still working. Codex sessions marked `(compressed)` cannot be imported yet.

While the server is running, search and export from a second terminal:

```sh
npm run --silent ledger -- search --provider claude deployment
npm run --silent ledger -- handoff SESSION_ID
```

Every session belongs to a project. The browser imports into `default`; `POST /api/import` takes an optional `project` slug (lowercase letters, digits and single hyphens, at most 64 characters) and creates the project on first use. `--project acme` on `search`, or `project=acme` on `GET /api/sessions`, lists one project. Importing a file that is already stored keeps it in the project it already has.

Replace `SESSION_ID` with an ID from the search results. The handoff is Markdown with the source filename and original JSONL line number for each turn. Share the selected packet with the receiving agent when you want it to have that context.

Threads from T3 Code v0.1.10 can be imported from a copy of its database that you make: `npm run --silent ledger -- import-t3 COPY --list`, then without `--list`. Only threads run by Claude Code or Codex are imported. See [Importing T3 Code threads](../../integrations/t3code-import.md).

To send a hand-off someone can check, create a key once with `npm run --silent ledger -- keygen` (it prints the key fingerprint; give that to the receiver out of band), then sign into a new folder with `npm run --silent ledger -- handoff SESSION_ID --sign FOLDER`. The receiver runs `npm run --silent ledger -- verify FOLDER --fingerprint "FINGERPRINT"`, or checks it with OpenSSL alone. Signing redacts first: each value the secret checks find is replaced by `[REDACTED <kind>]`, and the manifest records how many replacements it made (values that sit together share one). The checks cannot find every secret, so read the hand-off before you send it (`npm run --silent ledger -- redact SESSION_ID` shows where they found something). See [signed hand-offs](../../signed-handoff.md).

Approve, edit or reject the nodes of a version 3 graph in the browser app's review section. Each decision is kept as an append-only review event, chained by hash. `npm run --silent ledger -- reviews verify` recomputes the chain and prints its length and head hash, or the first event that does not match. Events removed from the end would not show, so keep the head it prints and pass it later with `--head <hash>`. A signed hand-off records the head for you: `npm run --silent ledger -- reviews verify --bundle FOLDER --fingerprint "FINGERPRINT"` checks a ledger against it.
