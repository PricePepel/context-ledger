## Current checkpoint — CR1 review memory between Claude and Codex (2026-12-05)

Branch `claude/review-memory`, PR #183. The ledger now keeps a card's code-review rounds: findings, fixes, disputes and the stop rule. The author and the reviewer read and write them directly through three MCP tools, `code_review_brief`, `code_review_record` and `code_review_resolve`, instead of retyping earlier rounds into each prompt. Results are in [the CR1 eval](../evals/CR1.md).

- Store: `src/code-reviews.mjs`, with input checks in `src/code-review-input.mjs` and the append-only tables in `src/code-reviews-schema.mjs` (schema step 10). Routes: `src/code-review-routes.mjs`. Tools: `src/mcp/code-reviews.mjs`.
- `node scripts/review-round.mjs round --card <ID> --base <commit> --db .context-ledger/reviews.sqlite` runs a read-only Codex round against this checkout's adapter, using `-c` overrides only (`~/.codex/config.toml` is not touched). Use `resolve` to mark a finding fixed or disputed, and `brief` to print the thread. The run's log keeps evidence only, never review text.
- Eval harness: `evals/review-memory/`. `run.mjs` runs the two-arm synthetic loop, `report.mjs` totals it, and `backfill.mjs` loads the rounds already written in `docs/evals/` into a scratch ledger.

What the evals showed:

- Codex uses the tools reliably: every synthetic and real round called both.
- The ledger arm raised fewer closed findings again in total.
- It costs more total input tokens than a prompt hand-off, about the same uncached input, and the same defects found. Each tool call is an extra model turn.
- The prompt-size criterion failed at round 2.
- This card's own review ran 14 Codex rounds through the memory: 48 findings, 47 fixed and 1 disputed. It stopped for convergence with the stop rule not met. No finding has touched shipped code since round 9; rounds 10 to 14 found only eval-harness scorer and runner issues. See "Review outcome" in the eval.
- The eval runner now pauses a trial when the scorer cannot place a finding. Resume it with `node evals/review-memory/run.mjs --arm <arm> --out <dir> --label <label> --resume --decide rN.M=<defect|none>`.

Next owner:

- Run one more Codex round on the round-14 fixes (commit 15c8e9b) once the Codex usage limit resets: `node scripts/review-round.mjs round --card CR1 --base 129da59 --db .context-ledger/cr1-review.sqlite`. Round 15 failed on the limit before reading anything.
- Schema step 10 may clash with another card that adds a schema step (A6). Renumber at merge time if one lands first.
- Follow-ups, not started:
  - embedding hints for "similar on an earlier card" (word overlap found 5 matches in 844 real findings, 4 of them the same defect);
  - an AGENTS.md section 7 change to make `scripts/review-round.mjs` the default Codex review path;
  - a `ledger review` CLI command;
  - a lighter call pattern for the extra turns: the brief inlined in the prompt, with only `code_review_record` called.
