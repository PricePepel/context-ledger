## Current checkpoint — CR1 review memory between Claude and Codex (2026-12-05)

Branch `claude/review-memory`, PR #183 (merged). The round-15 fixes follow on branch `claude/cr1-round15`. The ledger now keeps a card's code-review rounds: findings, fixes, disputes and the stop rule. The author and the reviewer read and write them directly through three MCP tools, `code_review_brief`, `code_review_record` and `code_review_resolve`, instead of retyping earlier rounds into each prompt. Results are in [the CR1 eval](../evals/CR1.md).

- Store: `src/code-reviews.mjs`, with input checks in `src/code-review-input.mjs` and the append-only tables in `src/code-reviews-schema.mjs` (schema step 10). Routes: `src/code-review-routes.mjs`. Tools: `src/mcp/code-reviews.mjs`.
- `node scripts/review-round.mjs round --card <ID> --base <commit> --db .context-ledger/reviews.sqlite` runs a read-only Codex round against this checkout's adapter, using `-c` overrides only (`~/.codex/config.toml` is not touched). Use `resolve` to mark a finding fixed or disputed, and `brief` to print the thread. The run's log keeps evidence only, never review text.
- Eval harness: `evals/review-memory/`. `run.mjs` runs the two-arm synthetic loop, `report.mjs` totals it, and `backfill.mjs` loads the rounds already written in `docs/evals/` into a scratch ledger.

What the evals showed:

- Codex uses the tools reliably: every synthetic and real round called both.
- The ledger arm raised fewer closed findings again in total.
- It costs more total input tokens than a prompt hand-off, about the same uncached input, and the same defects found. Each tool call is an extra model turn.
- The prompt-size criterion failed at round 2.
- This card's own review ran 15 Codex rounds through the memory: 51 findings, 50 fixed and 1 disputed. It stopped for convergence with the stop rule not met. No medium finding has touched shipped code since round 9. Rounds 10 to 15 found eval-harness scorer and runner issues, plus one low doc mismatch. See "Review outcome" in the eval.
- The eval runner now pauses a trial when the scorer cannot place a finding. Resume it with `node evals/review-memory/run.mjs --arm <arm> --out <dir> --label <label> --resume --decide rN.M=<defect|none>`.

Next owner:

- The round-15 fixes (atomic report writes; no duplicate resolutions on a retried author turn) are covered by tests but not read by another Codex round. To run one: `node scripts/review-round.mjs round --card CR1 --base 129da59 --db .context-ledger/cr1-review.sqlite`.
- PR #183 merged before round 15's fixes were pushed; they are on `claude/cr1-round15`. Merging it needs Ruslan's yes, as CR1 touches secret redaction.
- Schema step 10 may clash with another card that adds a schema step (A6). Renumber at merge time if one lands first.
- Follow-ups, not started:
  - embedding hints for "similar on an earlier card" (word overlap found 5 matches in 844 real findings, 4 of them the same defect);
  - an AGENTS.md section 7 change to make `scripts/review-round.mjs` the default Codex review path;
  - a `ledger review` CLI command;
  - a lighter call pattern for the extra turns: the brief inlined in the prompt, with only `code_review_record` called.
