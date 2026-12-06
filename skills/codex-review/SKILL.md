---
name: codex-review
description: Run one independent Codex review round on a card's branch in context-ledger, in two parts (spec, then code), and record the outcome. Use when a card's code is done and needs the review AGENTS.md section 4 asks for, or when fixes from an earlier round need re-checking.
---

# Codex review round

AGENTS.md section 4 asks for review by a different agent or model than the author. For Claude Code's work that is Codex, read-only.

1. Commit and push the branch first; review the committed diff, `git diff origin/main...HEAD`.
2. Write the prompt: `node skills/codex-review/scripts/review-prompt.mjs <card> <round> > prompt.txt` (from the repository root). Add a walkthrough of the changed files in reading order.
3. Run it read-only: `codex exec --sandbox read-only --json -C . -- "$(cat prompt.txt)" > review.jsonl`. It takes several minutes; run it in the background.
4. Read the last `agent_message` item. Each finding has a label (High, Medium, Low, Nit, Optional, FYI), a file and line, and usually a failing input.
5. Fix every finding with a regression test that fails on the old code. A finding outside the card's files goes to a Backlog card instead; say so in the eval.
6. Record the round in `docs/evals/<card>.md`: counts by label, what each fix was, what moved to the Backlog.
7. Repeat until a round has no High or Medium finding. Then run the four suites on the final commit and record them with the commit hash.

The reviewer's sandbox often cannot create temporary folders (EPERM). It says which tests it could not run; those are not failures.
