---
name: claim-card
description: Claim a card on the context-ledger delivery board and start its branch safely beside other sessions. Use before any work on a card, when the person names a card or asks to start one.
---

# Claim a card

Several sessions share this repository, often the same folder. Never switch branches or commit in the main checkout.

1. Run `node scripts/project-context.mjs <ID>` and open the lines it cites (AGENTS.md section 1: the board and handoff files are too long to read whole), then read the card in `docs/cards/<ID>.md`. Check no other `In progress` card owns the files you will change.
2. Cut a worktree from `origin/main`: `git fetch origin && git worktree add -b <owner>/<topic> ../context-ledger-<topic> origin/main`. Before every git command, run `git branch --show-current`.
3. Run `npm ci` in the worktree. Never link `node_modules` from another folder.
4. In `docs/cards/<ID>.md`, set the owner, the branch and the state `In progress`. Write the eval in `docs/evals/<ID>.md` before any code (what is tested, the expected result, the synthetic data), with a `Clarifications:` list.
5. Commit only the card, eval and handoff files, and push at once so others see the claim. Leave the generated parts of `docs/delivery-board.md`, `docs/evals.md` and `docs/handoff.md` as main has them.
6. Tell the coordinating session (titled "Agent watchdog security architecture") that you started, and ask it about any shared file another session's open PR also changes.
