# Context Ledger — rules for every agent and contributor

These rules apply to every human and every coding agent (Claude Code, Codex, Cursor or any other) working in this repository. Claude Code loads them through `CLAUDE.md`; Codex and most other agents read this file directly. If a rule here conflicts with a personal or tool default, this file wins for this repository.

## 1. Read before you work

1. [docs/handoff.md](docs/handoff.md) — scope decisions and each card's newest checkpoint; a card's checkpoints are in `docs/handoff/<ID>.md`.
2. [docs/delivery-board.md](docs/delivery-board.md) — who owns what right now, built from one file per card in `docs/cards/`.
3. [docs/evals.md](docs/evals.md) — the index of acceptance evals; a card's eval and review rounds are in `docs/evals/<ID>.md`.
4. [docs/architecture.md](docs/architecture.md) and [docs/strategy/](docs/strategy/) when they exist on your base branch.

These files are about 900 KB together, so do not read them whole. Start with the map of them (card K1):

- `node scripts/project-context.mjs` — the cards that are not done, their owners and the newest handoff notes.
- `node scripts/project-context.mjs <card ID or words>` — the card, what was written about it, the files it touches and the related cards, each with its file and lines. `--budget <tokens>` widens it.

Then open the cited lines. The map is rebuilt from the files on every run; it shows where to read, and the files stay the record.

Do not start coding until you know which card you are working on.

## 2. Claim work on the delivery board

- Every piece of work is a card: one file, `docs/cards/<ID>.md`, holding its board row. Before you start, set the card's owner and state to `In progress` in your first commit, and push that commit promptly so others can see the claim.
- A pull request changes only its own card, eval and handoff files. It leaves the generated parts of `docs/delivery-board.md`, `docs/evals.md` and `docs/handoff.md` as they are on main, even though they are then stale: main rebuilds them with `node scripts/docs-index.mjs`, so open pull requests no longer conflict on them. Never edit those parts by hand. Run `git config merge.docs-index.driver "node scripts/docs-index-merge.mjs %O %A %B %P"` once per clone; with it, merging main settles the generated parts by itself. Without it, after merging main run `git checkout origin/main -- docs/delivery-board.md docs/evals.md docs/handoff.md`, even for files Git merged cleanly (`git checkout --theirs` resets only the files that conflicted).
- One owner per card. Do not edit files that an `In progress` card owned by someone else is changing; ask in the PR or add a new card instead.
- New ideas go on the board as `Backlog` cards. Do not widen a card's scope silently.

## 3. Branches and pull requests

- Never commit directly to `main`. All changes reach `main` through a pull request with green CI.
- Branch names: `<owner>/<card-or-topic>`, for example `vuek0/codex-agent-messages`, `claude/wave2-mcp`, `codex/g6-strategy`.
- Keep one card per PR. Rebase or merge the latest base before asking for review.
- Fill in the PR template checklist. A PR that skips a box must say why.
- Do not force-push shared branches, rewrite another owner's commits, or merge someone else's PR without their approval in the PR.

## 4. Definition of done for a feature

1. Write the acceptance eval first in `docs/evals/<ID>.md` (what is tested, expected result, synthetic data used). Under it, write `Clarifications:` with up to five questions whose answer would change the design or the eval, each as `- Q: … → A: …` (when the owner is away, take the recommended answer and say so), or `Clarifications: none`. For a browser feature, add a `User's view` section: one list item per state the user sees, so the person can check the agent understood before any code (card F5; `docs-index --check` enforces it).
2. Implement it with tests: `node:test` for units and APIs, Playwright for browser journeys.
3. Run everything locally: `node scripts/check.mjs` (the section 6 rules, on every tracked file; its messages say what to write instead), `node scripts/docs-index.mjs --check --base origin/main` (card files well formed, generated parts not edited), `npm run -s test:graph`, `node --test "tests/**/*.test.mjs"`, `npx playwright test`, and in `runtime/` the Python checks `python -m unittest discover -s tests -t .` (standard library only; torch checks skip). Claim a result only from output you ran after your last change to the files it checks (and run the check again after the last docs edit), and quote each command's summary line in the PR.
4. Get an independent review from a different agent or model than the one that wrote the code (for example Claude reviews Codex work and Codex reviews Claude work), plus a human for anything touching security, export or signing. The review has two parts:
   - Spec: does the change do what the eval says (nothing missing, extra or misread), and do the recorded results support every claim in `docs/evals/<ID>.md` and the PR?
   - Code: correctness, tests that would fail if the code were wrong, and the section 6 invariants.
   Give the reviewer the eval, the diff and the PR walkthrough, not your chat history, and never tell it what not to flag or how severe a finding is. Every defect it reports, high, medium or low, is a finding. High and medium findings block. A comment that is not a defect is labelled `Nit`, `Optional` or `FYI`: it does not block, and goes to a Backlog card or the review entry, never dropped silently.
5. Fix the findings, each with a regression test, and review the fixed diff again until a round, on the final diff, has no high or medium finding; a low finding from that last round goes to a Backlog card. Record the review outcome in `docs/evals/<ID>.md`, where the last round names the commit it reviewed (later edits that only record evidence or the outcome need no new round). A finding is a repeat when an earlier review in `docs/evals/` reported a break of the same rule or the same misuse of the same API (cite that entry). For a repeat, the fix also adds a `scripts/check.mjs` rule, or changes the API so the mistake cannot be written; if no reliable `scripts/check.mjs` rule can detect the mistake and no practical API change can prevent it, explain why in `docs/evals/<ID>.md`.
6. Add a checkpoint at the top of `docs/handoff/<ID>.md`, a level-2 heading with the date, saying what changed and what the next owner should do.

## 5. Data and secrets

- Tests, fixtures and reviews use synthetic transcripts only. Never commit real transcripts, customer data, `.sqlite` files, `.env` files, keys or tokens.
- Running the product on your own real transcripts ("dogfooding") is encouraged, but only aggregate numbers (counts, rates, timings) may be committed — never transcript text.
- Never paste credentials into prompts, issues, PRs or commits.

## 6. Engineering invariants

- Node 22, ES modules, no build step. Add a runtime dependency only with a short ADR in `docs/architecture.md`.
- `node scripts/check.mjs` enforces the rules it can see, on every tracked file, and its messages say what to write instead: loopback-only `listen`, no HTML sinks in code (`textContent`, never `innerHTML`), no raw control, format or bidi characters, and label lengths in code points. Do not restate those rules elsewhere; add to the check.
- The server also checks Host and Origin on every request.
- Anything printed to a terminal or exported must escape control, format and bidi characters (see `terminalJson` and `visibleText` in `src/text.mjs`).
- Imports stay explicit and user-controlled; no background collection of transcripts without consent.
- Tooling quirk: some agent editors turn typed escapes into raw invisible characters. Prefer `String.fromCodePoint(...)` or `\p{...}` classes; the check reports any that slip through.

## 7. Working across agents

- Hand work between agents with the local CLIs, from the repository root:
  - Ask Claude Code for a read-only review: `claude -p --permission-mode plan --output-format json -- "<prompt>"`
  - Ask Codex for a read-only review: `codex exec --sandbox read-only --json -C . -- "<prompt>"`
- Keep one agent responsible for edits on a card; others review or propose patches.
- End every session by updating the card's `docs/handoff/<ID>.md` and its state in `docs/cards/<ID>.md`, so the next agent — yours or someone else's — can continue without the chat history.

## 8. Commits

- Write commit messages that say what changed and why.
- Credit agents with a trailer, naming the model that did the work: `Co-Authored-By: <agent and model> <noreply@anthropic.com>` for Claude, or the equivalent for your agent.

## 9. Answering the person

- Work at the scope the person asked for. "The whole X" means all of X, not the part you worked on last; when a request could mean a narrow or a wide thing, say in one line which one you are doing before you start, and widen it if they asked for the wide one. (Learning loop: the `misread-request` kind of `ledger corrections` came back in two sessions; card F7.)
