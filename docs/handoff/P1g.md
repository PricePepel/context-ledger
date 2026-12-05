## Current checkpoint — P1g Node 24 baseline ADR (2026-11-30)

Branch `claude/p1g-node24-baseline` (worktree `Desktop\context-ledger-p1g`). Docs only, waiting for Ruslan's decision. `docs/architecture.md` §20 proposes three things:

- **ADR-21:** Node `^24.15.0 || >=26.0.0`, because Node 22's support ends 2027-04-30 and `node:sqlite` is a release candidate on 24.15+.
- **ADR-21a:** FTS5 becomes required. A migration indexes decoded `text_json` with triggers, and this replaces §5.1's optional index.
- **ADR-21b:** one `src/sqlite.mjs`, for Node 26's `Database` rename and its `undefined` binding.

The evidence is in `docs/stack-research-2026-11.md`. Codex and a fresh Claude subagent reviewed it, and every finding was fixed (evals, P1g).

Next owner:

- Once Ruslan approves, take P1h (`engines`, the start-up check and the CI lanes). Agree the AGENTS.md section 6 change with the coordinator, and check W2 #71's `package.json` change first.
- P1j (the index migration) starts only after P1h's FTS5 probe passes on Node 24.15.0, 24 and 26 on all three systems.
- P1i can run any time after approval.
- The duplicate ADR numbers P1g found were fixed by H24 (#132): L5's is now ADR-22 and H15's ADR-10b. ADR-21 stays P1g's.
