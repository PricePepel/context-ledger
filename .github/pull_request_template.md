## Card

<!-- Which card (docs/cards/<ID>.md) does this PR deliver? -->

## What and why

## Walkthrough

<!-- The changed files in the order a reviewer should read them, one line each: what changed there and why. -->

## Evidence

<!-- Each local command you ran after your last change, with its summary line (for example "check: 369 files, no findings"). -->

## Checklist (see AGENTS.md section 4)

- [ ] Card claimed in `docs/cards/<ID>.md` and its state updated; the generated parts of the board, `docs/evals.md` and `docs/handoff.md` left as main has them
- [ ] Acceptance eval written in `docs/evals/<ID>.md` before implementation, with its `Clarifications:` list (or `Clarifications: none`), and for a browser feature a `User's view` section listing what the user sees in each state
- [ ] Tests added: node:test and, for browser flows, Playwright
- [ ] `node scripts/check.mjs`, `node scripts/docs-index.mjs --check --base origin/main`, `npm run -s test:graph`, `node --test "tests/**/*.test.mjs"`, `npx playwright test` and, in `runtime/`, `python -m unittest discover -s tests -t .` pass locally, quoted under Evidence
- [ ] Independent review by a different agent or model, in both parts (spec, then code); every finding fixed with a regression test (a low finding from the last round may go to a Backlog card); `Nit`, `Optional` and `FYI` comments logged
- [ ] Each repeated review finding (AGENTS.md section 4, step 5) became a `scripts/check.mjs` rule or an API change, or `docs/evals/<ID>.md` says why no pattern can catch it
- [ ] Review outcome recorded in `docs/evals/<ID>.md`
- [ ] A checkpoint added at the top of `docs/handoff/<ID>.md` for the next owner
- [ ] No real transcripts, secrets, `.sqlite` or `.env` files committed

## Agents involved

<!-- e.g. implemented by Codex, reviewed by Claude Code, approved by @owner -->
