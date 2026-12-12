---
name: dogfood-import
description: Try a context-ledger feature on the person's own transcripts without touching their real ledger or committing any transcript text. Use when a card's eval asks for a dogfood run, or to measure a feature on real sessions.
---

# Dogfood on real transcripts

AGENTS.md section 5: only aggregate numbers from real transcripts may be committed, never their text.

1. Use a throwaway database. Before the first command, set `CONTEXT_LEDGER_DB` to a new file under the session's scratch folder, and check it with `echo $CONTEXT_LEDGER_DB`. When it is unset, every ledger command uses `.context-ledger/ledger.sqlite` under the current folder, which in the person's checkout is their real ledger: never run a command against it.
2. Import the transcripts the person agreed to, for example `npm run ledger -- import --provider claude <file.jsonl>` (or `--provider codex`) for each, with that variable set.
3. Run the feature with the same variable set. Read its output yourself; do not paste transcript text into the eval, a commit, an issue or a message to another session.
4. Record only counts, rates and timings in `docs/evals/<card>.md`, with a note that the run cannot be replayed in review. Catalogue terms the code already holds may be named.
5. Delete the throwaway database and its `-wal` and `-shm` files when done.

To read the person's real ledger instead (the file their running ledger was started with: its `CONTEXT_LEDGER_DB`, or `.context-ledger/ledger.sqlite` in the folder it was started from), open that file read-only and write nothing to it. If a command refuses it because its schema is older, ask the person to start their ledger once, which upgrades the file; do not upgrade it yourself.
