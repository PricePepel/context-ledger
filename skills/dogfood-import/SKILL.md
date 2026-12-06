---
name: dogfood-import
description: Try a context-ledger feature on the person's own transcripts without touching their real ledger or committing any transcript text. Use when a card's eval asks for a dogfood run, or to measure a feature on real sessions.
---

# Dogfood on real transcripts

AGENTS.md section 5: only aggregate numbers from real transcripts may be committed, never their text.

1. Use a throwaway database: set `CONTEXT_LEDGER_DB` to a new file under the session's scratch folder, never `~/.context-ledger/ledger.sqlite`.
2. Import the transcripts the person agreed to, for example `npm run ledger -- import --provider claude <file.jsonl>` (or `--provider codex`) for each, with that variable set.
3. Run the feature with the same variable set. Read its output yourself; do not paste transcript text into the eval, a commit, an issue or a message to another session.
4. Record only counts, rates and timings in `docs/evals/<card>.md`, with a note that the run cannot be replayed in review. Catalogue terms the code already holds may be named.
5. Delete the throwaway database and its `-wal` and `-shm` files when done.

To read the installed ledger instead, open it read-only; a command that refuses an older schema is asking you to start the ledger once to upgrade it.
