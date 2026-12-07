---
name: codex-review
description: Run one independent Codex review round on a card's branch in context-ledger, in two parts (spec, then code), and record the outcome. Use when a card's code is done and needs the review AGENTS.md section 4 asks for, or when fixes from an earlier round need re-checking.
---

# Codex review round

AGENTS.md section 4 asks for review by a different agent or model than the author. For Claude Code's work that is Codex, read-only.

1. Commit and push the branch first; review the committed diff, `git diff origin/main...HEAD`.
2. Write the prompt from the repository root (the card needs a `docs/cards/<card>.md`). In a POSIX shell: `node skills/codex-review/scripts/review-prompt.mjs <card> <round> > prompt.txt`. In PowerShell: `cmd /c "node skills/codex-review/scripts/review-prompt.mjs <card> <round> > prompt.txt"`, because Windows PowerShell's own `>` writes UTF-16, which step 3 would hand to Codex as garbled bytes; `cmd` keeps the UTF-8 the script prints. Add a walkthrough of the changed files in reading order, saved as UTF-8.
3. Run it read-only. In a POSIX shell (bash, zsh, Git Bash): `codex exec --sandbox read-only --json -C . -- "$(cat prompt.txt)" < /dev/null > review.jsonl`. In PowerShell, which has no `<` redirection: `cmd /c "codex exec --sandbox read-only --json -C . - < prompt.txt > review.jsonl"` (the `-` reads the prompt from stdin, which ends with the file). Close its stdin as shown, or a background run waits for input forever. It takes several minutes; run it in the background. A `turn.failed` event (a usage limit, say) means no review happened.
4. Read the last `agent_message` item. Each finding has a label (High, Medium, Low, Nit, Optional, FYI), a file and line, and usually a failing input.
5. Fix every finding, High, Medium or Low, with a regression test that fails on the old code. A `Nit`, `Optional` or `FYI` comment does not block; put it on a Backlog card or in the review entry. A High or Medium finding outside the card's files still blocks: fix it here or get the owner's agreement in the PR, and record which.
6. Check each finding for a repeat: an earlier entry in `docs/evals/` reported a break of the same rule or the same misuse of the same API. Cite that entry, and add a `scripts/check.mjs` rule or change the API so the mistake cannot be written; if neither is reliable or practical, explain why in the eval. A finding that comes back on this card after a fix means the fix treated a case, not the cause: find the cause first.
7. Record the round in `docs/evals/<card>.md`: the commit reviewed, counts by label, and what each fix was. Repeat until a round on the final diff has no High or Medium finding; each Low finding from that last round goes to a Backlog card, named in the eval.
8. Run every check on the final commit and record them with the commit hash: `node scripts/check.mjs`, `node scripts/docs-index.mjs --check --base origin/main`, `npm run -s test:graph`, `node --test "tests/**/*.test.mjs"`, `npx playwright test`, and in `runtime/` `python -m unittest discover -s tests -t .`.
9. Anything touching security, export or signing also needs a human review; Ruslan's yes is needed to merge it.

The reviewer's sandbox often cannot create temporary folders (EPERM). It says which tests it could not run; those are not failures.
