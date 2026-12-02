# Handoff history

Sections from before H17 that name no card, in their original order.

## Current checkpoint — one pixel look, swarm room and terminal welcome (2026-11-23)

The pixel console line is in `ruslan/console-v0` and goes to `main` with the release PR #88. Ali's U4, U4b and U6 (#51, #55, #56) and U7 to U10 (#82 to #85, #87) were merged on 2026-11-23, with Ali's approval in #56 (he also reviewed the console changes in #83 and #84) and Ruslan's for the release. Once #88 is merged, a fresh install from GitHub gets the pixel console with its swarm room, the library and the swarm page in the same pixel look, the terminal welcome on `start` and `install`, and the brand files in the package (U10: an installed copy used to come up without its colours, fonts and logo).

#88 also merged `main`'s P3c into the line (only `docs/evals.md` conflicted; both sides kept) and removed 22 stale board rows that the U6 merge of `main` (#82) had left beside `main`'s current ones. Suites on the release branch: node 654 pass, 10 skipped; Playwright 61 pass, 1 skipped. The live swarm from the console room on vLLM: 100 agents in 3.6–4.1 s on a warm server, about 20–22× faster than one after another, 100 of 100 verified and correct each time (evals, U7).

Next owner: Ali reports node test failures on his machine that come from its setup (where npm is installed, and OpenSSL), while CI is green. The tests look for npm's CLI next to `node`; the U10 test also checks `npm_execpath` and the distribution paths, but the P5c helper in `tests/npx-entry.test.mjs` does not (Codex noted it in the U10 review). Not done: `npm publish`, and team mode (one ledger joined from a second computer).

U11 (PR #89, merged 2026-11-23): at a terminal `start` explains how to sign in, with the link on a line of its own; piped output is unchanged. The swarm asks `http://127.0.0.1:8000/v1` when `SWARM_URLS` is unset, so a running vLLM is found without a setting, and `SWARM_URLS=off` turns live runs off. Tests that expect a simulated swarm must set `SWARM_URLS=off`.

## Current checkpoint — 2026-11-06

The initial import/search and CLI handoff cycles are implemented and tested. Claude reviewed the design and the CLI. The independent Codex reviewer checked the backend, browser and CLI and verified the review fixes. The fixtures are synthetic. Start a new eval cycle before adding format coverage, incremental imports, or automatic discovery. Preserve explicit user control over which transcript content is ingested and which handoff is shared.

## Current checkpoint — cycle 4 (M0 two-party negotiation, 2026-11-07)

Leo's M0 items from the latent-ledger roadmap are implemented on feature/semantic-graph:

- Schema v2: parties, offers, questions and cross-graph links.
- Canonical v2 identity, cache-stable graph context and an estimated savings meter.
- The stdio MCP adapter (`node src/mcp.mjs`).
- Negotiation rooms, where people confirm proposals in the browser.

Read the cycle 4 card table in [the delivery board](../graph-delivery.md) and the cycle 4 results in [the eval log](../evals.md). The work is committed locally and not pushed. (Later: it reached `main` through PR #1, merged on 2026-11-08.) Next steps:

1. Push, then watch Linux CI. The workflow now runs every node test file.
2. Run a live smoke test with Claude Code and Codex both connected over MCP to one ledger.
3. Rehearse the two-person demo flow from the README section "Negotiation room".

Known limits:

- Party names are self-asserted.
- The decisions route keeps honest agents out (it requires a browser same-origin fetch) but does not prove who clicked.
- A room is tied to two graph snapshots.
- Meter tokens are estimates.

Ali owns the benchmark and pitch. The `.claude/worktrees/` agent worktree and its branch can be removed once the cherry-picked commit 964f70d is pushed.

## Current checkpoint — cycle 6 (M2a warm latent pool, 2026-11-07)

Every milestone is now split into a Leo side and an Ali side (latent-ledger `leo/split-roadmap`). M2a follows that split:

- **Leo side** (`leo/latent-read`): the `latent_read` MCP tool, the `POST /api/latent/read` proxy with slice validation, the text fallback, and the gate runner `evals/latent/run.mjs`.
- **Ali side** (`ali/latent-pool`, worktree `context-ledger-ali`): the stdlib Python warm pool in `runtime/` behind vLLM. Leo's agent built it for Ali's review. Ali owns it and should approve the contract (`q-latent-contract`) before it merges.
- Neither branch is pushed. (Later: both reached `main` through PR #6, merged on 2026-11-08. PR #4, the draft for `leo/latent-read`, was closed without merging.) Ali's M0 benchmark (cycle 5) is PR #3. Ali requested a Tenki review on PR #1 and PR #3, and none has arrived yet.

To run M2a live from WSL:

```sh
bash runtime/serve-vllm.sh
cd runtime && LATENT_ROOT=<folder> ~/venvs/latent/bin/python -m latent_pool.server
```

Then start the ledger with `LATENT_ROOT` set to the same folder (Windows path) and `LATENT_URL=http://127.0.0.1:4320`.

Results are in the cycle 6 section of [the eval log](../evals.md). Next steps:

1. ~~Run the closed-model baseline.~~ Done: Claude Sonnet 16/16, latent pool 14/16 (see the eval log).
2. Ali reviews the runtime.
3. Triage Ali's benchmark finding that the graph context's stable prefix stays under the 1,024-token cache minimum (causes named in his handoff: session-ID line position, edge section order).

## Current checkpoint — cycle 7 (two-agent demo, 2026-11-07)

The demo runs on one laptop: the user's Claude Code plays Leo, the user's Codex plays Ali, and both connect over MCP to one ledger. Read [the run sheet](../demo.md) and the cycle 7 results in [the eval log](../evals.md).

- New MCP tools: `session_search`, and `session_read` with paging.
- Demo transcripts and reference graphs: `demo/`.
- Stage fallback: `demo/publish-reference.mjs`.
- Rehearsal: `demo/rehearse.mjs`.

Result: on a long session the graph handoff was about 3× faster and used about 5× fewer input tokens than the raw transcript, with the same accuracy. On a short session it saves tokens but not time.

The user's Claude Code (user scope) and Codex (`~/.codex/config.toml`, rebuilt after it was found corrupted) both connect to the ledger. A recorded take passed end to end after the fixes in the eval log's "Take 2" notes. Next steps: record the final video, then run more rehearsal rounds for a time estimate with a spread.

## Current checkpoint — cycle 9 (M2a tuning and the M2c measurement, 2026-11-10)

Branch `ruslan/m2a-m2c-tuning`, from `origin/main`, merged into `main` as PR #7 on 2026-11-12 (eb83866). The PR records no review, so Ali's review of the runtime part is still open (step 1). Read the cycle 9 sections of [the eval log](../evals.md) and "Result: the full measurement" in [the M2c doc](../m2c-latent-team.md).

- **Closed-model baseline re-run:** Claude Sonnet scores 8/8 with 8/8 citations on all three M2a sets in every run.
- **New fresh set:** `evals/latent/fresh.json` on `evals/latent/fixture-library`, written before tuning. `run.mjs` and `baseline.mjs` take `--set fresh`.
- **Strict citations, opt-in** with `LATENT_STRICT_CITATIONS=1`. The runtime limits quotes to real file lines (a structured-output enum) and asks for constants' literal values.
  - With Qwen2.5-14B-AWQ it scores 15/16 on the dev sets and 7/8 with 8/8 citations on the fresh set (strict grading since 2026-11-12), at about 2.9× the 7B time per question.
  - With the 7B model it costs citations, so it stays off by default, and the default 7B results are unchanged.
  - Ali should approve the runtime part (`docs/latent-read.md`, "pending Ali's approval").
- **Ledger grounding:** a quoted string literal in a finding's label must now appear on the cited lines.
- **M2c:** the gate passes on two seeds. Latent thinking needs real hidden states, but it does not beat one model solving alone, and between 30 and 50 steps the best value moves from sample to sample.
- **Follow-up of the PR #7 review (2026-11-12):** all three open lows are closed, and the live gate is re-run. See the cycle 9 follow-up sections of the eval log.
  - **Fresh grader:** stricter, measured at 81/90 against 90 independently labelled answers, with no right answer refused. The re-grade lowers some recorded fresh scores from 8/8 to 7/8. The gate verdicts stand.
  - **M2c:** `--block` gives disjoint samples. The disjoint re-run confirms the verdict.
  - **Runtime:** it folds whitespace exactly as the ledger does.
  - **Live re-run after f8ada62:** no loss on either setup. Accuracy is the same, and 14B held-out citations rose from 7, 7, 7 to 7, 8, 8.

Next steps:
1. Ali reviews the runtime changes, now on `main`: strict citations, and the whitespace fold in 8f00940.
2. Decide whether a 14B strict mode is worth 2.9× the latency for agents.
3. Measure grammar compile time at the enum caps (1000 choices or 60,000 characters).
4. Run M2c on an untied model.
5. Grade extra claims: the keyword grader still accepts 9 of 45 wrong answers that add a false detail. Use a judge model checked against a second judge (card G10 on [the delivery board](../delivery-board.md)).

## Current checkpoint — watchdog design for the latent team (2026-11-21)

Docs only, written on `ruslan/console-direction` (commit a467e6f) and brought onto `main` with W1. Cards W1 to W3 are on the board as Backlog; nobody has claimed them.

- [The watchdog design](../watchdog-security.md), version 2: one code watchdog per squad of up to 5 latent subagents and one code supervisor per run. It separates what holds by construction, what an exact check verifies, what is only a statistical check, and what is not covered, for four promises: honest hand-offs, hallucination, unnecessary actions, sensitive data.
- [The research report](../watchdog-research.md) behind it: about 95 sources, with the verification status of each group stated at the end.
- The main design decisions are listed under "Decisions taken" in the design. The one that touches the runtime: production squads use soft thoughts with no adapter, because only then is every thought an exact, recorded mix of tokens.
- No code and no evals in `docs/evals.md` yet. The evals are drafted in the design and move to the eval log when a card is claimed.

Next steps:

1. Leo and Ali read the design, in particular open question 3 (soft thoughts only).
2. Claim W1 first. Its first results are new numbers on our own runs: how often a replay matches, how often team and solver agree, and how often the squad changes the answer at all.
3. W2 is required before the latent team is given real project files or tools.
