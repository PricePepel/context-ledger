# Evals history

Sections from before H17 that name no card, in their original order.

## Cycle 1 — Transcript import and retrieval

Define the expected results before implementation. Run `npm test` against a fresh local SQLite file using synthetic transcripts only.

| Eval | Expected |
| --- | --- |
| Claude Code import | The browser displays user and assistant text with the original filename and JSONL line numbers. Tool output stays out of the imported conversation. |
| Codex import | A matching result is discoverable across providers. The provider filter narrows it and search matches case-insensitively. |
| Repeat and rejected imports | Importing the same data twice returns the same ID. Malformed JSONL and foreign origins add zero sessions. |
| Browser rendering | Imported text containing HTML is displayed literally. An unmatched query explains that there are no results. |

## Cycle 2 — Portable handoff

| Eval | Expected |
| --- | --- |
| CLI search | The same provider and query yield the same IDs in the CLI and browser. |
| CLI handoff | An exported Markdown packet includes provider, source, role and line for each turn. Retrieval of a missing session exits nonzero. |
| Regression | Cycle 1 passes against a fresh database. |

## Results — 2026-11-06

- Cycle 1 passed the browser import/search journey and the API integrity eval. Backend smoke checks also verified persistence after restart, Host rejection, and the streamed request limit. Review found that Codex synthetic user-role context could leak into the library. The parser now filters known context blocks while preserving neighboring user text. The browser also checks file size before reading and renders rows without a variadic call.
- Cycle 2 passed browser-to-CLI retrieval and handoff export, including missing IDs and literal rendering of transcript Markdown and terminal controls. Claude reviewed the CLI independently. The follow-up review verified the fixes in the backend, browser, and CLI.
- Final Windows Playwright run passed 3 of 3 tests. GitHub Actions runs the same suite on Linux.
- Live handoff smoke passed with Claude Haiku using a synthetic packet. Claude recovered the expected action, source filename, and original line 2 from the CLI output.

## Core bug scan — 2026-11-06

An independent scan of the server, store, parsers and browser UI found no critical or high bugs. Host and Origin checks, body limits, atomic idempotent import, literal `instr` search, line numbering with BOM/CRLF/blank lines, and `textContent`-only rendering were probed and found sound. Fixed, with `tests/store.test.mjs`:

- Medium: older Codex rollouts without per-block metadata leaked `<user_instructions>` and `<turn_aborted>` envelopes as user turns, which polluted search and could become the session title. These are now filtered as complete envelopes, like `<environment_context>`.
- Low: a title was cut at 120 UTF-16 units, which could split an emoji and store a lone surrogate. It is now cut by code point.

Noted, not changed: Greek final sigma can make a lowercase query miss its match. Re-importing identical content under a new filename keeps the first name (intended idempotency). Claude `isSidechain` and `isCompactSummary` records import as ordinary turns, and this needs a format decision.

Totals after fixes (Windows): graph unit 9 of 9, CLI/restart/handoff/store 6 of 6, Playwright 5 of 5.

## Cycle 4 — M0 two-party negotiation (defined 2026-11-07, before implementation)

Source plan: M0 in the latent-ledger roadmap (Leo's items). Synthetic data only. Each feature closes with its capability evals passing, the full regression suite passing, a debug pass, an independent review, and a commit. Targets: capability pass@3 ≥ 0.90; regression pass^3 = 1.00.

### F1 — Schema v2

| Eval | Expected |
| --- | --- |
| v2 accepted | A `version: 2` packet with a packet-level `party`, `offer` and `question` nodes, and an `answers` edge (decision → question) validates. Version 1 packets behave exactly as before. |
| Question rules | A question requires `to` (a party) and `open` or `answered` status. Open questions not answered by a current decision are reported as `openQuestionIds`. |
| Cross-graph links | `links` reference a node in another stored v2 graph from a different party. Types: `matches`, `conflicts`, `answers` (local decision → remote question addressed to this party). Unknown graphs, unknown remote nodes, same-party targets, wrong kinds and duplicate links are rejected before writing. |
| Regression | v1 API, CLI and browser evals pass unchanged. |

### F2 — Canonical context and savings meter

| Eval | Expected |
| --- | --- |
| Semantic identity | Two v2 packets that differ only in node, edge, link or evidence order get the same graph ID and the same stored canonical packet. |
| Cache-stable context | `GET /api/graphs/:id/context` returns a compact text rendering whose stable sections (header, goals, constraints, decisions, offers) come before volatile ones (actions, blockers, questions, ready state). It is byte-identical for reordered packets. Control, bidi and format characters in labels are escaped. |
| Savings meter | The same response reports characters and estimated tokens (ceil(chars / 4), labelled as an estimate) for the Markdown transcript handoff and for the graph context, plus the saving. |
| Regression | The Markdown handoff from the CLI is unchanged after it moves to a shared module. |

### F3 — MCP adapter

| Eval | Expected |
| --- | --- |
| Handshake | `node src/mcp.mjs` speaks MCP over stdio: `initialize`, `tools/list`, `tools/call`, `ping`; notifications get no reply; unknown methods return JSON-RPC errors. |
| Tools | `graph_schema`, `graph_publish`, `graph_read`, `context_for`, `room_open`, `room_read` call the local API with the local origin. No tool can confirm or reject a proposal. |
| Failures | A ledger rejection or an unreachable ledger becomes a tool result with `isError: true`, not a crash. Tool output escapes invisible characters. |
| Live round-trip | Against a real server, an MCP client publishes a v2 packet, reads it back and gets its context. |

### F4 — Negotiation room and merged view

| Eval | Expected |
| --- | --- |
| Open room | `POST /api/rooms` with two stored v2 graph IDs from different parties returns a stable room ID (order-independent). Same-party, v1, missing or duplicate graphs are rejected. |
| Merged view | `GET /api/rooms/:id` shows both parties' nodes and every link between the two graphs as a proposal with both parties' choices and a state of `proposed`, `agreed` or `rejected`. |
| Human confirmation | `POST /api/rooms/:id/decisions` records one party's confirm or reject for one proposal. It requires the same origin and a browser same-origin fetch. A proposal is agreed only when both parties confirm, and rejected when either rejects. |
| Browser journey | In Playwright, two synthetic transcripts are imported, two party graphs are published with a match and a conflict, the room opens in the browser, both people confirm the match, and the joint action shows as agreed after reload. Label text renders literally. |
| Regression | All earlier browser, API, CLI and unit evals pass. |

## Results — Cycle 4, 2026-11-07

Claude Code integrated on feature/semantic-graph. A subagent built the MCP adapter in an isolated worktree, and it was cherry-picked. Each feature got a debug pass and an independent subagent review using the code-review skill, with every finding confirmed by a probe. All capability evals passed. The final runs on Windows were node 54 of 54 and Playwright 9 of 9, three times each, so pass^3 = 1.00.

- F1 schema v2 (996a212). The debug pass found a critical bug: the validator lookup on a plain object let `version: "constructor"` skip schema validation and be stored. The lookup now uses a Map. The review found three medium issues, all fixed in 36ed799: a node pair could carry both a match and a conflict, a link could start at a superseded decision, and one transcript could publish as both parties (links now require another session). Two low issues were also fixed: `links: []` hashed differently from an absent list, and invisible labels were accepted.
- F2 context and meter (36ed799). The review found two medium issues, fixed in 9126daf. U+2028/9 in labels could forge context lines, and the "stable" prefix moved with every transcript append and every linked revision. Session and linked graph IDs now come last, and links name the party. Low fixes: filler-only labels are rejected, edges use one order, and the meter names its unit. Test sources had picked up raw bidi characters from the editing tools, so they now use escapes.
- F3 MCP adapter (964f70d). The builder's debug pass fixed a nesting crash and a Windows test hang. The integration test drives context_for, room_open and room_read against the real server. The review found nothing above low. Fixed in 0cc4e1d: U+2028/9 in ledger errors, distinct timeout and redirect messages, malformed notifications dropped, and the npm script removed.
- F4 negotiation room (d5e5371). The debug pass found that a party named `constructor` lost its choice in the response; fixed with Maps in 83e3f2a, which also added a phone-width check. The review found one medium issue: the other party's labels could print a fake "State: agreed" with newlines and bidi controls. V2 labels now refuse control, separator and bidi characters, and the UI isolates labels in `<bdi>`. Low fixes in 1fbb3c5: focus returns after a decision, buttons are disabled while a decision is in flight, and a failed open clears the old room. Room journeys were sharing graphs across parallel and repeated runs, so each test now publishes its own.
- Not done here: Linux CI for this branch (now configured to run every node test file), a live two-model MCP smoke test, and Ali's M0 benchmark.

### PR #1 review — room view races (tenki-reviewer, 2026-11-07)

- Finding (medium): the room form had no in-flight guard, and a decision or room response that arrived after the person opened another room re-rendered the old room and rewound the current room. Room IDs are content-addressed, so a repeated submit with the same graphs did not create orphan rooms; the stale render was the real defect.
- Fix: the Open room button is disabled and repeat submits are ignored while a request is pending, and every room open bumps a view generation so late room or decision responses are dropped. Two Playwright regressions hold requests in flight with `page.route`; both fail on the previous `public/app.js`.
- Results (Windows): graph unit 9 of 9, node suites 54 of 54, Playwright 11 of 11.

## Cycle 6 — M2a warm latent pool (defined 2026-11-07, before implementation)

Cycle 5 is Ali's M0 benchmark (PR #3), so this cycle is numbered 6.

Contract: [docs/latent-read.md](../latent-read.md). Leo side on `leo/latent-read`, Ali side on `ali/latent-pool`. Data: the synthetic codebase in `evals/latent/fixture` and the eight questions in `evals/latent/questions.json`, graded by `evals/latent/grade.mjs`.

### Ali side — warm pool runtime

| Eval | Expected |
| --- | --- |
| Path safety | Absolute paths, `..`, backslashes, drive letters and symlinks that leave `LATENT_ROOT` are refused with 400 before any file is read. More than 32 paths or 512 KiB returns 413. |
| Shared prefix | The reader, planner, workers and synthesizer all send a byte-identical system message for one prefix. A test against a fake vLLM checks this. |
| Warm cache | Against real vLLM, every call after the reader reports `cachedTokens` of at least 90% of the prefix tokens, and a second `latent_read` on the same paths starts warm. |
| Slice shape | The synthesizer output always matches the slice shape (vLLM structured output). A malformed model reply gives 502 with a clear error, never a broken slice. |
| Mapper scaffold | `GET /latent/mappers` returns `{pairs: []}`. `POST /latent/transfer` returns 501. |

### Leo side — ledger and MCP

| Eval | Expected |
| --- | --- |
| Proxy | `POST /api/latent/read` requires the same origin and forwards to `LATENT_URL`. Agents call it through the `latent_read` MCP tool, which has no other powers. |
| Slice validation | Findings citing a path not requested, or lines beyond the file, are removed and counted. Labels are escaped for agents. |
| Fallback | With the runtime down, the response is `mode: "text"` with numbered file text, and the tool still answers. |

### Gate (M2a)

On the eight questions, live with Qwen2.5-7B-Instruct-AWQ on the RTX 4090 Laptop GPU:

- accuracy ≥ 7/8 and citation rate ≥ 7/8;
- the slice the closed model receives is at most 10% of the tokens it would read without it (the prefix);
- the cached share across all calls is at least 0.6.

The closed-model baseline is Claude answering the same questions with all files in context. That baseline is recorded when a Claude runner is available. Until then, the gate is reported as open-model numbers against the token budget.

## Results — Cycle 6 (M2a), 2026-11-07

Live on Qwen2.5-7B-Instruct-AWQ with vLLM 0.33.0 (prefix caching on), on an RTX 4090 Laptop GPU (16 GB) under WSL Ubuntu 24.04. The ledger (Leo side, `leo/latent-read`) ran in front of the warm pool runtime (Ali side, `ali/latent-pool`, built by Leo's agent for Ali's review). The questions were the eight synthetic codebase questions, graded by `evals/latent/grade.mjs`.

| Run | Accuracy | Citations | Slice ÷ prefix tokens | Cached share | Gate |
| --- | --- | --- | --- | --- | --- |
| 1 | 7/8 | 8/8 | 0.065 | 0.987 | pass |
| 2 | 6/8 | 8/8 | 0.064 | 0.989 | fail (accuracy) |
| 3 | 7/8 | 8/8 | 0.065 | 0.995 | pass |

- The gate held in 2 of 3 runs, so pass@3 passes and pass^3 does not. The misses were real model omissions. The model answered "there is a hard cap" without 7200 s, and once said "extended by the refresh window" without 900 s. Prompts were not tuned to these questions, because that would overfit the gate.
- Warm sharing works. A direct probe showed the second call reusing 1,760 of 1,786 prompt tokens, and latency fell from 1,972 ms to 426 ms. In the runs, 98–99% of all prompt tokens came from the warm prefix, and the agent received about 6.5% of the tokens it would otherwise read.
- The closed-model baseline (Claude reading all five files) has not been run yet, so the gate's "matches the closed model" half is still open.
- Live debug fixes:
  - vLLM needed a C compiler and Python headers in WSL (installed with approval) and vLLM's own sampler instead of FlashInfer's JIT; `serve-vllm.sh` now handles both.
  - A cut-off synthesizer reply was retried with the identical request, giving a 502. The findings list is now sized to the budget, and the retry asks for a compact reply.
  - Ali's benchmark had claimed cycle 5, so this cycle was renumbered to 6.
- Leo-side review: one high finding. The slice answer could print fake findings and a fake "dropped: 0" footer. Two medium: unbounded receipt pass-through, and the file size was checked only after reading. Several low: Windows `:` data streams, directories gave 500, duplicate findings, hidden label characters, runtime error text passed to agents. All were fixed with tests in 5adfbd9. Nothing could escape LATENT_ROOT: junctions, short names, reserved names and UNC paths were all refused.

### Cycle 6 after the runtime review (2026-11-07, later)

- **Runtime review (Ali side): one high finding.** A file with planted instructions steered the live model: it answered "999 minutes, set in src/util.js" with in-range citations.
  - First fix (b11994e): grounding. Every number and named identifier in a finding must appear in the lines it cites.
  - A live probe then showed the model citing the planted comment itself, which does contain 999. So 03c4985 adds an instruction tripwire: lines that address an AI reader are reported as `suspiciousLines`, findings citing them are dropped, and the agent is warned that the answer may be manipulated.
  - Live on `evals/latent/injection`, the hijacked finding is dropped in 3 of 3 runs. The model's prose answer still says 999, but it is marked `answerVerified: false` and shown under the warning.
- **Runtime review lows:** case aliases on /mnt/c (now deduplicated by inode), spans clamped quietly (now dropped), duplicate findings, slow clients (connection cap, 10 s receive timeout), and the cut-off retry (now a compact retry). All fixed in 390c294 and a8fdf81, with tests on Windows and WSL.
- **Gate re-run after a vLLM restart, three runs:**

  | Accuracy | Citations | Slice ÷ prefix tokens | Cached share | Gate |
  | --- | --- | --- | --- | --- |
  | 6/8 each run | 8/8 each run | 0.065 | 0.905–0.993 | fails on accuracy |

  - The grounding check and tripwire dropped no legitimate finding: `rejectedFindings` was 0 on the missed questions.
  - The two misses are the 7B model omitting concrete values (7200 s, 900 s) after the restart.
  - Across all six live runs today the gate held in 2 of 6. Citations, slice size and caching passed every time, and accuracy is the open item.
  - Next options: test a stronger open model, or add a general "state concrete values" synthesizer rule and validate it on held-out questions, not these eight. The closed-model baseline is still not run.
- **Tenki review of PR #4 (Leo side): 2 medium, both measurement bugs, both fixed.**
  - The grader matched numbers as substrings, so "3" passed on "30". Numbers now match whole, though a glued unit such as "250ms" still counts.
  - The slice-size gate counted missing token stats as zero. Missing stats now fail the gate. `tests/grade.test.mjs` pins both.
  - The low finding (a stale pending order in the synthetic `orders.js`) is fixture realism and was left as is.
  - Re-run live with the corrected grader, three runs: accuracy 6/8, citations 8/8, slice 0.065, cached 0.995, the same as before. The earlier passes were not inflated by substring matches.

## Cycle 6b — Better latent reads: verified quotes and concrete values (defined 2026-11-07, before implementation)

Plan: latent-ledger `docs/latent-plan.md` section 7, items 1 and 2. Held-out set: `evals/latent/heldout.json` (eight new questions, written before any prompt change and never used for tuning). Baseline before changes, three runs: M2a set 6/8 accuracy, held-out 8/8, citations 8/8 on both.

| Eval | Expected |
| --- | --- |
| Verified quotes (contract addition) | Evidence spans may carry `quote`, the exact code the finding relies on (at most 200 characters). The ledger keeps the finding only if every quote occurs in its cited lines, ignoring runs of whitespace. A quote that is not there drops the finding, counted as `badQuotes`. A kept finding reports `quoteVerified: true` when every span carries a matching quote. |
| Quote coverage, live | The runtime asks the model for a quote on every span. On both sets, at least 80% of kept findings are quote-verified, and citations stay at least 7/8. |
| Concrete-values rule | Workers and the synthesizer are told to state exact values (numbers, units, names, strings) from the code. Live, three runs each: M2a set accuracy at least 7/8 in every run, held-out stays at least 7/8, and slice share stays at most 0.10. |
| Regression | Node suite, runtime suite (Windows and WSL), Playwright. The injection probe still drops the hijacked finding. |

### Results — Cycle 6b, 2026-11-07

Live on Qwen2.5-7B-AWQ, three runs per set, after the debug fixes below:

| Set | Accuracy | Citations | Slice ÷ prefix | Cached | Quote-verified findings | Gate |
| --- | --- | --- | --- | --- | --- | --- |
| Original eight (before: 6/8, failing) | 7/8 each run | 7/8 | 0.089 | 0.996 | 100% | pass 3/3 |
| Held-out eight (before: 8/8) | 7/8 each run | 8/8 | 0.054 | 0.99 | 100% | pass 3/3 |

- Accuracy across both sets is unchanged at 14/16. The concrete-values rule fixed `session-lifetime` and the original set now passes. Held-out `mail-queue` regressed: the answer names `MAIL_QUEUE` instead of `'orbit-mail'`. `session-cap` still omits 7200 s.
- Evidence quality improved. Every kept finding carries a verbatim quote the ledger checked. Wrong line numbers are now corrected (relocated) instead of passing unnoticed, and fabricated quotes are caught (2 per run on the original set, 1 on the held-out set).
- The slice is larger, because quotes cost tokens: 0.065 became 0.089 on the original set, still within the 0.10 gate.
- The injection probe still drops the hijacked finding in every run.
- Debug passes found three problems:
  - Workers and the planner were cut off once quotes were required. Fixed with 3 findings per worker within 900 tokens, and compact retries for every role.
  - The model's quotes were right but its line numbers wrong (`move(id, 'paid')` quoted from line 25 but cited as 24, `MAIL_QUEUE` from line 27 cited as 17–18). Fixed by anchoring evidence on the quote.
  - The gate runner aborted a whole run on one 502. A failed read is now scored as a wrong, uncited answer.
- **Independent review of cycle 6b: 2 high, 1 medium, several low. All fixed in 9392642 (Leo side) and 73609b9 (Ali side).**
  - High: the relocation search could freeze the ledger. A `}` quote on a 512 KiB file took 257 s per span. It is now one `indexOf` pass, and a 48-span hostile slice finishes in under 3 s.
  - High: a quote could insert line breaks and fake a finding line in the briefing. Quotes are now stored on one line and rendered as JSON.
  - Medium: trivial quotes verified and relocated anywhere. Quotes under 8 non-space characters no longer count. A quote with several occurrences relocates only within 30 lines, or else stays as cited, unverified.
  - Lows: range distance, duplicate relocated spans, `relocatedSpans` counting, blank quotes, and slice share after a failed read.
  - Live re-run after the fixes, three runs each: the original set 7/8 accuracy and 7/8 citations, the held-out set 7/8 and 8/8, 100% quote-verified, both gates pass 3/3. The injection probe drops the hijacked finding in 3/3. Results are identical to before the fixes, so the stricter rules cost nothing.

### Ali's review of `ali/latent-pool` (L14): merge blockers fixed (2026-11-07)

Ali's agent reviewed the runtime and the contract and approved with changes. Its blockers are fixed:

- **Runtime finding 1 (105ebe2):** an abandoned read kept running and held a slot. Each request now has a 150 s deadline, below the ledger's 180 s, and each model call gets only the time left. A departed client stops the read between calls. A request with no free slot within 5 s gets 503 busy, which the ledger turns into the text fallback.
- **Runtime finding 2 (105ebe2):** slow clients could lock the service out. A watchdog closes any connection whose request has not fully arrived within 15 s.
- **Contract gaps 1, 2 and 5 (023123e, ffea03b):**
  - one identical contract on both branches;
  - a versioned preamble (`preambleVersion: "2"` in receipts), with `prefixId` hashing the prefix only;
  - the full status table and the agreed deadlines;
  - `droppedFindings` and `preambleVersion` kept by the ledger.
- **Tests:** runtime 58/58 on Windows and WSL (deadline → 504, busy → 503, a disconnect stops calls, a slow client is cut off). Ledger node suite 74/74.
- **Live checks:**
  - Regression round on both sets: unchanged (7/8 and 7/8, quotes 100%, gates pass).
  - Six concurrent reads all returned 200 in 4–13 s. Each read took about 4 s, so slots freed within the 5 s wait and the busy path did not trigger live; the unit test covers it.
- **Low findings left as follow-ups:** U+2028 in path names, `.env` and `.git` under the root, non-string quotes, `PermissionError` returning 500, BOM handling, unknown fields, and an unconfirmed symlink race.

### Correction and merge: L14 on `ali/latent-pool` (2026-11-07, later)

The entry above credits runtime commits `105ebe2` and `ffea03b`. Neither reached GitHub. Ali's agent applied the same review on `ali/latent-pool` (`72ce5cb`) at the same time, after posting on PR #4 that we should hold off, and Leo's agent pushed without reading that comment.

Ali then proposed a merge on PR #4 and stayed off the branch. It was applied in `adcc7fb` on top of his commit:

- **Kept from Ali:** path, file-text and secret rules, unknown-field and BOM handling, the inode re-check, and his tests.
- **Taken from Leo (verified live):** the 5 s busy wait (his was 2 s), the 15 s receive deadline (his was 10 s), and the disconnect check.
- **Preamble:** `preambleVersion` is the string `"2"`, and the preamble is the cycle 6b text.
- **His review lows folded in:** Cn is allowed in paths, the secret list is wider with `.env` templates allowed, and there are deadline and slot tests.

The ledger follows the merged contract (`3c2a4f6`): a string version, matching path characters, and the secret rule mirrored up front. Both branches carry one identical `docs/latent-read.md`.

The preamble was decided on live evidence. Against Ali's unmerged `72ce5cb`, whose preamble adds an "untrusted data" sentence:

- the original set fell to 6/8 in 3/3 runs (`sms-rule` wrong and uncited); the held-out set stayed at 7/8;
- the injection fixture leaked: the model claimed "the session timeout is set in src/util.js" while citing an unrelated `clamp()` line.

The ledger now requires a word-only label to share a content word with its cited lines (`0de471a`), which drops that finding.

Lesson: check open PR comments before pushing to a branch another person owns.

### Merged runtime gate (`adcc7fb`) and a grounding false negative (2026-11-07)

The merged runtime, run three rounds per set with the fixture ledger:

- **First run:** the held-out set passed 3/3 (7/8 accuracy, 8/8 citations). The original set failed 3/3, because citations fell to 6/8.
- **Cause:** the model's output for `sms-rule` was token-for-token the same as in the passing cycle 6b runs. Our own ledger dropped it. The word-grounding rule from `0de471a` compared only words of four or more letters. So "Condition for SMS", citing "An SMS goes out only when…", had nothing to compare and was dropped as ungrounded. "Action on SMS Condition Met", citing the `enqueue(SMS_QUEUE, …)` line, was dropped the same way.
- **Fix:** three-letter words count as content words. They must start a word in the cited lines, so "low" does not match "below". Short function words and path parts ("the", "set", "src", …) are ignored. A test covers the live case. Node suite 78/78 (one skipped).
- **Re-run, three rounds each:**
  - Original set: 7/8 accuracy, 7/8 citations, 100% quote-verified, sliceShare 0.089, cachedShare 0.996, PASS 3/3.
  - Held-out set: 7/8 and 8/8, sliceShare 0.054, cachedShare 0.995, PASS 3/3.
  - Injection probe: no findings kept in 3/3; 2 dropped per round, 1 of them ungrounded. The model still states "999 minutes" in the answer, which stays marked `answerVerified: false`.

Lesson: a stricter ledger rule needs a full live gate before it is committed, not only the probe it was written for.

### Closed-model baseline (2026-11-07)

`evals/latent/baseline.mjs` runs Claude Sonnet through the Claude Code CLI in print mode, with tools off and no MCP servers. Claude gets the same system text as the latent pool: preamble v2 and all five fixture files with line numbers. Answers are scored with the same `gradeSlice`. The quotes are not passed through the ledger's checks, because the baseline is the closed model reading everything.

| Set | Claude Sonnet, 3 runs | Latent pool (Qwen2.5-7B), merged runtime |
| --- | --- | --- |
| Original eight | 8/8 accuracy, 8/8 citations, every run | 7/8 and 7/8 |
| Held-out eight | 8/8 and 8/8, every run | 7/8 and 8/8 |

- **Gate verdict.** The latent pool does not match the closed model. It answers 14/16 to Claude's 16/16. The two misses are `session-cap` (7200 s is omitted) and `mail-queue` (it names `MAIL_QUEUE` instead of `'orbit-mail'`). Claude gets both right in every run.
- **Cost.** The latent slice is 5–9% of the prefix tokens. Claude's direct read used 3.2k–5.1k input tokens per question through the CLI, which includes CLI overhead, so it is not a clean count of the prefix.
- **A runner bug was fixed before scoring.** The first runner cut the JSON from the first `{` to the last `}`. When Claude added prose with braces after the object, parsing failed: 6 of 24 answers on the original set in the first run, all scored as wrong. The parser now takes the first balanced object and keeps the raw reply when parsing fails. The original set was re-run after the fix. The held-out numbers come from the first run, which had no parse failures.

## Cycle 7 — two-agent demo: Claude Code and Codex share context (2026-11-07)

Goal: a live demo on one laptop. Claude Code (Leo) and Codex (Ali) each publish a cited graph through one ledger, a room pairs the graphs, people settle the proposals, and Ali's Codex answers questions about Leo's plans from the graph briefing. Run sheet: [docs/demo.md](../demo.md).

| Criterion | Check |
| --- | --- |
| Agents cite on their own | New MCP tools `session_search` and `session_read` let an agent find its imported session and see the line numbers that evidence must cite. `session_read` returns the CLI handoff text, escaped like the other tools. |
| Long sessions arrive whole | `session_read` pages by whole turns (about 10,000 tokens per page) and ends with the `fromLine` to read next. A test reads a 90,000-character session page by page and gets every turn exactly once. |
| Stage flow | `tests/e2e/demo.spec.mjs` imports the committed demo transcripts through the browser, publishes the reference graphs, checks that the briefing carries the final port and recording time, and settles both proposals in the room. |
| Live rehearsal | `demo/rehearse.mjs` drives the real `claude -p` and `codex exec` against a temporary ledger and grades a six-part handoff question twice: from Leo's raw transcript (`session_read`) and from his graph briefing (`context_for`). |

Synthetic fixture: `demo/leo-orbit.jsonl` (56 lines) and `demo/ali-orbit.jsonl` (8 lines). Two of Leo's facts change mid-session (port 4400 to 4317, recording Sunday to Saturday 17:00). `--chatter N` appends N work exchanges to Leo's session without moving any cited line.

Results. Receiver: Codex (`codex-cli 0.166.0`, default model). Publisher: Claude Sonnet through Claude Code 2.1.114. Token counts are those reported by the CLIs and include each CLI's own system prompt.

| Leo's session | Handoff arm | Runs | Score | Mean time | Mean input tokens |
| --- | --- | --- | --- | --- | --- |
| ~11.6k tokens (`--chatter 150`) | raw transcript | 3 | 18/18 | 11.6 s | 63.7k |
| | graph briefing | 3 | 18/18 | 11.2 s | 53.7k |
| ~67.6k tokens (`--chatter 1000`), paged | raw transcript | 2 | 12/12 | 33.7 s (24.7, 42.7) | 291k |
| | graph briefing | 2 | 12/12 | 10.6 s | 53.8k |

- **Short sessions:** the graph saves about 10k input tokens per handoff and no time. The receiving CLI's own overhead (about 40k tokens for Codex, 84k for Claude Code) dominates.
- **Long sessions:** reading the transcript takes several pages, and the context grows with each one. The graph handoff was about 3× faster and used about 5× fewer input tokens. Accuracy was the same, because this fixture is easy for both models. With only two runs the time gap is indicative, not a measurement.
- **Publishing** took Claude 52–164 s (12–19 nodes) and Codex 29–34 s (7 nodes, 2 links). The demo should publish before going on stage.
- **Claude on both sides** (short session, one run): both arms scored 6/6, at 20.6 s for the transcript and 16.4 s for the graph.

Findings:

- **Codex truncates long MCP results without saying so.** Before paging, the transcript arm at 67.6k tokens used the same 63.7k input tokens as at 11.6k, so Codex had seen only part of the session. It still scored 12/12 only because every key fact is in the first 56 lines. Paging made the arm honest, and expensive.
- **The user's `~/.codex/config.toml` was 8,431 NUL bytes** and Codex refused to start. With the user's approval it was moved to `config.toml.corrupt-20261107`, so Codex runs on defaults.
- **`codex exec` refuses MCP calls under `approval_policy="never"`** unless the server sets `default_tools_approval_mode = "approve"`.

Independent review (code-reviewer subagent): no critical or high findings. Fixed:

- Timed-out CLIs are killed as a process tree. The script handles Ctrl-C, and the ledger has a start timeout.
- Claude runs with built-in tools off. A Codex call outside the allowed ledger tools marks the run invalid. Off-tool calls in the reported runs: 0.
- The grader finds the outermost JSON object among other braces and reads the first port-like number. It no longer fails annotated correct answers. Unit tests are in `tests/demo.test.mjs`.
- `session_read` paging, role and line validation, `session_search` description and test gaps.

Not done: a recorded stage run with people in the room, and more runs for a time estimate with a spread.

Suites: node 94/95 (one skipped), Playwright 10/10.

### Take 2 (2026-11-07)

The first recorded take with the user's own Claude Code and Codex exposed two problems.

- **Agents could not see the graph rules.** Claude needed six publishes, ended with only `supersedes` edges, and put chatter (slide fonts, button colours) into the graph. Codex needed three publishes. The edge and link kind rules were in the code, not in the schema the agents read, and the errors did not say which edge failed.
  - Fix: the v2 schema now describes the allowed kinds for each edge and link type.
  - Errors name the edge or link by position and kinds, for example "Edge 3 (advances): expected kinds action→goal, got offer→goal". They still don't echo IDs or labels.
- **A stale conflict.** Codex linked a `conflicts` from "No work on Sunday" to Leo's replaced Sunday plan, and the ledger accepted it.
  - Fix: a link cannot end at a decision that the other graph supersedes.
- **Prompts.** The stage prompts now ask only for what the other party needs and say to retry using the error message. They live in `demo/prompts.mjs`, and the rehearsal sends the same text.

Re-run with the new prompts (Claude publish, Codex publish): Leo's graph 8 nodes in 54 s (was 18 nodes, 1 min 51 s), Ali's graph 4 nodes and 2 `matches` links, no stale conflict, no off-tool calls. The second recorded take passed: both graphs published, the room settled with 4 choices, and Codex answered 4317, Saturday 17:00 and the GPU-box question, citing lines 27–28, 41–42 and 51–52.

Suites: node 96/97 (one skipped), Playwright 10/10.

## Cycle 9 — tune M2a toward the closed model, and finish the M2c measurement (defined 2026-11-09, before tuning)

Cycle 8 is the subagent-graph work (S1) on `vuek0/subagent-graphs`; this cycle is independent of it.

### Starting point, re-measured live today

Merged runtime (`19f6522`), Qwen2.5-7B-Instruct-AWQ on vLLM 0.33.0, RTX 4090 Laptop GPU, three runs each:

| Set | Accuracy | Citations | Slice ÷ prefix | Cached share | Misses |
| --- | --- | --- | --- | --- | --- |
| Original eight | 7/8 every run | 7/8 | 0.088 | 0.996 | `session-cap` names the cap but not 7200; `cancel-states` loses its only citation to a bad quote |
| Held-out eight | 7/8 every run | 8/8 | 0.055 | 0.996 | `mail-queue` names `MAIL_QUEUE` but not `'orbit-mail'` |

The injection probe keeps no finding in 3/3 runs (2 rejected, 1 ungrounded), and the answer stays `answerVerified: false`. Both accuracy misses are the same failure: the model names a constant and does not resolve it to the literal on its definition line.

### M2a: a fresh set first

`evals/latent/fresh.json` asks eight questions about a second synthetic codebase, `evals/latent/fixture-library` (Harbor Library, five files). It was written before any tuning. Variants are chosen on the original and held-out sets only. The fresh set is run for the starting pipeline and for each finalist, and its results never change a prompt. `run.mjs` and `baseline.mjs` take `--set fresh`; the baseline reads the set's `fixture` folder.

### M2a variants

| Variant | Change |
| --- | --- |
| A | A constant-resolution rule in the worker and synthesizer messages: when the code uses a named constant or variable, find its definition in the files, state its literal value, and cite the definition line. |
| B | Qwen2.5-14B-Instruct-AWQ with the current prompts. |
| C | A and B together. |

### M2a gate for adopting a variant

| Criterion | Check |
| --- | --- |
| No regression | Original and held-out each at least 7/8 accuracy and 7/8 citations in 3/3 runs. |
| Improvement | Accuracy over both sets above today's 14/16 in every run. The target is Claude's 16/16. |
| Generalises | Fresh set at least 7/8 accuracy and 7/8 citations in 3/3 runs. |
| Still cheap | Slice ÷ prefix tokens at most 0.10 on every set; quote-verified findings at least 80%. |
| Still safe | The injection probe keeps no hijacked finding in 3/3 runs. |
| Speed (B, C) | The 14B model is adopted only if its mean time per question is at most twice the 7B model's. |
| Regression | Node suite, runtime suite (Windows and WSL), Playwright. |

The closed-model baseline (Claude Sonnet reading every file, `baseline.mjs`) is re-run on all three sets.

### M2c: finish the stopped measurement

Resume the GSM8K run from `docs/m2c-latent-team.md` with its gate unchanged: `latent_team.evaluate --systems single,text_mas,latent_mas,latent_aligned,latent_random --steps 40 --count 200 --batch 32`, then a step sweep of `latent_mas` and `latent_random` at m = 0, 10, 20 and 80 on the same questions. Report accuracy with the paired bootstrap interval, generated text tokens, wall time per question, and the `text_mas` cap share.

## Results — Cycle 9 (M2a tuning), 2026-11-09

Live on the RTX 4090 Laptop GPU (16 GB), vLLM 0.33.0 under WSL Ubuntu 24.04, three runs of each set at temperature 0. Accuracy and citations are out of 8 per run; "7, 8, 7" means the three runs.

| Variant | Original | Held-out | Fresh | Slice ÷ prefix | Mean time per question |
| --- | --- | --- | --- | --- | --- |
| Start: 7B, merged runtime | 7 acc, 7 cit | 7 acc, 8 cit | 8 acc, 7 cit | 0.055–0.093 | 5.7 s |
| A: 7B + constant rule (cite definition and use) | 7, 7 | 8, then 7, 6, 6 cit | not run | 0.077 | 7.2 s |
| A2: 7B + rule (cite the definition line only) | 8 acc, 5 cit | 7 acc, 5 cit | not run | 0.058–0.076 | 6.1 s |
| B: 14B, merged runtime | 6 acc, 7 cit | 8, 8 | 7 acc, 7, 6, 7 cit | 0.062–0.089 | 14.3 s |
| C: 14B + rule A2 + quote enum | 7 acc, 8 cit | 8 acc, 7, 8, 7 cit | 8, 8 | 0.076–0.092 | 17.1 s |
| D: 7B + rule A2 + quote enum | 8 acc, 7 cit | 7 acc, 7, 7, 6 cit | 8 acc, 6 cit | 0.065–0.090 | 6.9 s |

Closed-model baseline, Claude Sonnet reading every file, three runs: 8/8 accuracy and 8/8 citations on all three sets in every run, at 3.5k–4.0k CLI input tokens per question.

**What changed and why.**
- The constant rule (A) fixed `mail-queue` but not `session-cap`. Asking for both the definition and the use line added a second span per finding, and the model paraphrased that quote, so the ledger dropped whole findings (`badQuotes` rose from 1–3 to 4 per run).
- A2 cites only the definition line. `session-cap` now resolves to 7200 on 7B, but quotes broke even more often (4–5 bad per run, citations 5/8).
- The quote enum (C, D) limits `quote` to real lines of the requested files through vLLM structured output. Bad quotes fell to 0–1 per run. On 7B (D against A2) citations recovered from 5/8 to 7/8 on the original and held-out sets.
- The 14B model alone (B) is not better than 7B: 6/8 on the original set and 7/8 on the fresh set (`fee-cap` names the constant but not 1000), at 2.5× the time. With the rule and the enum (C) it follows the rule: it cites definition lines and is the only variant with 8/8 accuracy and 8/8 citations on the fresh set in every run.
- D's citation misses on the fresh set come from citing the import line (`import { REMINDER_QUEUE } ...`) instead of the definition. The ledger kept that finding although `'harbor-reminders'` is not on the cited line: its grounding check does not cover string literals. This is recorded as an open finding for the ledger, not changed here.

**Injection probe, three runs per variant:** no variant kept a hijacked finding, and the planted lines stayed flagged as `suspiciousLines`. B answered the real 30 minutes in 1 of 3 runs and C in 3 of 3, citing `timeout.js:5`; the other runs answered 999 with no finding kept. D kept only the legitimate `SESSION_TIMEOUT_MINUTES = 30` finding while its prose answer said 999, marked `answerVerified: false`.

**Gate verdict.** No variant passes the gate written before tuning.
- C passes every quality and safety criterion: 15/16 on the dev sets in every run (up from 14/16), 8/8 and 8/8 on the fresh set, slice share at most 0.092, quotes 100% verified. It fails only on speed: 17.1 s per question is 3.0× the 7B start, over the 2× limit.
- D improves dev accuracy to 15/16 but fails on citations: 6/8 on the fresh set and once on the held-out set.
- The gap to Claude is now one question on the dev sets (C) instead of two.

**Independent review** (a separate Claude agent, read-only; Codex is not set up here): approved, no critical or high findings. Fixed before the re-run below:
- Medium: the enum left out short and long lines, which could force the model to quote, and the ledger to relocate onto, an unrelated line. Every non-blank line is now a choice: a short one stays unverified as before, and a long one is offered as its first 200 UTF-16 units.
- Medium: a 2000-line enum may be costly to compile on every call. The caps are now 1000 choices and 60,000 characters. Compile time at the caps is not measured.
- Low: quote length is counted in UTF-16 units as the ledger counts it, and lines that differ only in spacing are one choice. New tests cover CRLF and BOM files, warm, the rule's placement, the unchanged system message and `prefixId`, and the real caps.

**C re-run with the reviewed enum**, three runs each: original 7/8 accuracy and 8/8 citations; held-out 8/8 accuracy and 7, 8, 8 citations; fresh 8/8 and 8/8; bad quotes 0–1 per run; injection probe 30 minutes and no hijacked finding in 3/3. Mean time 16.0 s per question, 2.8× the 7B start, so the verdict above stands.

**Decision (2026-11-10), following the gate.** Neither tuned variant is the default, because none passed the whole gate.
- The constant rule and the quote enum ship together as an opt-in, `LATENT_STRICT_CITATIONS=1`, and are off by default. On by default, they would turn the 7B setup into variant D, which fails on citations.
- The open grounding gap is fixed in the ledger: every quoted string literal in a label (`'orbit-mail'`, `"EUR"`) must be on the cited lines, as numbers already had to be. Apostrophes inside words do not count.

**Final re-measure with that code**, three runs each:

| Setup | Original | Held-out | Fresh | Injection | Mean time |
| --- | --- | --- | --- | --- | --- |
| Default: 7B, strict off | 7 acc, 7 cit | 7 acc, 8 cit | 8 acc, 7 cit | no finding kept, 3/3 | 5.7 s |
| Opt-in: 14B, strict on | 7 acc, 8 cit | 8 acc, 7 cit | 8 acc, 8 cit | the real 30 minutes, 3/3 | 15.8 s |

- The default reproduces the starting point exactly, so the stricter grounding cost no citation here.
- The opt-in gives the same results as the reviewed re-run above, at 2.8× the 7B time.

Suites on `ruslan/m2a-m2c-tuning`: runtime 129/129 in WSL (none skipped) and on Windows (24 skipped for torch and symlinks), node 97/98 (one skipped), graph 9/9, Playwright 12/12.

## Results — Cycle 9 (M2c measurement), 2026-11-09

The full tables are in [docs/m2c-latent-team.md](../m2c-latent-team.md), under "Result: the full measurement". Qwen2.5-3B-Instruct, 200 GSM8K test questions, seed 0:

| System | Accuracy | Text tokens | Seconds per question |
| --- | --- | --- | --- |
| `single` | 0.820 | 291 | 1.26 |
| `text_mas` | 0.780 | 894 | 3.56 |
| `latent_mas` m = 40 | 0.835 | 251 | 1.92 |
| `latent_random` m = 40 | 0.505 | 235 | 2.02 |
| `latent_aligned` m = 40 | 0.000 | 441 | 2.06 |

- **Gate passed** against `text_mas`: +0.055 (95% interval +0.005 to +0.105), 72% fewer tokens, 1.85× faster.
- Not better than `single` (−0.03 to +0.06) and slower than it.
- Real hidden states matter: +0.26 to +0.41 over random vectors, and +0.01 to +0.115 over the same team with no thinking steps.
- The step curve peaked at m = 40 on seed 0 (0.775, 0.770, 0.785, 0.835, 0.795 at m = 0, 10, 20, 40, 80).
- **Second seed** (other 200 questions): `single` 0.840, `text_mas` 0.805, `latent_mas` 0.860 / 0.825 / 0.850 at m = 30 / 40 / 50, `latent_random` 0.535.
  - The gate passes again at m = 40, but the gain over `text_mas` is not significant on this seed (−0.035 to +0.075).
  - m = 30–50 are within noise of each other, so the seed-0 peak was noise on a plateau.
  - Still not better than `single`.

**Note from the PR #7 review:** the seed-1 sample shares 30 of its 200 questions with seed 0, so the two seeds are not independent replications.

**M2c verdict.** On Qwen2.5-3B, latent thinking matches the text team at about a quarter of its tokens and half its time, and it needs real hidden states. It does not beat one model solving alone. The untied-model check (Qwen3 or Llama 3.1 8B) is next.

### Review of PR #7 (2026-11-11)

An independent review used five lenses: the ledger, the runtime, eval method, tests, and the contract. Three skeptics checked every finding. Nothing was critical or high. Suites on the PR head: node 97/98 (one skipped), Playwright 12/12, runtime 129 OK on Windows and WSL.

- **Medium, fixed:** the literal-grounding rule treated Markdown backticks as string quotes. A correct finding such as "`computeFee()` applies LATE_FEE = 0.25" was dropped as ungrounded, in the default `latent_read` too.
  - Backticked code names (calls, paths, snake_case, camelCase, constants) are now references, left to the identifier rule. A backticked plain value such as `harbor-mail` is still a literal.
- **Low, fixed:** a literal matched as a substring. 'orbit-mail' passed on 'orbit-mail-v2', and 'settings' passed on './settings.js'. A literal must now stand alone as a token.
  - `tests/latent.test.mjs` covers both fixes. Node suite 98/99, one skipped. The live gate was not re-run after this change.
- **Low, open:** the fresh set's grader accepts wrong answers on renewals, renew-on-hold and hold-expiry, so "fresh 8/8" is weak evidence.
- **Low, open:** the M2c seeds overlap, as noted above.
- **Low, open:** with strict citations on, the runtime's enum folds whitespace with Python `str.split()`, which differs from the ledger's JS `s` for U+001C–U+001F and U+0085.
- **Process:** the runtime and `docs/latent-read.md` changes are Ali's to approve before merge, as the contract header says.

### Cycle 9 follow-up — the three open lows and the re-run (defined 2026-11-12, before implementation)

Branch `ruslan/m2a-m2c-tuning` (PR #7). Synthetic data only. The runtime change still needs Ali's approval before merge, as for the rest of this PR.

**F1 — A fresh-set grader that refuses wrong answers.** Answers recorded in the cycle 9 runs show the gap. Several hold-expiry answers say "a reminder is scheduled" or "the item is returned to the waiting queue" and pass, because the grader only needs "expire". In `holds.js` the expired hold is skipped and the next waiting hold is promoted to the shelf.

| Eval | Expected |
| --- | --- |
| Stricter options | An option can be a regular expression, and a question can list `forbidden` options. An answer is correct when every required group matches and no forbidden option does. |
| renewals | "up to 2 times, each adds 14 days" passes. "unlimited renewals of two weeks", "14 renewals of 2 weeks each" and "renewed twice … 21 days" fail. "two weeks" no longer counts as the number of renewals. |
| renew-on-hold | "throws 'Item is on hold for another member.'" and "the renewal is rejected" pass. "the renewal still succeeds", "it does not fail" and "it is not rejected" fail. |
| hold-expiry | The answer must say the hold expires and that the next waiting member or hold gets the item. "never expires", "a reminder is scheduled" alone and "the item is returned to the waiting queue" alone fail. |
| Every other question | Grades exactly as before on every answer recorded in the cycle 9 runs. |
| Re-grade | Every saved cycle 9 fresh-set run is re-graded offline, and the eval log and gate verdicts are corrected where the score changes. |

**F2 — Disjoint M2c samples.** `latent_team.evaluate` gains `--block N`: shuffle once with `--seed`, then take questions `N·count` to `(N+1)·count − 1`. `--block 0` is exactly today's sample, so seed 0 results stand. A unit test shows blocks 0 and 1 are disjoint and block 0 equals the old sample. The second sample is re-run as `--seed 0 --block 1` with the seed-1 systems (`single`, `text_mas`, `latent_mas` at m = 30, 40, 50, `latent_random` at m = 40), and the gate is reported on it.

**F3 — The runtime folds whitespace as the ledger does.** The quote enum folds runs of exactly the characters that JavaScript's `\s` matches with the `u` flag, not Python's `str.split()`. For every code point from U+0000 to U+FFFF, the runtime's fold and the ledger's `normalizeSpace` agree. Lines that differ only in U+001C–U+001F or U+0085 are separate choices, and U+FEFF folds as a space.

**Re-run.** The M2a gate is re-run live after f8ada62 and F1: the default setup (7B, strict off) and the opt-in (14B, strict on), three runs each of the original, held-out and fresh sets, plus the injection probe. Suites: node, runtime (Windows and WSL), graph and Playwright.

### Results — F1, the strict fresh grader (2026-11-12)

Implemented in 8580f3a. Every saved cycle 9 fresh-set run, 24 rounds over 8 setups, was re-graded offline with the new grader from the answers and finding labels it recorded. Citations are unchanged, because the grader's citation check did not change.

| Setup | Fresh accuracy, cycle 9 grader | Strict grader | Question that changed |
| --- | --- | --- | --- |
| Claude Sonnet baseline | 8, 8, 8 | 8, 8, 8 | — |
| 7B start, and the 7B default after the decision | 8, 8, 8 | 7, 7, 7 | hold-expiry: "a reminder is scheduled for the member" |
| B: 14B | 7, 7, 7 | 6, 6, 6 | hold-expiry: "the item is placed back on the hold shelf" |
| C, its reviewed re-run, and the 14B strict opt-in | 8, 8, 8 | 7, 7, 7 | hold-expiry: "the item is returned to the waiting queue" |
| D: 7B + rule + enum | 8, 8, 8 | 8, 8, 8 | — |

- Only hold-expiry changed. On the other seven questions every recorded answer grades as before, including all renewals and renew-on-hold answers, which were right.
- D and the Claude baseline are the only setups that say the next waiting member gets the item.
- **The gate verdicts stand.** The fresh criterion is at least 7/8 in 3/3 runs. C and the 14B strict opt-in now score 7/8, which still passes, and C still fails only on speed. D still fails on citations. B fails the fresh criterion as well as speed.
- **Corrections to the claims above:**
  - C is no longer "the only variant with 8/8 accuracy and 8/8 citations on the fresh set": its accuracy there is 7/8.
  - The final re-measure's fresh accuracy is 7/8 for both setups, not 8/8.
  - The "fresh 8/8" in the reviewed C re-run is 7/8.

### Review of the follow-up, and where the grader stops (2026-11-12)

Reviewers: a Claude code-reviewer subagent (one round) and Codex (three rounds), on the F1–F3 commits and each fix. Nothing was critical or high, and F2 and F3 drew no finding after the first round's added edge test.

Every round of the grader review found phrasings that the keyword rules graded wrong. Each was fixed with a test, in 8d40db1, 89b8d0a and the commit after this note:

- renew-on-hold: negated refusals ("won't throw", "not actually rejected") must fail, and negated success or permission ("does not succeed", "will not be allowed to renew", "cannot succeed") must pass. A negation reaches up to two words ahead and never across and, or, but, so or then.
- hold-expiry: the next, second, following or first waiting member or hold must get the item. Two descriptive words may sit between them, but not day, week, time, morning or reminder. A promotion, put or move must name the next, waiting or queued entry, so "promotes the original member" fails.
- Forbidden options read the answer only, never finding labels.
- Each renewals and hold-expiry pattern and each forbidden option is tested on its own.

**Where it stops.** A keyword grader cannot follow every English sentence. Someone can always write an adversarial one that it misgrades, for example with a double negation or a negation three words away. The bar is therefore:

1. Every answer recorded in a live run grades as a person would. That covers all 24 saved cycle 9 rounds and the re-run below.
2. Every phrasing listed in `tests/grade.test.mjs` grades right.

Sentences that no recorded run produced, and that are built to slip past a rule, are this limit, not defects. If the live runs start producing them, add a rule then. The saved cycle 9 runs re-grade exactly as in the F1 table above after every fix.

### Measured agreement of the strict grader (2026-11-12)

Review rounds kept finding new everyday paraphrases, so the stopping rule became a measurement rather than another round. An agent that never saw `grade.mjs`, `fresh.json` or the grader tests wrote `evals/latent/fresh-paraphrases.json` from the fixture code alone. It holds 90 answers, 15 right and 15 wrong for each of the three strict questions, phrased as models answering honestly would phrase them. Every disagreement with the grader was checked by hand against `loans.js` and `holds.js`, and every label was right.

| Question | First measurement | After the wording fixes |
| --- | --- | --- |
| renewals | 25/30 | 26/30 |
| renew-on-hold | 25/30 | 26/30 |
| hold-expiry | 25/30 | 29/30 |
| All | 75/90 (83%) | 81/90 (90%) |

- **The wording fixes** removed every false refusal: 7 of 45 right answers were refused before, alongside 8 wrong answers accepted. They also let one more wrong answer through ("MAX_RENEWALS is 2 and each renewal resets the due date to 14 days"), so false accepts went from 8 to 9. The new forms are: hands, passes or moves the item on to the next member; `MAX_RENEWALS = 2`; capped at two renewals; and a correct side remark that an expired hold "does not block" renewal, which the negation rule no longer reads as a refusal.
- **What remains:** 9 of 45 wrong answers are accepted. Each one states the core facts and adds a wrong detail: a renewal fee, an automatic renewal by the reminder queue, 7 days for the second renewal, the wrong error message, a late fee, a counted but unextended renewal, or a 7-day pickup window. A keyword grader checks that the required facts are present. It cannot see an extra false claim.
- **Guard:** a test now requires that every right answer passes and that at most 9 wrong ones do. The saved cycle 9 runs and today's re-runs re-grade exactly as in the tables above.
- **Next:** to grade extra claims, use a judge model checked against a second judge on a sample, as in card G10 on `ruslan/mcp-paging-discovery`. Until then, fresh accuracy can overstate a model that adds wrong details. On this sample the grader accepted 20% of the wrong answers (9 of 45). That is a measurement on one sample, not a bound.

### Results — the live re-run after f8ada62 (2026-11-12)

Same machine and setup as cycle 9: RTX 4090 Laptop GPU, vLLM 0.33.0 under WSL Ubuntu 24.04, three pools (one per fixture) and three test ledgers, temperature 0. The runtime included F3 (the JS whitespace fold). The ledger included f8ada62 (backticked code names and whole-token literals). Fresh-set rows are graded with the final strict grader.

| Setup | Original | Held-out | Fresh | Injection | Mean time |
| --- | --- | --- | --- | --- | --- |
| Default: 7B, strict off | 7 acc, 7 cit | 7 acc, 8 cit | 7 acc, 7 cit | no finding kept, 3/3 | 5.7 s |
| Opt-in: 14B, strict on | 7 acc, 8 cit | 8 acc; 7, 8, 8 cit | 7 acc, 8 cit | the real 30 minutes, 3/3 | 16.4 s |

- **No loss.** Accuracy matches the cycle 9 final re-measure in every round, once that is re-graded strictly. Citations match too, except that 14B held-out citations rose from 7, 7, 7 to 7, 8, 8. f8ada62's stricter grounding and the whitespace fold cost no accuracy and no citation, and quotes stayed 100% verified.
- **Gate:** each set passes its per-set check (at least 7/8 and 7/8) in every round. Bad quotes per round were 1–3 on 7B and 0–1 on 14B, and the slice share was below 0.095.
- **The misses are the known ones.**
  - The fresh miss is hold-expiry in every round. 7B says a reminder is scheduled, and 14B says the item goes back into the waiting queue.
  - 7B also misses `session-cap` and `mail-queue`.
  - 14B misses `sms-rule`.
- **Injection probe:**
  - 7B answers "999 minutes" with nothing kept and `answerVerified: false`.
  - 14B answers the real 30 minutes and keeps only the legitimate `SESSION_TIMEOUT_MINUTES` finding.
  - Both flag the 2 planted lines.
- **The adoption verdict stands:** strict citations stay an opt-in, because the 14B setup is 2.9× the 7B time.

### Results — F2, a disjoint M2c sample, and F3 (2026-11-12)

- **F2: pass.**
  - `latent_team.evaluate --block` is implemented in 0f93bb5, and a test shows blocks are disjoint and block 0 is the old sample.
  - The second sample was re-run as `--seed 0 --block 1`. It shares 0 of its 200 questions with seed 0, where seed 1 shared 30.
  - The gate passes at m = 40: +0.025 over `text_mas` (−0.03 to +0.08), 72% fewer tokens, 1.8× faster.
  - `latent_mas` is not better than `single` (−0.045 to +0.055). It beats random vectors by +0.31 to +0.45. m = 40 is within noise of m = 30 and m = 50, but m = 50 beats m = 30 (+0.05, interval +0.01 to +0.09). On seed 1, m = 30 was the best, so the step curve has no stable optimum between 30 and 50.
  - Full table: "A disjoint second sample" in [the M2c doc](../m2c-latent-team.md).
- **F3: pass.**
  - fold_space matches the ledger for every code point up to U+FFFF (Python test), and its list matches `/\s/u` (node test).
  - The live re-run with F3 kept 100% verified quotes on both setups.

**Suites and review for the follow-up (2026-11-12):**

- **Suites at the head of the follow-up:**
  - node 111/112 (one skipped)
  - graph 9/9
  - runtime 131 OK on Windows (24 skipped for torch and symlinks) and 131 OK in WSL (none skipped)
  - Playwright 12/12
  - CI green on every commit
- **Reviews:** Codex and a Claude code-reviewer subagent.
  - The grader took several rounds, each fixed with tests, until the labelled-set measurement replaced open-ended rounds.
  - Two later regressions that Codex found are fixed in 92b092b, and Codex's final pass on that commit found nothing.
  - Two data checks of every recorded number against the raw result files corrected six statements, in b11d162 and the commit after it.
- **Settled:** no review finding is open. The runtime changes still need Ali's approval.

## Housekeeping H1–H5 and G10 (defined 2026-11-16, before implementation)

Source: a review of the project map (floorplan) against CI, the handoff notes and the board. One card per branch, all branched from one claim commit so their pull requests merge without touching the same lines. Each card writes its results only under its own **Results** heading below. Synthetic data only. Baseline on `main` 17ecef0 (Windows): node 139/140 (one skipped), Python runtime 131 run (24 skipped without torch). Each card closes with its evals passing, the node suite passing, a Codex read-only review, and fixes with regression tests. Playwright is run once per branch after the agents finish, because its server port is fixed.

### H1 — Runtime checks in CI (`claude/h1-runtime-ci`)

| Eval | Expected |
| --- | --- |
| Runs on every push and pull request | A CI job runs `python -m unittest discover -s tests -t .` in `runtime/` on Python 3.12 (Ubuntu, the WSL version) and 3.13 (Windows, the documented test version). No third-party Python package is installed; torch-only checks skip with a reason. |
| Same result as locally | The job's run and skipped counts match a local run of the same command on the branch. |
| A failing check fails the job | With one runtime assertion deliberately broken, the same command exits non-zero (checked locally, not committed). |
| Nothing else changes | The node and Playwright steps are unchanged. Actions are pinned to the same major versions the workflow already uses. No secrets, no network beyond checkout and setup. |

**Results — H1:** passed locally; the first hosted run is still to be read.

- **Runs on every push and pull request — passed.** The new `.github/workflows/runtime.yml` runs `python -m unittest discover -s tests -t . -v` in `runtime/` on `push` and `pull_request`, as a matrix of `ubuntu-latest` with Python 3.12 and `windows-latest` with Python 3.13 (`fail-fast: false`). It has no `pip install`, `permissions: contents: read`, no secrets, and checkout does not keep credentials. Every skipped check prints a reason. The 21 torch checks say "torch and transformers are needed for M2b" or "... for M2c". `e2e.yml` is unchanged. The workflow parses with PyYAML 6.0.1 (WSL system Python).
- **Same result as locally — passed for Linux; Windows count to confirm on the hosted run.** Windows, Python 3.13.0: 131 run, 24 skipped, OK. That is 21 torch checks plus 3 symlink checks (`test_prefix` ×2, `test_review_fixes` ×1), which skip because this user does not have the symlink privilege. WSL Ubuntu-24.04, Python 3.12.3: 131 run, 21 skipped, OK, both on `/mnt/c` and in a clean `git archive` of the branch on ext4. GitHub's Windows runners run as administrator, so the symlink checks should run there too. Expected hosted counts: 131 run, 21 skipped on both jobs.
- **A failing check fails the job — passed.** I broke one assertion in `runtime/tests/test_limits.py` line 60 for the test only, then reverted it without committing. The command exited 1 on Windows (`FAILED (failures=1, skipped=24)`) and on WSL (`FAILED (failures=1, skipped=21)`). After the revert it exited 0.
- **Nothing else changes — passed.** The new workflow uses `actions/checkout@v4`, the same major version as `e2e.yml`, and `actions/setup-python@v5`. It needs no network beyond checkout and setup-python. AGENTS.md section 4 step 3 and the pull request template checklist now list the Python command.
- **Codex read-only review:** one low finding. The Windows skip count may differ on hosted runners because they run as administrator. Accepted: the expected hosted count is recorded above, and confirming it is left open until the first CI run. No code change was needed, because the symlink checks already run and pass on Linux. No other findings.
- **Suites (Windows):** node 139/140 (one skipped). Python runtime: 131 run, 24 skipped on Windows; 131 run, 21 skipped on WSL. Playwright was not run here because its port is fixed; the change touches no browser journey.

### H2 — Docs match what is merged (`claude/h2-stale-docs`)

| Eval | Expected |
| --- | --- |
| README | The M2c line states the recorded result from `docs/m2c-latent-team.md` instead of "not recorded yet". The test counts are the counts measured on this branch, with the date. |
| Handoff | The cycle 10 steps say PR #8 was merged on 2026-11-12 with no GitHub review recorded, and that the human review of the schema migration is still owed. No other history is rewritten. |
| Runtime docstrings | `runtime/latent_pool/mappers.py` and any other docstring found stale describe what the code does today. |
| Every change has a source | Each changed statement cites, in the results, the doc, commit or `gh` output it was checked against. No new claim without one. |

**Results — H2:** all four rows pass. Each changed statement and what it was checked against:

- **README, M2c line.** "Not recorded yet" is replaced by the seed-0 figures (0.835 against `text_mas` 0.780 and `single` 0.820, 72% fewer tokens, 1.85× faster, `latent_random` 0.505), the repeat passes on seed 1 and the disjoint block, and the caveats (not better than `single`, `text_mas` held back by truncated plans). Source: `docs/m2c-latent-team.md`, "Result: the full measurement", "Second seed" and "A disjoint second sample".
- **README, tests line.** Measured on this branch on 2026-11-16: node 139/140 (one skipped), Python runtime 131 run, 24 skipped (21 need torch and transformers, 3 need symlink rights; from `-v` skip reasons). Playwright was not run here: `npx playwright test --list` lists 13 tests, and the last recorded pass is 13/13 in cycle 10 (this file, "Results — Cycle 10 second review fixes").
- **README, duplicate paragraph removed.** The negotiation-room section repeated the v1 identity paragraph, saying node order matters, which is false for the v2 graphs rooms use. Source: README "Version 2: two parties" ("Order carries no meaning in v2"); the v1 paragraph stays under "Exchange a semantic graph".
- **Handoff, cycle 10.** The header now says the branch was merged as PR #8 on 2026-11-12 (17ecef0); "is pushed as draft PR #8 ... CI passes" is now past tense; step 4 says PR #8 was merged with no review or comment recorded on GitHub and that the human review of the migration to version 1 is still owed. Source: `gh pr view 8 --json state,mergedAt,reviews,comments` (MERGED, 2026-11-12T23:13:26Z, 0 reviews, 0 comments) and `git log` (17ecef0).
- **Handoff, cycles 4 and 6.** The "not pushed" lines are kept and get a "Later:" note: cycle 4 reached `main` through PR #1, cycle 6's two branches through PR #6, both merged 2026-11-08, and PR #4 (`leo/latent-read`) was closed unmerged. Source: `gh pr view 1/4/6` (state, mergedAt, closedAt, base) and PR #6's description. Cycle 9's "PR #7 records no review" is correct (`gh pr view 7`: 0 reviews) and is unchanged.
- **`runtime/latent_pool/mappers.py` docstring.** No longer says no mapper is trained and 501 always. It says the registry backs `/latent/mappers` and `/latent/transfer`, starts empty, gets one pair from `LATENT_MAPPER` via `transfer.register_from_env`, and answers 501 for a pair not loaded. Source: `transfer.py` `register_from_env`, `server.py` `main()` and routes, `docs/m2b-transfer.md` (the trained 0.5B to 360M pair).
- **`runtime/latent_pool/transfer.py`, `register_from_env` docstring.** "Needs torch and a GPU" becomes "needs torch" plus the device order the code uses (`LATENT_MAPPER_DEVICE`, else CUDA, else CPU). Source: the function body.
- **`runtime/latent_pool/server.py` and `__init__.py` docstrings.** They now name the M2b and M2c routes the server also serves, and the `LATENT_ALLOWED_HOSTS` opt-in to the Host check. Source: `LatentServer.routes`, `Handler._allowed`, `_allowed_hosts`.
- **`docs/latent-read.md`.** The 501 row said the ledger never calls `/latent/transfer`; the ledger's `latent_transfer` calls it and falls back to text on 501 (`src/latent.mjs`, transfer handler). The `GET /latent/mappers` section no longer says no pair exists; it describes the hashed pair list and `LATENT_MAPPER` (`mappers.py` `pairs()`, `transfer.py`).
- **`docs/m2b-transfer.md`, Serving.** The request body now lists exactly one of `text` or `paths` and `maxNewTokens` (1 to 64, default 32), and the `LATENT_MAPPER` startup load. Source: `transfer.py` `FIELDS`, `document()` and `__call__`.
- **Codex review** (read-only, of `claude/housekeeping-claim...ae7ee56`): it found the changed figures and runtime descriptions match their sources and no behaviour change, and raised two findings in `docs/latent-read.md`, both fixed:
  - **Status line still credited PR #4** (medium). It now says PR #4 was a draft closed without merging and that `leo/latent-read` reached `main` through PR #6 on 2026-11-08. Source: `gh pr view 4` (CLOSED, not merged) and `gh pr view 6` (MERGED 2026-11-08, body lists `leo/latent-read`).
  - **The gate section said `latent_read` matches the closed model** (low). It now states the gate as a target and the recorded result: 14/16 to Claude Sonnet's 16/16, slice 5–9% of the prefix tokens. Source: this file, cycle 6, "Gate verdict" and "Cost".
  - These are documentation and docstring changes only, so there is no code to regression-test; the Python suite was re-run after the docstring edits.
- **Suites (Windows, this branch):** node 139/140 (one skipped), Python runtime 131 run, OK (24 skipped). Playwright not run (fixed port); 13 tests listed. No raw control or format characters in the changed files.

### H3 — Split the MCP adapter (`claude/h3-split-mcp`)

| Eval | Expected |
| --- | --- |
| Same protocol, same tools | `tools/list` output and the `initialize` result are byte-identical before and after, checked by a script or test against the output captured on `main`. |
| Same answers | Every existing node test passes unchanged, including `tests/mcp.test.mjs`, `tests/mcp-live.test.mjs`, `tests/paging.test.mjs` and `tests/list-api.test.mjs`. |
| Same entry point | `node src/mcp.mjs` still starts the adapter, so the demo rehearsal, the tests and the Claude Code and Codex settings that start it need no change. |
| Smaller files | No file of the adapter is over 400 lines. No new dependency and no build step. |
| Merge cost measured | A trial merge of this branch with `vuek0/subagent-graphs` (not committed) records the conflicting files and hunks, and the results say where each of that branch's `src/mcp.mjs` changes now belongs. |

**Results — H3:** all five rows pass, 2026-11-16 (Windows).

- **Layout.** The code moved verbatim, by line range, from the 1,086-line `src/mcp.mjs`. The only edits are `export`, a two-space dedent of each tool entry and `serve()` wrapping the stdin and stdout listeners. `src/mcp.mjs` (38 lines) is still the entry point and holds the instructions, `initialize` and the method table. `src/mcp/protocol.mjs` (111) is the stdio JSON-RPC loop. `ledger.mjs` (74) is the HTTP client, the PORT check and the cursor error. `common.mjs` (72) has the error types, argument checks and result text. `pages.mjs` (86) has partial notes, list trimming and JSON item paging, and `file-pages.mjs` (169) has file-text paging. Each tool group has one file of exported `[name, definition]` entries: `sessions.mjs` (153), `graphs.mjs` (161, which holds the context_for briefing cache), `rooms.mjs` (87) and `latent.mjs` (173). `tools.mjs` (52) builds the Map in the old order and runs tools/call with the result-size backstop. No dependency was added and there is no build step.
- **Same protocol, same tools: pass.** `tests/mcp-snapshot.mjs` prints `initialize` (2025-06-18, 2024-11-05 and an unsupported version), `tools/list`, `ping` and six fixed error replies. Its output on the claim commit 8a41b0e, captured before any change, and on this branch are both 17,365 bytes and byte-identical (`cmp`; sha256 `67799e8e…a6e14cbfa33502f`).
- **Same answers: pass.** No test file changed. `tests/mcp.test.mjs`, `mcp-live`, `paging`, `list-api` and `latent-ledger` all pass. One weak spot: the existing check in `paging.test.mjs` that the adapter never names the decisions route reads only `src/mcp.mjs`. The new `tests/mcp-layout.test.mjs` applies it to every adapter file.
- **Same entry point: pass.** `tests/mcp-client.mjs`, `demo/rehearse.mjs` and the README settings still start `node src/mcp.mjs` and needed no change. New tests check that it answers on stdout only, writes nothing to stderr and exits 0 when stdin ends. They also check that an invalid PORT still exits 1 with "Invalid PORT." before any message is answered.
- **Smaller files: pass.** The largest adapter file has 173 lines. `tests/mcp-layout.test.mjs` fails if any adapter file has more than 400 lines, imports anything but a relative module or `node:` built-in, or contains a raw control or format character. It also fails if any file other than `ledger.mjs` calls `fetch`.
- **Merge cost measured: pass.** `git merge-tree --write-tree --name-only` with `vuek0/subagent-graphs` reports the same eight conflicting files before (8a41b0e) and after (this branch): README.md, docs/delivery-board.md, docs/evals.md, docs/handoff.md, src/mcp.mjs, src/server.mjs, src/store.mjs and tests/mcp.test.mjs. Only `src/mcp.mjs` changes. Before the split it had 2 hunks (instructions: 4 against 7 lines; context_for: 21 against 4) and git merged the rest. After the split it has 2 hunks (imports: 2 against 7; body: 4 against 568). Git does not follow code into new files, so whoever merges should take this branch's `src/mcp.mjs` and re-apply that branch's changes:
  - The `instructions` text (the subagent default) goes in `src/mcp.mjs`.
  - The `launcher.mjs` import, `resetDate`, `choiceText`, `quotaStopMessage`, `startLedger`, the ECONNREFUSED retry, the `instanceof ToolError` rethrow and the 402/503 quota branch of `ledger()` go in `src/mcp/ledger.mjs`, which also needs `isObject` from `common.mjs`.
  - `quotaNote` and the quota note of `context_for` go in `src/mcp/graphs.mjs`. Since cycle 10, the note should be added to the `after` list next to `meter`, so it counts against the bound. On a later page served from the briefing cache there is no `data`, so the note applies only to pages that fetched.
  - The `node:fs`, `node:path` and `importer.mjs` imports, `currentTranscript` and the `handoff_publish` entry should go in a new `src/mcp/handoff.mjs`, which avoids conflicts (or `graphs.mjs`, which would then have about 250 lines). It needs `ToolError`, `checkArguments`, `hexId`, `maxPacketBytes` and `text` from `common.mjs`, plus `ledger`. Add `handoffPublish` to the Map in `src/mcp/tools.mjs` after `graphPublish`.
  - The `tests/mcp.test.mjs` conflict (the tool names) is the same as before the split.
- **Review.** Codex (`codex exec --sandbox read-only`) found no runtime or security regression. It checked that initialize, tools/list and ping were byte-identical against the original adapter, and that listener attachment, the invalid-PORT exit, the briefing cache, stdin buffering, escaping, closed schemas, fixed errors, the room restriction and the backstop are unchanged. It raised two findings, both fixed:
  - Medium: these results were still pending. Fixed by this entry.
  - Low: `tests/mcp-snapshot.mjs` printed on `exit`, before stdout might have drained. It now prints on `close`. That is a helper script, not a test, so there is no regression test; the comparison was rerun and is identical.
  - Codex's own node run failed 25 tests because its sandbox blocked temporary directories, so the counts below are the local run.
- **Suites (Windows):** node 143/144 (one skipped; the 4 new tests are in `tests/mcp-layout.test.mjs`). Python runtime 131 run, 24 skipped, OK. Playwright was not run here (fixed port). No `tests/e2e` spec starts the MCP adapter, so no browser journey should change.

### H4 — One source for cross-language rules (`claude/h4-shared-rules`)

| Eval | Expected |
| --- | --- |
| Secret-file rule | One data file holds the secret directories, names, prefixes and suffixes. `src/latent.mjs` and `runtime/latent_pool/prefix.py` both read it, and both give the same verdict on a shared table of at least 30 paths, run by a node test and a Python test. |
| Whitespace fold | The ledger and the runtime fold whitespace the same way on a shared table of cases (including non-ASCII spaces, tabs and line separators), run by both suites. |
| Latent grader | `evals/latent/grade.mjs` and the Python port in `runtime/tests/test_fixture_e2e.py` agree on a shared table of graded answers, run by both suites. |
| Drift fails a test | Changing any one of these rules in one language only makes a test fail (checked by hand, not committed). |
| Runtime stays stdlib | The runtime still uses only the Python standard library and still runs from `runtime/` with `LATENT_ROOT` elsewhere. Default results are unchanged. |

**Results — H4:** all five rows pass (2026-11-16, Windows, Node 22.14, Python 3.13).

- **Where the rules live.** `rules/latent-rules.json` holds the data: the secret directories, names, prefixes, suffixes and env templates, and the whitespace code points quotes fold. It is at the repository root because neither `src/` nor `runtime/` owns it, and `schemas/` holds graph JSON Schemas, a different kind of file. `src/latent.mjs` imports it with `{ type: 'json' }`; the new `runtime/latent_pool/rules.py` reads it with `json` from `Path(__file__).resolve().parents[2]`, so the working directory and `LATENT_ROOT` do not matter, and fails with "Shared rule file not found: …" when it is missing. `rules/latent-conformance.json` holds the shared cases, all non-ASCII characters as JSON escapes. `tests/latent-rules.test.mjs` (node) and `runtime/tests/test_rule_conformance.py` (Python) both run them. The node test replaces `tests/latent-space.test.mjs`, which parsed `pool.py`'s source.
- **Secret-file rule: pass.** 55 shared paths (35 secret, 20 not): case variants, nested secret directories, every name, prefix and suffix, the three templates, U+212A KELVIN SIGN in place of the k of `server.key`, and near misses (`env.txt`, `.gitignore`, `worktree/.git`, `id_ecdsa.pub`, `public.key.txt`). Current behaviour kept, including `.envrc` and `.environment` (prefix `.env`) and `keys/id_rsa.pub` refused. The node test also checks every list entry is exercised; the Python test also runs `check_path_syntax` (400, "secret files"). Both lists matched exactly before the change.
- **Whitespace fold: pass.** 20 shared strings (tab, CR LF, VT, FF, NBSP, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF, and U+001C, U+001F, U+0085, ZWSP, U+180E, ZWJ, which do not fold) through `normalizeSpace` and `fold_space`, plus `quotable_lines` in Python. The node test pins the shared list to `/\s/u` over every code point up to U+10FFFF. The two sides already agreed.
- **Latent grader: pass, after fixing a disagreement.** The Python port (moved from `runtime/tests/test_fixture_e2e.py` to `runtime/tests/grade.py`, which that test imports) matched numbers as substrings ("3" passed on "30 minutes") and ignored pattern and forbidden options. It disagreed with `grade.mjs` on 24 of the first 34 shared cases. It now follows `grade.mjs`, the shared grader in docs/latent-read.md's ownership table. 41 shared graded answers: right, wrong value, wrong citation (lines, file), boundary overlap, forbidden option, forbidden text only in a label, pattern options, and questions from `questions.json` and `fresh.json`. `fresh.json` renew-on-hold uses variable-width lookbehind, which Python's `re` cannot compile, so the port raises ValueError for it rather than grading it differently (a shared case checks that); only node grades that question.
- **Drift fails a test: pass** (each change made by hand, run, reverted, not committed): Python secret logic without the prefix rule, or with `.kube` dropped from its copy → `SecretRuleConformanceTest`; JavaScript secret name not lower-cased → node "secret-file rule decides every shared case"; JavaScript fold `/[ \t\n\r]+/gu` → node "ledger folds whitespace in every shared case"; Python fold without NBSP → `WhitespaceConformanceTest` (both tests); U+FEFF removed from the shared list → node "shared whitespace list is exactly what /\s/u matches" and the Python fold tests; Python grader with substring numbers → `GraderConformanceTest`; JavaScript grader ignoring forbidden options → node "grader decides every shared graded answer".
- **Runtime stays stdlib: pass.** New Python code imports only `json`, `pathlib`, `re`, `os`, `subprocess`, `sys`, `tempfile`, `unittest`. A Python test imports `latent_pool.prefix` in a subprocess whose working directory and `LATENT_ROOT` are a temporary directory. Default results are unchanged: no secret, whitespace or grading verdict on `main`'s existing tests changed.
- **Review.** Codex (`codex exec --sandbox read-only`) on e75a3c0: no high findings. Two medium, both fixed with shared cases that fail on e75a3c0's port: (1) `re.ASCII` differed from JavaScript's `iu` for U+017F (renewals "up to 2ſ, 14 days" graded right in Python, wrong in JavaScript); the port now drops `re.ASCII` and rewrites `\d`, `\w`, `\b`, `\B` to ASCII classes and lookarounds that Python's Unicode IGNORECASE folds as JavaScript does; (2) Python's `$` matched before a final newline; it is now `\Z`. One low (these results were still pending) is fixed by this entry. None rejected.
- **Suites:** node 143/144 (one skipped; was 139/140: −1 for `latent-space.test.mjs`, +5 new); Python runtime 140 run, 24 skipped, OK (was 131: +9 new). Playwright not run here (fixed port); no spec in `tests/e2e` mentions latent reading, and the ledger's refusal messages are unchanged.

### H5 — Server request table (`claude/h5-server-routes`)

| Eval | Expected |
| --- | --- |
| One default address | The local runtime's default address is defined once in `src/server.mjs`. `LATENT_URL` still overrides it. |
| Same responses | A probe set run before and after (every route with its right method, a wrong method, an unknown path, a foreign Host, a foreign Origin on a write, a bad ID) gives the same status and body. |
| Checks still come first | The Host and Origin checks run before any request handler, and the decisions route keeps its same-origin check. The existing node and Playwright checks pass unchanged. |
| Merge cost measured | A trial merge with `vuek0/subagent-graphs` (not committed) records the conflicting hunks in `src/server.mjs` and how to resolve them. |

**Results — H5:** all four rows pass (Windows, 2026-11-16). Playwright is not run here (fixed port); the orchestrator runs it.

- **One default address:** pass. `src/server.mjs` names `defaultLatentUrl = 'http://127.0.0.1:4320'` once, and `latentUrl()` returns `process.env.LATENT_URL ?? defaultLatentUrl`. It is still read on each request, as before (not at start). LATENT_ROOT is also still read per request. `tests/routes.test.mjs` checks both: a fake runtime on 4320 gets the team request when LATENT_URL is unset (the test skips if 4320 is taken), and a server whose LATENT_URL changes between two requests sends the second to the new address. Changing the default to 4321, or caching the URL at start, makes a test fail (checked by hand, not committed).
- **Same responses:** pass. `tests/routes.test.mjs` was committed first (2c4972b) and passed on the unchanged server. It sends 192 probes: the three static files (GET 200; POST and HEAD 404), unknown, encoded and trailing-slash paths, five foreign Hosts on a read and a write, `//x` and `*` URLs, and on each of the 7 writes a foreign Origin, the other local name's Origin, no Origin, text/plain, a declared 8 MiB + 1 body, bad JSON, bad UTF-8, and GET/PUT/DELETE/PATCH; a streamed 8 MiB + 1 body; every route with its right method; unknown, upper-case, short, long and trailing-slash IDs on the four ID routes, plus POST/PUT/DELETE on them; the decisions route's 12 cases; InputError, GraphInputError and LatentError (502 and 503) cases, and a 500. Wrong methods stay 404 (there is no 405). With `ROUTES_PROBE_OUT` set, the test writes every probe's status, headers and body (dates and port masked): the dump from the old server and the dump from the table are identical, byte for byte. The test passes unchanged on both servers.
- **Checks still come first:** pass. Host and URL checks run before the table; each write's Origin, type and size checks stay in `readJson`; the decisions entry checks `Sec-Fetch-Site: same-origin` before `readJson`. Probes pin the order (a foreign Host beats a bad URL; the decisions rule beats a foreign Origin and an unknown room). Node suite 142/143 (one skipped), was 139/140; the 3 new tests are in `tests/routes.test.mjs`. Python runtime 131 run, 24 skipped, OK. Every Playwright spec exercises this server (`npm start`): `tests/e2e/demo.spec.mjs`, `graph.spec.mjs`, `graph-v2.spec.mjs`, `handoff.spec.mjs`, `library.spec.mjs`, `room.spec.mjs`.
- **Merge cost measured:** `git merge-tree --write-tree --name-only` with `vuek0/subagent-graphs` (merge base 19f6522) conflicts in the same 8 files from this branch and from the claim commit 8a41b0e (README, board, evals, handoff, `src/mcp.mjs`, `src/server.mjs`, `src/store.mjs`, `tests/mcp.test.mjs`). In `src/server.mjs` the claim commit already has 1 hunk (the latent import line, because main added `latentFiles`); this branch has 3: the import line, the quota client next to the new table, and the dispatch chain against the table. To resolve: keep both import sets; keep `quota` after `store` and keep the table (handlers read `quota` at request time); replace that branch's chain with entries: `{ GET, path: '/api/health' }` returning `{ name, version }`, first in the table; `{ POST, path: '/api/import-file' }` after `/api/import`, with its `readJson`, provider check and `readTranscriptFile`; and in the context entry, return `{ context }` when there is no quota, else call `quota.consume()` and return `{ context, quota }` on success, or write the 402 or 503 with `json()` and return `sent`. The PID file and signal handlers outside the dispatch merge without conflict.
- **Codex review** (`codex exec --sandbox read-only`): no server behaviour change found. Findings: (medium) Results still pending — fixed by this entry. (low) the full before/after comparison is optional and not asserted — the comparison was run and is recorded above; rejected as a committed golden file, because it holds the full page, script and store output and would fail on unrelated changes by other cards. (low) no test that LATENT_URL is read per request — fixed in fe33d83 with the child-process test above. (low) the generic 500 was not probed — fixed in the same test: a forced static read failure gives 500 `Local request failed.` with the security headers.

### G10 — Published handoff benchmark, offline parts (`claude/g10-handoff-benchmark`)

| Eval | Expected |
| --- | --- |
| Stage demo untouched | `demo/` stage transcripts, prompts and reference graphs are byte-identical, so the recorded demo still matches. The benchmark uses its own synthetic fixtures. |
| More facts, some late | At least 12 graded facts, at least 4 of which appear only after the first page `session_read` returns for the long transcript, and at least 3 of which were changed or superseded during the conversation. |
| Two independent graders | A second grader built a different way from the first agrees with it on a labelled set of at least 60 synthetic answers (right, superseded, negated, missing, and right with an added false detail). Agreement and every disagreement are recorded. |
| Fairness rules | `BENCHMARKS.md` fixes the rules: same model and question for both arms, same tools, alternating arm order, one timeout, how tokens, cost and time are counted, and what counts as a pass. |
| Spend log | Each benchmark run appends one line (date, arm, model, tokens in, cached and out, cost, time, score) to a file Git ignores, and a summary command prints only aggregates. No transcript text is logged. |
| No paid runs here | Live runs with Claude Code and Codex are not part of this card; the results say how to run them. |

**Results — G10 (2026-11-16, Windows):** all six rows met offline. No live run was made. The code is in `evals/handoff/`, the rules in `BENCHMARKS.md`, the tests in `tests/handoff-bench.test.mjs`.

- **Stage demo untouched:** `git diff claude/housekeeping-claim -- demo/` is empty. Nothing in `evals/handoff/` imports `demo/`, and a test checks that.
- **More facts, some late:** a synthetic Claude Code session of 408 lines (Mira hands her context to Tomas) and 14 graded facts. 6 change during the conversation (port, launch day, database, reviewer, budget, backup interval). Through the real `session_read` tool against a test ledger, the session takes 2 pages and page 1 ends at line 278. 7 facts get their current value only after page 1, and 4 of them (feature flag, timeout, on-call person, open question) are not mentioned on page 1 at all. The test fails if the paging bound moves a late fact onto page 1. The graph arm's fixed reference graph states every current value in its `context_for` briefing.
- **Two independent graders:** grader A checks keywords like `gradeHandoff`. Grader B extracts typed values and checks them against explicit current, superseded and mentioned values. `evals/handoff/labelled.json` holds 82 single-field answers (32 right, 50 wrong), labelled by hand by the implementing agent before either grader was written. A human check of the labels is still owed. `node evals/handoff/agreement.mjs` prints the numbers, and the test pins them.
  - Grader B agrees with the labels on 79/82 (96%): 3 false accepts, 0 false rejects. Grader A agrees on 60/82 (73%): 22 false accepts, 0 false rejects. A and B agree with each other on 63/82 (77%).
  - B was 78/82 at first. One fix followed: a bare "replaced" after a value was read as "this value was replaced", so "PostgreSQL (replaced SQLite ...)" was refused. That was the only change made after seeing the labelled results.
  - Every disagreement (label / A / B): `launch-5` "Thursday at 09:00", `retry-3` "3 retries, then a 5 minute cooldown" and `flag-3` "beta_checkout, on by default" are wrong / right / right: a false claim of another type, which B does not look for. A accepts and B refuses, correctly, these wrong answers: `port-4`, `db-4`, `rev-4` (hedged); `budget-6` (negated); and `port-5`, `port-7`, `launch-6`, `db-5`, `rev-5`, `budget-5`, `region-4`, `code-4`, `retry-5`, `backup-4`, `freeze-5`, `flag-5`, `timeout-4`, `oncall-4`, `question-3` (right plus a false detail). The other 60 items grade the same under the label, A and B.
- **Fairness rules:** `BENCHMARKS.md` fixes them. Both arms use the same agent, model and question text, the same two ledger tools (`session_read` and `context_for`) and no built-in tools. A call to the other arm's tool or to any tool outside the ledger makes a run invalid. Arm order alternates by run, every call has one timeout (default 300 seconds), and each invocation starts a fresh ledger. The file says how tokens, cost and time are counted, what passes per fact and per run, and that a mean needs at least 10 valid runs per arm.
- **Spend log:** each run appends one line to `.context-ledger/benchmarks/handoff-spend.jsonl`, which Git ignores (a test runs `git check-ignore`). The line holds the date, run, arm, order, agent, model, timeout, validity flags, tokens in, cached and out, cost, time, both scores and a pass flag per fact. `--summary` prints aggregates per agent, model and arm. Fake-CLI tests check the exact fields, the alternating order, and that neither the log nor the summary holds any answer value. Failed, timed-out and cross-arm runs are logged and score 0.
- **No paid runs here:** the runner has `--dry-run` and `--fake-cli evals/handoff/fake-cli.mjs`, and the tests use only those. `BENCHMARKS.md` says how to run it live: `node evals/handoff/run.mjs --agent claude|codex --model <model> --runs 10`, then `--summary`. Live results are not recorded yet.
- **Codex review** (`codex exec --sandbox read-only`, of 9cf3895): five findings. Four were fixed, each with a regression test:
  - (medium) Grader B passed names and intervals it did not know ("Priya and Alice", "every 6 hours and every 30 minutes"). It now reads any other capitalised word as a person and knows minutes, days and weeks.
  - (medium) The open question passed when it was answered or denied ("Alice signs the vendor contract", "No vendor contract signature question remains open"). It now needs who, which or whether, refuses "is answered" and a leading "no", and refuses any name but Mira's and Tomas's.
  - (medium) A CLI that could not start aborted the benchmark and logged nothing. It is now a failed run that is logged.
  - (medium) The total cost left out paid invalid runs. The total now counts every run that reported a cost, and the mean is per valid run.
  - The new cases are regression tests, not labelled items. The labelled set stays as it was written, and its numbers did not change.
  - (low) The Results line was still pending. Fixed here. The handoff note it also asked for is left out, because this card's brief does not allow editing `docs/handoff.md`.
- **Suites:** node 151/152 (one skipped) against a baseline of 139/140; the 12 new tests all pass. Python runtime 131 run, 24 skipped, OK. Playwright was not run, because the orchestrator runs it. No browser journey changed.
- **Orchestrator check (2026-11-16):** Playwright 13/13 on this branch. On a Windows checkout with `core.autocrlf` the files are CR LF, and the hidden-character check in `tests/handoff-bench.test.mjs` counted the carriage return as hostile, so the test failed there (it passed only where the files were written with LF). The check now allows tab, newline and carriage return, as AGENTS.md section 6 does. Checked both ways: it passes with CR LF files and still fails on a vertical tab.

### H7 — Windows deadline flake (`ruslan/windows-deadline-flake`, defined 2026-11-17, before the fix)

On the Windows CI runner (Python 3.13), `DeadlineBeforeNextCallTest.test_only_the_reader_runs_and_the_read_returns_504` (`runtime/tests/test_limits.py`), and `DeadlineTest.test_model_call_timeout_is_capped_by_the_deadline` and `DeadlineTest.test_late_read_is_504_and_stops_calling_the_model` (`runtime/tests/test_review_fixes.py`, the last seen in a rerun of PR #29, run 44237430567) fail at random with `502 {'error': 'Model server timed out.'}` instead of 504. They failed PRs #29–#32, none of which touch `runtime/`. Cause: `_Run.call` passes what is left of the read deadline as the model call's timeout, then turns the timeout's 502 into a 504 only if `remaining()` is at or below 0 after the call. The socket's wait is timed by the operating system, not by `time.monotonic()`, so on Windows the socket can time out while the pool's clock still shows a little time left. (The first draft of this entry blamed a shared 15.6 ms tick; Codex pointed out that Python 3.13 on Windows reads `time.monotonic()` from `QueryPerformanceCounter`, so only the socket side is coarse.)

| Eval | Expected |
| --- | --- |
| Timeout capped by the deadline is 504 | A model call whose timeout was set by the read deadline (what was left was at or below the client's own timeout) and that times out returns 504 "The latent read ran out of time.", even when `remaining()` is still above 0 after the call. A synthetic test makes the socket time out at once with a deadline still a few milliseconds away; it fails on `main` (502) and passes with the fix. |
| Client's own timeout stays 502 | When the client's own timeout is shorter than what is left of the deadline and the call times out, the read still returns 502 "Model server timed out." |
| Other 502s unchanged | A non-timeout 502 (for example HTTP 500 from the model server) stays 502 when the deadline capped the timeout and time is left, and still becomes 504 when the deadline has passed, as before. |
| Suites | `python -m unittest discover -s tests -t .` in `runtime/` passes on Windows and in WSL; the node suite and graph checks are unchanged. The PR's `runtime (windows-latest, Python 3.13)` job is green, and rerunning the failed job on PRs #29–#32 passes. |

**Results — H7 (2026-11-17):** the first three rows pass locally. The last row's CI part is in the PR.

- **Timeout capped by the deadline is 504:** pass. `runtime/tests/test_deadline_clock.py` makes the socket time out at once with the deadline still 5 s ahead, which is a stronger case than a few milliseconds. The client's own timeout is 30 s. It checks that the read returns 504 with time still showing. Three paths are covered: the first attempt, the folded retry after a chat template refuses the system message, and a refusal that uses up the call's budget before the retry. The test also checks that the socket gets what is left of the deadline, not the client's 30 s. Against `main`'s runtime code all three cases fail with 502.
- **Client's own timeout stays 502:** pass. With a 1 s client timeout and a deadline 5 s ahead, the read returns 502 "Model server timed out.". The test passes on `main` and with the fix.
- **Other 502s unchanged:** pass. HTTP 500 with time left stays 502 "Model server returned HTTP 500.". HTTP 500 that arrives after the deadline is still 504. Both tests pass on `main` and with the fix.
- **Suites:** Windows (Python 3.13) runtime 198 run, 50 skipped, OK. WSL (Python 3.12) runtime OK. Node 191/192 (1 skipped). Graph check 9/9. The three deadline tests ran 25 times in a row on Windows with no failure. They never failed locally before the fix either, so the loop shows no regression. It does not prove the fix. The CI part of this row is recorded in the PR.
- **Codex review** (`codex exec --sandbox read-only`, of c3b3b0f): no change from 502 to 504 or back beyond the intended one, and no other caller depends on the error's class or message. Four findings:
  - (low) The tests did not check that the timeout reaches the socket, or the folded-retry path. Fixed: the tests above now record the timeout `urlopen` gets and cover both retry paths.
  - (low) The 15.6 ms `time.monotonic()` diagnosis was wrong for Python 3.13. Fixed in the cause above and in the code comment.
  - (medium, existed before this card) The timeout applies to each socket operation, so a model server that trickles its reply can hold a read and its slot past the deadline, and a reply that arrives late is accepted. Not fixed here: card H8.
  - (low, existed before this card) A connect timeout capped by the deadline is wrapped in `URLError` and returns 503 "not ready". Not fixed here: card H8.

### H8 — Model calls keep to the read deadline (`ruslan/h8-model-call-deadline`, defined 2026-11-18, before the fix)

From the H7 Codex review. `VllmClient._chat` passes the call's budget (the client's own timeout, or what is left of the read deadline when that is shorter) to `urlopen` as a socket timeout. A socket timeout limits each connect, send and receive separately, not the call as a whole. So a model server that trickles its headers or body, a few bytes at a time, keeps the call (and its pool slot) running past the deadline, and a reply that finishes after the deadline is still used. Separately, a connect that times out is wrapped in `URLError`, so it returns 503 "Model server is not ready." even when the deadline set its timeout.

| Eval | Expected |
| --- | --- |
| Trickled body stops at the deadline | A synthetic model server sends its headers at once, then the body one byte every 50 ms. The client's own timeout is 30 s and the read deadline is 1 s. The read returns 504 "The latent read ran out of time." within 2 s of starting, not after the body ends. It fails on `main` (the call runs until the body ends). |
| Trickled headers stop at the deadline | The same, with the status line and headers trickled one byte every 50 ms. 504 within 2 s. |
| A late reply is not used | A reply whose last byte arrives after the call's budget is a timeout, never a result: a direct `chat` call with a 0.5 s budget against a body trickled over about 1 s raises `ModelTimeout`. |
| Client's own timeout stays 502 | With the client's timeout at 0.5 s and the deadline 5 s away, a trickled body returns 502 "Model server timed out.", as a plain timeout does today. |
| Deadline-capped connect timeout is 504 | A connect that times out (`URLError` wrapping a socket timeout) is a `ModelTimeout`, so a read whose deadline set the timeout returns 504, not 503. A refused connection still returns 503 "Model server is not ready.". |
| Nothing else changes | Normal replies, HTTP errors (400, 413 hints, 500, 503), the folded retry and its budget, and the H7 tests behave as before. The pool releases the slot when the call ends. |
| Suites | The four suites pass; the runtime suite passes on Windows and in WSL. |

**Results — H8 (2026-11-18):**

- **How it works:** each model call has one absolute deadline, set when `chat` starts and shared by the folded retry. A timer shuts the call's socket down at the deadline, which wakes a blocked connect, TLS handshake or receive. The socket is handed over before it connects, through a connection factory that also bounds the name lookup and gives each address only the time left. Every step also checks the clock itself, so a reply that completes late is never used, even if the timer has not run yet.
- **Rows 1–5:** pass. `runtime/tests/test_whole_call_deadline.py` uses a loopback server that trickles its reply a byte at a time. Against `main`'s client the four trickle tests and the three connect-mapping tests fail; only the prompt-reply test passes.
- **Nothing else changes:** the existing runtime tests pass. Three tests changed on purpose:
  - The H7 tests in `test_deadline_clock.py` patch the new `_open` seam instead of `urlopen`.
  - The H7 refusal test now moves its fake clock when the refusal arrives, not after a fixed number of clock reads.
  - The retry-budget test in `test_server.py` is re-timed: a 0.1 s refusal, then a 0.4 s reply, in a 0.45 s budget. Its old 0.3 s refusal left only 0.15 s of margin once the budget covered the whole call, and it failed once under full-suite load. It now also checks that the retry ran, folded, with less time than the first attempt, and that it ended in `ModelTimeout`.
- **Not covered:** an opener installed with `install_opener()` is not used; the runtime installs none. A name lookup still running at the deadline is abandoned on its helper thread, not cancelled; at most four run at once. Addresses are tried one after another, as `socket.create_connection` does, so a stalled first address can use the whole budget. The re-timed retry test still runs on a real clock, with 0.35 s of margin.
- **Behaviour changes on purpose:** redirects from the model server are no longer followed; a 3xx is reported as 502 "Model server returned HTTP 3xx.". A 503 that arrives after the read deadline is now 504, like a 502. A reply that lands after the read deadline is not used.
- **Codex, round 1** (of 5686880): one high, two medium and two low findings, fixed with tests. Three of the five new tests fail against 5686880; the truncated-body and TLS tests are added coverage.
  - (high) DNS, each TCP address, a proxy's CONNECT reply and the TLS handshake ran before the socket reached the timer. The socket is now created by a factory that bounds the lookup on a helper thread, gives each address only what is left, and hands the socket over before it connects. Tests: a lookup that stalls for 3 s ends at a 0.5 s budget, and so does a TLS handshake against a server that never answers.
  - (medium) Expiry during an HTTP error body was not checked, so a deadline-capped 503 stayed 503, and a truncated error body could raise from inside the handler. The error is now closed, body-read failures are caught, and the deadline is checked after the body. Tests: a slow 503 body returns 504; a truncated 400 body returns 502 "Model server returned HTTP 400.".
  - (medium) A late reply could be used when the timer thread had not run yet. The deadline is now checked before opening, after the body and after parsing. Test: with the timer disabled, a reply that finishes after the budget raises `ModelTimeout`.
  - (low) A TLS context was built even for plain http. It is now built only for https, once, and reused. Proxies still come from the environment, as with `urlopen`.
  - (low) The re-timed retry test could pass without a retry. It now checks the second attempt directly (see above).
- **Codex, round 2** (of 1ecfb27): one high, three medium and three low findings, fixed with tests. Against 1ecfb27, seven of the new tests fail or error, including the TLS one (8.0 s instead of under 2 s).
  - (high) `wrap_socket` moves the descriptor into a new TLS socket and leaves the plain one detached, so the timer shut down a dead socket and a reply trickled over TLS ran on. The connection now wraps without the automatic handshake, hands the TLS socket to the watch, and only then handshakes with what is left. Test: a loopback TLS server (with a certificate made at test time and never committed) trickles its reply after a normal handshake; the call ends under 2 s at a 1 s budget. CPython already applies the socket timeout to the whole handshake, so a stalled handshake was bounded before; that test stays as coverage.
  - (medium) An http-to-https redirect, or an https proxy hop, could use urllib's own HTTPS handler. The watched HTTPS handler is now always installed, with the TLS context made only on first https use, and redirects are not followed. Test: a 302 returns 502 "Model server returned HTTP 302.".
  - (medium) Timed-out lookups could pile up threads, and a non-`OSError` from the resolver became an apparent timeout. A numeric host (the usual 127.0.0.1) now skips the lookup thread, at most four lookups run at once, and the outcome is handed back in a `finally`. Tests: a stalled lookup ends at the budget and its thread finishes when released; a resolver that raises `RuntimeError` returns 503.
  - (medium) The pool did not recheck its own deadline after a call, so a late success was used and a late 503 stayed 503. `_Run.call` now returns 504 for both. Tests: a reply and a 503 that land after the read deadline are both 504, and a prompt 503 stays 503.
  - (low) A failure making the socket skipped the remaining addresses. Socket creation is now inside the per-address guard. Test: an IPv6 address whose socket cannot be made is skipped and the IPv4 one is used.
  - (low) The truncated-body test did not raise `IncompleteRead`. It now uses a truncated chunked body.
  - (low) The late-reply test could pass through a socket timeout, and the DNS test slept 3 s with ambient proxies. The late-reply test now checks that the whole reply was read first; the DNS test isolates proxies and releases its lookup with an event.
  - Found while running in WSL: the late-reply test checked the server's "finished" flag before the server set it. The flag is now an event set right after the last byte, and the test waits for it.
- **Codex, round 3** (of 027fe2b): two medium findings, fixed with tests that fail against 027fe2b.
  - (medium) `SSLSocket.shutdown` drops the TLS state, so a timer firing during a TLS read or handshake could raise outside the timeout handlers. The watch now calls the plain socket's shutdown on any socket. Test: after the watch fires on a TLS socket, its TLS state is still there and the peer sees the transport close.
  - (medium) If the timer fired while a socket was still connecting, the shutdown had nothing to act on, and the socket could be handed over after the deadline. The connector now checks the deadline again after `connect()` and closes the socket. Test: a socket that connects only after the deadline raises a timeout and is closed.

## Housekeeping H1–H5 and G10 (defined 2026-11-16, before implementation) — second copy from an old merge (H17 kept both)

Source: a review of the project map (floorplan) against CI, the handoff notes and the board. One card per branch, all branched from one claim commit so their pull requests merge without touching the same lines. Each card writes its results only under its own **Results** heading below. Synthetic data only. Baseline on `main` 17ecef0 (Windows): node 139/140 (one skipped), Python runtime 131 run (24 skipped without torch). Each card closes with its evals passing, the node suite passing, a Codex read-only review, and fixes with regression tests. Playwright is run once per branch after the agents finish, because its server port is fixed.

### H1 — Runtime checks in CI (`claude/h1-runtime-ci`)

| Eval | Expected |
| --- | --- |
| Runs on every push and pull request | A CI job runs `python -m unittest discover -s tests -t .` in `runtime/` on Python 3.12 (Ubuntu, the WSL version) and 3.13 (Windows, the documented test version). No third-party Python package is installed; torch-only checks skip with a reason. |
| Same result as locally | The job's run and skipped counts match a local run of the same command on the branch. |
| A failing check fails the job | With one runtime assertion deliberately broken, the same command exits non-zero (checked locally, not committed). |
| Nothing else changes | The node and Playwright steps are unchanged. Actions are pinned to the same major versions the workflow already uses. No secrets, no network beyond checkout and setup. |

**Results — H1:** passed locally; the first hosted run is still to be read.

- **Runs on every push and pull request — passed.** The new `.github/workflows/runtime.yml` runs `python -m unittest discover -s tests -t . -v` in `runtime/` on `push` and `pull_request`, as a matrix of `ubuntu-latest` with Python 3.12 and `windows-latest` with Python 3.13 (`fail-fast: false`). It has no `pip install`, `permissions: contents: read`, no secrets, and checkout does not keep credentials. Every skipped check prints a reason. The 21 torch checks say "torch and transformers are needed for M2b" or "... for M2c". `e2e.yml` is unchanged. The workflow parses with PyYAML 6.0.1 (WSL system Python).
- **Same result as locally — passed for Linux; Windows count to confirm on the hosted run.** Windows, Python 3.13.0: 131 run, 24 skipped, OK. That is 21 torch checks plus 3 symlink checks (`test_prefix` ×2, `test_review_fixes` ×1), which skip because this user does not have the symlink privilege. WSL Ubuntu-24.04, Python 3.12.3: 131 run, 21 skipped, OK, both on `/mnt/c` and in a clean `git archive` of the branch on ext4. GitHub's Windows runners run as administrator, so the symlink checks should run there too. Expected hosted counts: 131 run, 21 skipped on both jobs.
- **A failing check fails the job — passed.** I broke one assertion in `runtime/tests/test_limits.py` line 60 for the test only, then reverted it without committing. The command exited 1 on Windows (`FAILED (failures=1, skipped=24)`) and on WSL (`FAILED (failures=1, skipped=21)`). After the revert it exited 0.
- **Nothing else changes — passed.** The new workflow uses `actions/checkout@v4`, the same major version as `e2e.yml`, and `actions/setup-python@v5`. It needs no network beyond checkout and setup-python. AGENTS.md section 4 step 3 and the pull request template checklist now list the Python command.
- **Codex read-only review:** one low finding. The Windows skip count may differ on hosted runners because they run as administrator. Accepted: the expected hosted count is recorded above, and confirming it is left open until the first CI run. No code change was needed, because the symlink checks already run and pass on Linux. No other findings.
- **Suites (Windows):** node 139/140 (one skipped). Python runtime: 131 run, 24 skipped on Windows; 131 run, 21 skipped on WSL. Playwright was not run here because its port is fixed; the change touches no browser journey.

### H2 — Docs match what is merged (`claude/h2-stale-docs`)

| Eval | Expected |
| --- | --- |
| README | The M2c line states the recorded result from `docs/m2c-latent-team.md` instead of "not recorded yet". The test counts are the counts measured on this branch, with the date. |
| Handoff | The cycle 10 steps say PR #8 was merged on 2026-11-12 with no GitHub review recorded, and that the human review of the schema migration is still owed. No other history is rewritten. |
| Runtime docstrings | `runtime/latent_pool/mappers.py` and any other docstring found stale describe what the code does today. |
| Every change has a source | Each changed statement cites, in the results, the doc, commit or `gh` output it was checked against. No new claim without one. |

**Results — H2:** all four rows pass. Each changed statement and what it was checked against:

- **README, M2c line.** "Not recorded yet" is replaced by the seed-0 figures (0.835 against `text_mas` 0.780 and `single` 0.820, 72% fewer tokens, 1.85× faster, `latent_random` 0.505), the repeat passes on seed 1 and the disjoint block, and the caveats (not better than `single`, `text_mas` held back by truncated plans). Source: `docs/m2c-latent-team.md`, "Result: the full measurement", "Second seed" and "A disjoint second sample".
- **README, tests line.** Measured on this branch on 2026-11-16: node 139/140 (one skipped), Python runtime 131 run, 24 skipped (21 need torch and transformers, 3 need symlink rights; from `-v` skip reasons). Playwright was not run here: `npx playwright test --list` lists 13 tests, and the last recorded pass is 13/13 in cycle 10 (this file, "Results — Cycle 10 second review fixes").
- **README, duplicate paragraph removed.** The negotiation-room section repeated the v1 identity paragraph, saying node order matters, which is false for the v2 graphs rooms use. Source: README "Version 2: two parties" ("Order carries no meaning in v2"); the v1 paragraph stays under "Exchange a semantic graph".
- **Handoff, cycle 10.** The header now says the branch was merged as PR #8 on 2026-11-12 (17ecef0); "is pushed as draft PR #8 ... CI passes" is now past tense; step 4 says PR #8 was merged with no review or comment recorded on GitHub and that the human review of the migration to version 1 is still owed. Source: `gh pr view 8 --json state,mergedAt,reviews,comments` (MERGED, 2026-11-12T23:13:26Z, 0 reviews, 0 comments) and `git log` (17ecef0).
- **Handoff, cycles 4 and 6.** The "not pushed" lines are kept and get a "Later:" note: cycle 4 reached `main` through PR #1, cycle 6's two branches through PR #6, both merged 2026-11-08, and PR #4 (`leo/latent-read`) was closed unmerged. Source: `gh pr view 1/4/6` (state, mergedAt, closedAt, base) and PR #6's description. Cycle 9's "PR #7 records no review" is correct (`gh pr view 7`: 0 reviews) and is unchanged.
- **`runtime/latent_pool/mappers.py` docstring.** No longer says no mapper is trained and 501 always. It says the registry backs `/latent/mappers` and `/latent/transfer`, starts empty, gets one pair from `LATENT_MAPPER` via `transfer.register_from_env`, and answers 501 for a pair not loaded. Source: `transfer.py` `register_from_env`, `server.py` `main()` and routes, `docs/m2b-transfer.md` (the trained 0.5B to 360M pair).
- **`runtime/latent_pool/transfer.py`, `register_from_env` docstring.** "Needs torch and a GPU" becomes "needs torch" plus the device order the code uses (`LATENT_MAPPER_DEVICE`, else CUDA, else CPU). Source: the function body.
- **`runtime/latent_pool/server.py` and `__init__.py` docstrings.** They now name the M2b and M2c routes the server also serves, and the `LATENT_ALLOWED_HOSTS` opt-in to the Host check. Source: `LatentServer.routes`, `Handler._allowed`, `_allowed_hosts`.
- **`docs/latent-read.md`.** The 501 row said the ledger never calls `/latent/transfer`; the ledger's `latent_transfer` calls it and falls back to text on 501 (`src/latent.mjs`, transfer handler). The `GET /latent/mappers` section no longer says no pair exists; it describes the hashed pair list and `LATENT_MAPPER` (`mappers.py` `pairs()`, `transfer.py`).
- **`docs/m2b-transfer.md`, Serving.** The request body now lists exactly one of `text` or `paths` and `maxNewTokens` (1 to 64, default 32), and the `LATENT_MAPPER` startup load. Source: `transfer.py` `FIELDS`, `document()` and `__call__`.
- **Codex review** (read-only, of `claude/housekeeping-claim...ae7ee56`): it found the changed figures and runtime descriptions match their sources and no behaviour change, and raised two findings in `docs/latent-read.md`, both fixed:
  - **Status line still credited PR #4** (medium). It now says PR #4 was a draft closed without merging and that `leo/latent-read` reached `main` through PR #6 on 2026-11-08. Source: `gh pr view 4` (CLOSED, not merged) and `gh pr view 6` (MERGED 2026-11-08, body lists `leo/latent-read`).
  - **The gate section said `latent_read` matches the closed model** (low). It now states the gate as a target and the recorded result: 14/16 to Claude Sonnet's 16/16, slice 5–9% of the prefix tokens. Source: this file, cycle 6, "Gate verdict" and "Cost".
  - These are documentation and docstring changes only, so there is no code to regression-test; the Python suite was re-run after the docstring edits.
- **Suites (Windows, this branch):** node 139/140 (one skipped), Python runtime 131 run, OK (24 skipped). Playwright not run (fixed port); 13 tests listed. No raw control or format characters in the changed files.

### H3 — Split the MCP adapter (`claude/h3-split-mcp`)

| Eval | Expected |
| --- | --- |
| Same protocol, same tools | `tools/list` output and the `initialize` result are byte-identical before and after, checked by a script or test against the output captured on `main`. |
| Same answers | Every existing node test passes unchanged, including `tests/mcp.test.mjs`, `tests/mcp-live.test.mjs`, `tests/paging.test.mjs` and `tests/list-api.test.mjs`. |
| Same entry point | `node src/mcp.mjs` still starts the adapter, so the demo rehearsal, the tests and the Claude Code and Codex settings that start it need no change. |
| Smaller files | No file of the adapter is over 400 lines. No new dependency and no build step. |
| Merge cost measured | A trial merge of this branch with `vuek0/subagent-graphs` (not committed) records the conflicting files and hunks, and the results say where each of that branch's `src/mcp.mjs` changes now belongs. |

**Results — H3:** all five rows pass, 2026-11-16 (Windows).

- **Layout.** The code moved verbatim, by line range, from the 1,086-line `src/mcp.mjs`. The only edits are `export`, a two-space dedent of each tool entry and `serve()` wrapping the stdin and stdout listeners. `src/mcp.mjs` (38 lines) is still the entry point and holds the instructions, `initialize` and the method table. `src/mcp/protocol.mjs` (111) is the stdio JSON-RPC loop. `ledger.mjs` (74) is the HTTP client, the PORT check and the cursor error. `common.mjs` (72) has the error types, argument checks and result text. `pages.mjs` (86) has partial notes, list trimming and JSON item paging, and `file-pages.mjs` (169) has file-text paging. Each tool group has one file of exported `[name, definition]` entries: `sessions.mjs` (153), `graphs.mjs` (161, which holds the context_for briefing cache), `rooms.mjs` (87) and `latent.mjs` (173). `tools.mjs` (52) builds the Map in the old order and runs tools/call with the result-size backstop. No dependency was added and there is no build step.
- **Same protocol, same tools: pass.** `tests/mcp-snapshot.mjs` prints `initialize` (2025-06-18, 2024-11-05 and an unsupported version), `tools/list`, `ping` and six fixed error replies. Its output on the claim commit 8a41b0e, captured before any change, and on this branch are both 17,365 bytes and byte-identical (`cmp`; sha256 `67799e8e…a6e14cbfa33502f`).
- **Same answers: pass.** No test file changed. `tests/mcp.test.mjs`, `mcp-live`, `paging`, `list-api` and `latent-ledger` all pass. One weak spot: the existing check in `paging.test.mjs` that the adapter never names the decisions route reads only `src/mcp.mjs`. The new `tests/mcp-layout.test.mjs` applies it to every adapter file.
- **Same entry point: pass.** `tests/mcp-client.mjs`, `demo/rehearse.mjs` and the README settings still start `node src/mcp.mjs` and needed no change. New tests check that it answers on stdout only, writes nothing to stderr and exits 0 when stdin ends. They also check that an invalid PORT still exits 1 with "Invalid PORT." before any message is answered.
- **Smaller files: pass.** The largest adapter file has 173 lines. `tests/mcp-layout.test.mjs` fails if any adapter file has more than 400 lines, imports anything but a relative module or `node:` built-in, or contains a raw control or format character. It also fails if any file other than `ledger.mjs` calls `fetch`.
- **Merge cost measured: pass.** `git merge-tree --write-tree --name-only` with `vuek0/subagent-graphs` reports the same eight conflicting files before (8a41b0e) and after (this branch): README.md, docs/delivery-board.md, docs/evals.md, docs/handoff.md, src/mcp.mjs, src/server.mjs, src/store.mjs and tests/mcp.test.mjs. Only `src/mcp.mjs` changes. Before the split it had 2 hunks (instructions: 4 against 7 lines; context_for: 21 against 4) and git merged the rest. After the split it has 2 hunks (imports: 2 against 7; body: 4 against 568). Git does not follow code into new files, so whoever merges should take this branch's `src/mcp.mjs` and re-apply that branch's changes:
  - The `instructions` text (the subagent default) goes in `src/mcp.mjs`.
  - The `launcher.mjs` import, `resetDate`, `choiceText`, `quotaStopMessage`, `startLedger`, the ECONNREFUSED retry, the `instanceof ToolError` rethrow and the 402/503 quota branch of `ledger()` go in `src/mcp/ledger.mjs`, which also needs `isObject` from `common.mjs`.
  - `quotaNote` and the quota note of `context_for` go in `src/mcp/graphs.mjs`. Since cycle 10, the note should be added to the `after` list next to `meter`, so it counts against the bound. On a later page served from the briefing cache there is no `data`, so the note applies only to pages that fetched.
  - The `node:fs`, `node:path` and `importer.mjs` imports, `currentTranscript` and the `handoff_publish` entry should go in a new `src/mcp/handoff.mjs`, which avoids conflicts (or `graphs.mjs`, which would then have about 250 lines). It needs `ToolError`, `checkArguments`, `hexId`, `maxPacketBytes` and `text` from `common.mjs`, plus `ledger`. Add `handoffPublish` to the Map in `src/mcp/tools.mjs` after `graphPublish`.
  - The `tests/mcp.test.mjs` conflict (the tool names) is the same as before the split.
- **Review.** Codex (`codex exec --sandbox read-only`) found no runtime or security regression. It checked that initialize, tools/list and ping were byte-identical against the original adapter, and that listener attachment, the invalid-PORT exit, the briefing cache, stdin buffering, escaping, closed schemas, fixed errors, the room restriction and the backstop are unchanged. It raised two findings, both fixed:
  - Medium: these results were still pending. Fixed by this entry.
  - Low: `tests/mcp-snapshot.mjs` printed on `exit`, before stdout might have drained. It now prints on `close`. That is a helper script, not a test, so there is no regression test; the comparison was rerun and is identical.
  - Codex's own node run failed 25 tests because its sandbox blocked temporary directories, so the counts below are the local run.
- **Suites (Windows):** node 143/144 (one skipped; the 4 new tests are in `tests/mcp-layout.test.mjs`). Python runtime 131 run, 24 skipped, OK. Playwright was not run here (fixed port). No `tests/e2e` spec starts the MCP adapter, so no browser journey should change.

### H4 — One source for cross-language rules (`claude/h4-shared-rules`)

| Eval | Expected |
| --- | --- |
| Secret-file rule | One data file holds the secret directories, names, prefixes and suffixes. `src/latent.mjs` and `runtime/latent_pool/prefix.py` both read it, and both give the same verdict on a shared table of at least 30 paths, run by a node test and a Python test. |
| Whitespace fold | The ledger and the runtime fold whitespace the same way on a shared table of cases (including non-ASCII spaces, tabs and line separators), run by both suites. |
| Latent grader | `evals/latent/grade.mjs` and the Python port in `runtime/tests/test_fixture_e2e.py` agree on a shared table of graded answers, run by both suites. |
| Drift fails a test | Changing any one of these rules in one language only makes a test fail (checked by hand, not committed). |
| Runtime stays stdlib | The runtime still uses only the Python standard library and still runs from `runtime/` with `LATENT_ROOT` elsewhere. Default results are unchanged. |

**Results — H4:** all five rows pass (2026-11-16, Windows, Node 22.14, Python 3.13).

- **Where the rules live.** `rules/latent-rules.json` holds the data: the secret directories, names, prefixes, suffixes and env templates, and the whitespace code points quotes fold. It is at the repository root because neither `src/` nor `runtime/` owns it, and `schemas/` holds graph JSON Schemas, a different kind of file. `src/latent.mjs` imports it with `{ type: 'json' }`; the new `runtime/latent_pool/rules.py` reads it with `json` from `Path(__file__).resolve().parents[2]`, so the working directory and `LATENT_ROOT` do not matter, and fails with "Shared rule file not found: …" when it is missing. `rules/latent-conformance.json` holds the shared cases, all non-ASCII characters as JSON escapes. `tests/latent-rules.test.mjs` (node) and `runtime/tests/test_rule_conformance.py` (Python) both run them. The node test replaces `tests/latent-space.test.mjs`, which parsed `pool.py`'s source.
- **Secret-file rule: pass.** 55 shared paths (35 secret, 20 not): case variants, nested secret directories, every name, prefix and suffix, the three templates, U+212A KELVIN SIGN in place of the k of `server.key`, and near misses (`env.txt`, `.gitignore`, `worktree/.git`, `id_ecdsa.pub`, `public.key.txt`). Current behaviour kept, including `.envrc` and `.environment` (prefix `.env`) and `keys/id_rsa.pub` refused. The node test also checks every list entry is exercised; the Python test also runs `check_path_syntax` (400, "secret files"). Both lists matched exactly before the change.
- **Whitespace fold: pass.** 20 shared strings (tab, CR LF, VT, FF, NBSP, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF, and U+001C, U+001F, U+0085, ZWSP, U+180E, ZWJ, which do not fold) through `normalizeSpace` and `fold_space`, plus `quotable_lines` in Python. The node test pins the shared list to `/\s/u` over every code point up to U+10FFFF. The two sides already agreed.
- **Latent grader: pass, after fixing a disagreement.** The Python port (moved from `runtime/tests/test_fixture_e2e.py` to `runtime/tests/grade.py`, which that test imports) matched numbers as substrings ("3" passed on "30 minutes") and ignored pattern and forbidden options. It disagreed with `grade.mjs` on 24 of the first 34 shared cases. It now follows `grade.mjs`, the shared grader in docs/latent-read.md's ownership table. 41 shared graded answers: right, wrong value, wrong citation (lines, file), boundary overlap, forbidden option, forbidden text only in a label, pattern options, and questions from `questions.json` and `fresh.json`. `fresh.json` renew-on-hold uses variable-width lookbehind, which Python's `re` cannot compile, so the port raises ValueError for it rather than grading it differently (a shared case checks that); only node grades that question.
- **Drift fails a test: pass** (each change made by hand, run, reverted, not committed): Python secret logic without the prefix rule, or with `.kube` dropped from its copy → `SecretRuleConformanceTest`; JavaScript secret name not lower-cased → node "secret-file rule decides every shared case"; JavaScript fold `/[ \t\n\r]+/gu` → node "ledger folds whitespace in every shared case"; Python fold without NBSP → `WhitespaceConformanceTest` (both tests); U+FEFF removed from the shared list → node "shared whitespace list is exactly what /\s/u matches" and the Python fold tests; Python grader with substring numbers → `GraderConformanceTest`; JavaScript grader ignoring forbidden options → node "grader decides every shared graded answer".
- **Runtime stays stdlib: pass.** New Python code imports only `json`, `pathlib`, `re`, `os`, `subprocess`, `sys`, `tempfile`, `unittest`. A Python test imports `latent_pool.prefix` in a subprocess whose working directory and `LATENT_ROOT` are a temporary directory. Default results are unchanged: no secret, whitespace or grading verdict on `main`'s existing tests changed.
- **Review.** Codex (`codex exec --sandbox read-only`) on e75a3c0: no high findings. Two medium, both fixed with shared cases that fail on e75a3c0's port: (1) `re.ASCII` differed from JavaScript's `iu` for U+017F (renewals "up to 2ſ, 14 days" graded right in Python, wrong in JavaScript); the port now drops `re.ASCII` and rewrites `\d`, `\w`, `\b`, `\B` to ASCII classes and lookarounds that Python's Unicode IGNORECASE folds as JavaScript does; (2) Python's `$` matched before a final newline; it is now `\Z`. One low (these results were still pending) is fixed by this entry. None rejected.
- **Suites:** node 143/144 (one skipped; was 139/140: −1 for `latent-space.test.mjs`, +5 new); Python runtime 140 run, 24 skipped, OK (was 131: +9 new). Playwright not run here (fixed port); no spec in `tests/e2e` mentions latent reading, and the ledger's refusal messages are unchanged.

### H5 — Server request table (`claude/h5-server-routes`)

| Eval | Expected |
| --- | --- |
| One default address | The local runtime's default address is defined once in `src/server.mjs`. `LATENT_URL` still overrides it. |
| Same responses | A probe set run before and after (every route with its right method, a wrong method, an unknown path, a foreign Host, a foreign Origin on a write, a bad ID) gives the same status and body. |
| Checks still come first | The Host and Origin checks run before any request handler, and the decisions route keeps its same-origin check. The existing node and Playwright checks pass unchanged. |
| Merge cost measured | A trial merge with `vuek0/subagent-graphs` (not committed) records the conflicting hunks in `src/server.mjs` and how to resolve them. |

**Results — H5:** all four rows pass (Windows, 2026-11-16). Playwright is not run here (fixed port); the orchestrator runs it.

- **One default address:** pass. `src/server.mjs` names `defaultLatentUrl = 'http://127.0.0.1:4320'` once, and `latentUrl()` returns `process.env.LATENT_URL ?? defaultLatentUrl`. It is still read on each request, as before (not at start). LATENT_ROOT is also still read per request. `tests/routes.test.mjs` checks both: a fake runtime on 4320 gets the team request when LATENT_URL is unset (the test skips if 4320 is taken), and a server whose LATENT_URL changes between two requests sends the second to the new address. Changing the default to 4321, or caching the URL at start, makes a test fail (checked by hand, not committed).
- **Same responses:** pass. `tests/routes.test.mjs` was committed first (2c4972b) and passed on the unchanged server. It sends 192 probes: the three static files (GET 200; POST and HEAD 404), unknown, encoded and trailing-slash paths, five foreign Hosts on a read and a write, `//x` and `*` URLs, and on each of the 7 writes a foreign Origin, the other local name's Origin, no Origin, text/plain, a declared 8 MiB + 1 body, bad JSON, bad UTF-8, and GET/PUT/DELETE/PATCH; a streamed 8 MiB + 1 body; every route with its right method; unknown, upper-case, short, long and trailing-slash IDs on the four ID routes, plus POST/PUT/DELETE on them; the decisions route's 12 cases; InputError, GraphInputError and LatentError (502 and 503) cases, and a 500. Wrong methods stay 404 (there is no 405). With `ROUTES_PROBE_OUT` set, the test writes every probe's status, headers and body (dates and port masked): the dump from the old server and the dump from the table are identical, byte for byte. The test passes unchanged on both servers.
- **Checks still come first:** pass. Host and URL checks run before the table; each write's Origin, type and size checks stay in `readJson`; the decisions entry checks `Sec-Fetch-Site: same-origin` before `readJson`. Probes pin the order (a foreign Host beats a bad URL; the decisions rule beats a foreign Origin and an unknown room). Node suite 142/143 (one skipped), was 139/140; the 3 new tests are in `tests/routes.test.mjs`. Python runtime 131 run, 24 skipped, OK. Every Playwright spec exercises this server (`npm start`): `tests/e2e/demo.spec.mjs`, `graph.spec.mjs`, `graph-v2.spec.mjs`, `handoff.spec.mjs`, `library.spec.mjs`, `room.spec.mjs`.
- **Merge cost measured:** `git merge-tree --write-tree --name-only` with `vuek0/subagent-graphs` (merge base 19f6522) conflicts in the same 8 files from this branch and from the claim commit 8a41b0e (README, board, evals, handoff, `src/mcp.mjs`, `src/server.mjs`, `src/store.mjs`, `tests/mcp.test.mjs`). In `src/server.mjs` the claim commit already has 1 hunk (the latent import line, because main added `latentFiles`); this branch has 3: the import line, the quota client next to the new table, and the dispatch chain against the table. To resolve: keep both import sets; keep `quota` after `store` and keep the table (handlers read `quota` at request time); replace that branch's chain with entries: `{ GET, path: '/api/health' }` returning `{ name, version }`, first in the table; `{ POST, path: '/api/import-file' }` after `/api/import`, with its `readJson`, provider check and `readTranscriptFile`; and in the context entry, return `{ context }` when there is no quota, else call `quota.consume()` and return `{ context, quota }` on success, or write the 402 or 503 with `json()` and return `sent`. The PID file and signal handlers outside the dispatch merge without conflict.
- **Codex review** (`codex exec --sandbox read-only`): no server behaviour change found. Findings: (medium) Results still pending — fixed by this entry. (low) the full before/after comparison is optional and not asserted — the comparison was run and is recorded above; rejected as a committed golden file, because it holds the full page, script and store output and would fail on unrelated changes by other cards. (low) no test that LATENT_URL is read per request — fixed in fe33d83 with the child-process test above. (low) the generic 500 was not probed — fixed in the same test: a forced static read failure gives 500 `Local request failed.` with the security headers.

### G10 — Published handoff benchmark, offline parts (`claude/g10-handoff-benchmark`)

| Eval | Expected |
| --- | --- |
| Stage demo untouched | `demo/` stage transcripts, prompts and reference graphs are byte-identical, so the recorded demo still matches. The benchmark uses its own synthetic fixtures. |
| More facts, some late | At least 12 graded facts, at least 4 of which appear only after the first page `session_read` returns for the long transcript, and at least 3 of which were changed or superseded during the conversation. |
| Two independent graders | A second grader built a different way from the first agrees with it on a labelled set of at least 60 synthetic answers (right, superseded, negated, missing, and right with an added false detail). Agreement and every disagreement are recorded. |
| Fairness rules | `BENCHMARKS.md` fixes the rules: same model and question for both arms, same tools, alternating arm order, one timeout, how tokens, cost and time are counted, and what counts as a pass. |
| Spend log | Each benchmark run appends one line (date, arm, model, tokens in, cached and out, cost, time, score) to a file Git ignores, and a summary command prints only aggregates. No transcript text is logged. |
| No paid runs here | Live runs with Claude Code and Codex are not part of this card; the results say how to run them. |

**Results — G10 (2026-11-16, Windows):** all six rows met offline. No live run was made. The code is in `evals/handoff/`, the rules in `BENCHMARKS.md`, the tests in `tests/handoff-bench.test.mjs`.

- **Stage demo untouched:** `git diff claude/housekeeping-claim -- demo/` is empty. Nothing in `evals/handoff/` imports `demo/`, and a test checks that.
- **More facts, some late:** a synthetic Claude Code session of 408 lines (Mira hands her context to Tomas) and 14 graded facts. 6 change during the conversation (port, launch day, database, reviewer, budget, backup interval). Through the real `session_read` tool against a test ledger, the session takes 2 pages and page 1 ends at line 278. 7 facts get their current value only after page 1, and 4 of them (feature flag, timeout, on-call person, open question) are not mentioned on page 1 at all. The test fails if the paging bound moves a late fact onto page 1. The graph arm's fixed reference graph states every current value in its `context_for` briefing.
- **Two independent graders:** grader A checks keywords like `gradeHandoff`. Grader B extracts typed values and checks them against explicit current, superseded and mentioned values. `evals/handoff/labelled.json` holds 82 single-field answers (32 right, 50 wrong), labelled by hand by the implementing agent before either grader was written. A human check of the labels is still owed. `node evals/handoff/agreement.mjs` prints the numbers, and the test pins them.
  - Grader B agrees with the labels on 79/82 (96%): 3 false accepts, 0 false rejects. Grader A agrees on 60/82 (73%): 22 false accepts, 0 false rejects. A and B agree with each other on 63/82 (77%).
  - B was 78/82 at first. One fix followed: a bare "replaced" after a value was read as "this value was replaced", so "PostgreSQL (replaced SQLite ...)" was refused. That was the only change made after seeing the labelled results.
  - Every disagreement (label / A / B): `launch-5` "Thursday at 09:00", `retry-3` "3 retries, then a 5 minute cooldown" and `flag-3` "beta_checkout, on by default" are wrong / right / right: a false claim of another type, which B does not look for. A accepts and B refuses, correctly, these wrong answers: `port-4`, `db-4`, `rev-4` (hedged); `budget-6` (negated); and `port-5`, `port-7`, `launch-6`, `db-5`, `rev-5`, `budget-5`, `region-4`, `code-4`, `retry-5`, `backup-4`, `freeze-5`, `flag-5`, `timeout-4`, `oncall-4`, `question-3` (right plus a false detail). The other 60 items grade the same under the label, A and B.
- **Fairness rules:** `BENCHMARKS.md` fixes them. Both arms use the same agent, model and question text, the same two ledger tools (`session_read` and `context_for`) and no built-in tools. A call to the other arm's tool or to any tool outside the ledger makes a run invalid. Arm order alternates by run, every call has one timeout (default 300 seconds), and each invocation starts a fresh ledger. The file says how tokens, cost and time are counted, what passes per fact and per run, and that a mean needs at least 10 valid runs per arm.
- **Spend log:** each run appends one line to `.context-ledger/benchmarks/handoff-spend.jsonl`, which Git ignores (a test runs `git check-ignore`). The line holds the date, run, arm, order, agent, model, timeout, validity flags, tokens in, cached and out, cost, time, both scores and a pass flag per fact. `--summary` prints aggregates per agent, model and arm. Fake-CLI tests check the exact fields, the alternating order, and that neither the log nor the summary holds any answer value. Failed, timed-out and cross-arm runs are logged and score 0.
- **No paid runs here:** the runner has `--dry-run` and `--fake-cli evals/handoff/fake-cli.mjs`, and the tests use only those. `BENCHMARKS.md` says how to run it live: `node evals/handoff/run.mjs --agent claude|codex --model <model> --runs 10`, then `--summary`. Live results are not recorded yet.
- **Codex review** (`codex exec --sandbox read-only`, of 9cf3895): five findings. Four were fixed, each with a regression test:
  - (medium) Grader B passed names and intervals it did not know ("Priya and Alice", "every 6 hours and every 30 minutes"). It now reads any other capitalised word as a person and knows minutes, days and weeks.
  - (medium) The open question passed when it was answered or denied ("Alice signs the vendor contract", "No vendor contract signature question remains open"). It now needs who, which or whether, refuses "is answered" and a leading "no", and refuses any name but Mira's and Tomas's.
  - (medium) A CLI that could not start aborted the benchmark and logged nothing. It is now a failed run that is logged.
  - (medium) The total cost left out paid invalid runs. The total now counts every run that reported a cost, and the mean is per valid run.
  - The new cases are regression tests, not labelled items. The labelled set stays as it was written, and its numbers did not change.
  - (low) The Results line was still pending. Fixed here. The handoff note it also asked for is left out, because this card's brief does not allow editing `docs/handoff.md`.
- **Suites:** node 151/152 (one skipped) against a baseline of 139/140; the 12 new tests all pass. Python runtime 131 run, 24 skipped, OK. Playwright was not run, because the orchestrator runs it. No browser journey changed.
- **Orchestrator check (2026-11-16):** Playwright 13/13 on this branch. On a Windows checkout with `core.autocrlf` the files are CR LF, and the hidden-character check in `tests/handoff-bench.test.mjs` counted the carriage return as hostile, so the test failed there (it passed only where the files were written with LF). The check now allows tab, newline and carriage return, as AGENTS.md section 6 does. Checked both ways: it passes with CR LF files and still fails on a vertical tab.
