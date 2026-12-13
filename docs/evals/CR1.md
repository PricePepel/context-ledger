## CR1 — Review memory between Claude and Codex

**Question.** Today a Codex review round knows about earlier rounds only through what Claude retypes into its prompt. Of 107 Codex review runs in this repository since 2026-11-10, none called a ledger tool, although the ledger is installed in Codex (card G8). Can the ledger hold a card's review rounds so that both sides read and write them directly, without losing anything the prompt carried today?

**Design choices** (recorded, not asked, per the project's defaults):

- A review thread is keyed by project slug and card ID. A round holds its reviewer, the commits it reviewed and its findings. A finding is named by round and number, for example `r2.3`.
- A finding's status is a fold of append-only events: `open` (implicit), `fixed`, `disputed`, `wontfix` or `duplicate`, each with an optional commit and note. Nothing is edited in place.
- A reviewer may mark a finding as repeating an earlier one (`repeats: "r1.2"`), which is how re-raised findings are counted.
- `code_review_brief` returns the whole thread, open findings first. It is read whole, not queried: card X1 measured that a structured memory read whole kept 1.00 and 0.97 of facts, and that querying it lost facts. Similar findings on other cards of the project are attached to each open finding by word overlap, as a hint for AGENTS.md step 5 ("was this found before?").
- The brief holds findings and fixes, never the author's chat or reasoning, so the reviewer still starts cold (AGENTS.md section 7). The eval's path comes in the review prompt (`scripts/review-round.mjs --eval`, by default `docs/evals/<card>.md`), not the brief: the ledger does not know a repository's layout (Codex round 15, r15.3).
- Agents may write rounds and resolutions. Nothing here settles a room proposal or a graph node review, which stay with people in the browser.
- Text from models is data: every field is length-limited and checked for one-line or well-formed text, secrets are replaced by markers before storing, and everything printed goes through `terminalJson`.

Clarifications: none. The choices above were taken as the project's recommended defaults and recorded rather than asked.

### Acceptance evals

1. **Store and API (synthetic, `node:test`).** Rounds number from 1 per card and project; a second project's card of the same name is separate. Bad input is refused with fixed sentences that echo no value: unknown fields, a bad card ID or commit, a title with a line break or bidi control, oversized text (by characters, and by weight on a review page, where an emoji counts double), more than 50 findings, a `repeats` that names no earlier finding, a resolution of an unknown finding. Status is the latest event. The stop rule in the brief says whether the last round had a high or medium finding and how many high or medium findings are still open. A secret in a finding is stored as a marker. Upgrading a version 9 ledger adds the tables and keeps its data.
2. **HTTP and MCP (synthetic).** The routes need the token (or, like every route of the server, the person's signed-in browser session) and check Origin on writes. The three tools work through the stand-in MCP client, refuse unknown arguments, and return text that escapes control and bidi characters. A brief larger than the result bound comes in pages that put back the whole thread, history included; a later page of a thread that changed is refused.
3. **Synthetic review loop with the real Codex CLI.** A small synthetic repository with planted defects (synthetic code only) is reviewed for up to three rounds in two arms: *prompt*, where each round's prompt carries the earlier findings and their status as Claude writes them today, and *ledger*, where the prompt names the card and Codex reads and writes the thread through the tools. Fixes are applied by a script from a fixed answer key, one of them deliberately incomplete, and one finding is disputed. Measured per round: prompt size, Codex's reported input tokens, planted defects found, findings that re-raise a fixed or disputed one, and whether Codex called `code_review_brief` and `code_review_record`.
   - **Pass:** in the ledger arm Codex calls both tools in every round; from round 2 the ledger arm's prompt is at least 50% smaller; it re-raises no more fixed or disputed findings than the prompt arm; and it finds no fewer planted defects than the prompt arm, minus one.
4. **Real data.** (a) The review rounds already written in `docs/evals/` are loaded into a scratch ledger by a parser. Recorded: how many cards and rounds it reads, the share it could not parse, and how many findings have a similar finding on an earlier card, with a hand-checked sample for precision. Only these counts are committed. (b) This card's own independent Codex review rounds run through the review memory on the real diff, and the eval records whether Codex used the tools and what each round found.

### Results (2026-12-05)

**Evals 1 and 2 (synthetic): pass.** `tests/store/code-reviews.test.mjs`, `tests/server/code-reviews.test.mjs`, and the harness tests in `tests/evals/review-memory.test.mjs` and `tests/evals/review-memory-adjudication.test.mjs`. After round 14 the full Node suite ran 1,203 tests with no failures (14 skipped), and `scripts/check.mjs` reported nothing.

**Eval 3 (synthetic loop, real Codex CLI): does not pass as written.** Three seeds per arm, plus one ledger run offered only the three review tools ("lean"). Codex ran read-only, at most three rounds each.

| Arm | Seed | Prompt characters, rounds 1/2/3 | Input tokens | Uncached input | Output | Findings per round | Planted found | Closed findings raised again | Seconds |
|---|---|---|---|---|---|---|---|---|---|
| ledger | a | 1,111 / 1,111 / 1,111 | 683,147 | 86,411 | 2,489 | 5 / 4 / 2 | 5 of 6 | 1 | 166 |
| ledger | b | 1,111 / 1,111 / 1,111 | 703,542 | 95,798 | 2,913 | 6 / 4 / 3 | 5 of 6 | 6 | 129 |
| ledger | c | 1,111 / 1,111 / 1,111 | 779,445 | 64,053 | 2,547 | 6 / 5 / 3 | 5 of 6 | 3 | 259 |
| ledger, lean | b | 1,119 / 1,119 / 1,119 | 719,617 | 88,705 | 2,735 | 6 / 5 / 2 | 5 of 6 | 3 | 132 |
| prompt | a | 827 / 1,539 / 2,345 | 478,782 | 76,734 | 2,981 | 6 / 6 / 3 | 5 of 6 | 4 | 183 |
| prompt | b | 827 / 1,602 / 2,459 | 437,318 | 82,118 | 3,042 | 6 / 6 / 3 | 5 of 6 | 4 | 132 |
| prompt | c | 827 / 1,548 / 2,466 | 484,676 | 103,620 | 3,050 | 6 / 7 / 6 | 5 of 6 | 8 | 270 |

"Closed findings raised again" counts findings that name or match an earlier fixed or disputed finding, as the gate is written. It includes one per run that raises the deliberately incomplete expiry fix again in round 2, as intended. Planted defects were scored by `defectOf` from each run's ledger, then checked by hand against every finding title. After Codex round 3 (r3.2) the matcher excludes neighbouring defects, and after round 4 (r4.3) a title that names the failure itself ("skips the next item", "expired sessions remain valid") wins over those exclusions; neither rescoring changed any finding's defect in the saved runs. Rounds 5 to 13 tightened the traversal rule. A finding that mentions links, or whose title describes refusing good names, is never credited to the sibling-prefix defect. When it also gives sibling, prefix or escape evidence, it is held for a person: the runner stops before the author's turn, and `run.mjs --resume --decide rN.M=<defect|none>` records the decision, which the author's turn and the report then use (r12.1, r13.1, r13.2). One saved finding is held: prompt seed a's r1.1 describes the sibling folder and mentions symlinks only in passing. By hand it is the planted defect; that decision is recorded in the run's saved report in the same form, and the report then scores 5 of 6 for that run with no other correction. The runs were made before the pause existed; in them the older scorer had credited and fixed that finding, so the trajectory matches the decision. Prompt-arm seeds a and b ran with the ledger's MCP server loaded but unused (Codex round 1, r1.6). Seed c ran without it and cost about the same.

Against the pass rule:

- **Tools in every round: pass.** All 12 ledger-arm rounds called `code_review_brief` and `code_review_record`, with no failed call.
- **Prompt at least 50% smaller from round 2: fail.** It was 28 to 31% smaller in round 2 and 53 to 55% smaller in round 3. The prompt is also the wrong measure. Codex read 1.4 to 1.8 times more input tokens in the ledger arm, because each tool call is another model turn that reads the context again. Uncached input, the larger cost, was about the same: a mean of 82,000 tokens against 87,000. The lean run did not lower it (719,617 against 703,542), so the overhead comes from the extra turns, not from the tool definitions.
- **No more closed findings raised again than the prompt arm: pass in total** (10 against 16). Seed by seed it passed in 2 of 3; in seed b the ledger arm raised 6 and the prompt arm 4.
- **Planted defects: pass.** Every run found 5 of 6. None found the token comparison that is not constant-time.

Many of the findings raised again were justified. The author script disputes every finding outside its answer key, including real bugs its own fixes introduce: an unknown cursor restarts from the first page, and names starting with `..` are refused. Raising a wrongly disputed finding again is what the prompt asks for. So this count measures disagreement with a scripted author more than forgetting.

**Eval 4a (real data, `docs/evals/`).**

- The parser read 104 eval files: 78 cards with review rounds, 316 rounds, 264 of them by Codex. A round counts only when it is declared as a review round: by its own words ("H17 review, round 1", "Codex, round 2", "Round 3 (Sonnet, of ...)"), as a bare "Round N" under a parent review heading or after a prose line that names the review, or as a review heading with no number of its own ("Codex review of round 3") once a finding follows it. Inside such a review, "A second Codex round found ..." or an item marked "*(medium, round 7)*" starts that round of the series (r6.2). Experiment sections called "Round N" and references such as "after round 1" are left out, and a reviewed experiment's round number is never taken as the review's (Codex rounds 3, 4 and 5: r3.1, r4.2, r5.2). Review tables are read row by row, and numbered findings ("1. *(medium)* ...") are read like bullets.
- 188 rounds list their findings one per line (1,010 findings), 85 give only counts (342 findings), and 43 (14%) could not be read. In 19 cases a round number repeats within a card, because one card had several review series.
- Cards were ordered by the earliest commit their rounds name. Each card's brief was read before any later card was loaded. 55 cards could be dated; the 23 with no resolvable commit were loaded last and not counted.
- 5 of the 844 findings on dated cards have a similar finding on an earlier card. By hand, 4 are the same defect (precision 4 of 5):
  - a server reply printed to stderr (P4b and D3);
  - tests that pass with the feature broken (P1e and U1);
  - Sec-Fetch-Site trusted from a process holding the token (R3 and P2c);
  - a code fence opened on a list item's line read wrongly, hiding a repeat (H17 and H16).
  - The fifth (T1d and P4b) pairs two different tests that each checked too little: a shared pattern, not the same defect.
- Before titles dropped redaction markers, 2 more findings matched only through the words of `[REDACTED assigned-secret]`.
- Recall was not measured and is probably low, because word overlap needs shared wording. Embedding hints are the follow-up.

**Eval 4b (this card's own Codex review rounds through the review memory).** Codex called `code_review_brief` and then `code_review_record` in every round, with no approval prompt, through `scripts/review-round.mjs`.

"In shipped code" counts findings in `src/`, the MCP adapter and `scripts/`. The rest were in the eval harness (`evals/review-memory/`) or this document. Every round's tool calls were `code_review_brief` and `code_review_record`. From round 7 on, Codex read the brief twice.

| Round | Medium | Low | In shipped code | Input tokens (cached) | Output | Minutes |
|---|---|---|---|---|---|---|
| 1 | 7 | 2 | 7 | 883,072 (802,048) | 3,414 | not recorded |
| 2 | 4 | 1 | 1 | 542,348 (484,736) | 1,755 | 1.9 |
| 3 | 4 | 1 | 1 | 750,599 (688,128) | 2,415 | 2.7 |
| 4 | 3 | 1 | 1 | 1,350,664 (1,278,080) | 2,580 | 2.9 |
| 5 | 3 | 1 | 2 | 1,003,316 (938,624) | 2,464 | 1.8 |
| 6 | 3 | 0 | 1 | 567,267 (507,776) | 1,569 | 1.3 |
| 7 | 3 | 0 | 2 | 773,226 (701,056) | 1,956 | 1.4 |
| 8 | 3 | 0 | 1 | 744,549 (691,840) | 1,684 | 1.4 |
| 9 | 2 | 0 | 1 | 1,042,916 (967,552) | 2,183 | 1.7 |
| 10 | 1 | 1 | 0 | 705,071 (632,576) | 1,882 | 1.4 |
| 11 | 1 | 1 | 0 | 835,698 (745,600) | 1,668 | 1.4 |
| 12 | 1 | 0 | 0 | 630,770 (581,760) | 1,545 | 1.3 |
| 13 | 2 | 0 | 0 | 601,195 (535,936) | 1,433 | 1.3 |
| 14 | 3 | 0 | 0 | 668,408 (595,072) | 2,065 | 1.6 |
| 15 | 2 | 1 | 1 (low) | 843,006 (753,920) | 1,787 | 2.6 |

No round found a high-severity defect.

Each finding was fixed with a regression test or disputed with a note, through `node scripts/review-round.mjs resolve`. The one dispute was r1.4: like every route of the server, the code-review routes take the person's signed-in browser session as well as the token. Eval 2 now says so.

One limit showed in round 1. Finding r1.5's detail lost its text after a `password:` lead, because the shared redactor removes the rest of the line after such a lead. Review text loses context there, never a secret.

Rounds 5 and 6 found that a short secret (under the shared redactor's six-character copy search) stayed in another field of the same write. A review write now also masks a recognised value of 2 to 5 characters, holding a letter or digit, wherever it stands alone in the write (round 7 added values with punctuation, such as `a!`). Because a marker is longer than the value it replaces, every field is checked against the page bound again after redaction, and a write that outgrows it is refused (r7.1). A one-character value is left as is. In the review text of `docs/evals`, every short value the detector found was prose read as a value: `**`, `…`, `<a`, and `a` in "password=a". A first version refused writes holding a one-character copy, and it refused a real review during the backfill.

Rounds 5 to 14 kept finding inputs for two heuristics. One was the masking of short secrets, closed in round 9 by masking any recognised short value standing alone. The other was the eval's keyword scorer for the sibling-folder defect, which accounted for 10 of the 25 findings in rounds 5 to 14. That scorer classifies model prose by keywords, so it can always be shown one more misread sentence. Rounds 12 to 14 therefore stopped adding wording rules. A finding the scorer cannot place is now held, and the trial pauses until a person records a decision (`run.mjs --resume --decide`). Both repeats ended in a change to how the code works, not a `scripts/check.mjs` rule. No source pattern can catch either one: one is about values in model-written text, the other about how prose is classified.

**Review outcome: stopped for convergence after round 15, with the stop rule not met.** All 51 findings are resolved: 50 fixed with a regression test, and 1 disputed (r1.4). The stop rule itself (a last round with no high or medium finding) was never met. It was stopped because:

- No medium finding has touched shipped code since round 9. Rounds 10 to 15 found problems in the synthetic eval's own scorer and runner, which affect how eval 3 is scored, not what the ledger stores or shows. The one shipped-code finding after round 9 was r15.3 (low): the design text said the brief carries the eval's path, but the review prompt carries it. The text was corrected.
- The eval 3 table above holds: re-scoring the saved runs with each round's scorer changed no finding's classification. The one finding the scorer cannot place is decided by a person and recorded in the run's report.
- Rounds 13 to 15 show the pattern: each round of the runner's pause and resume asked for the next layer of crash recovery. Round 15 asked for atomic report writes and no duplicate resolutions on a retried author turn. Both are now fixed with tests that interrupt a write and a resolution.

Round 15 first failed on the Codex usage limit on 2026-12-05 and ran on 2026-12-12. Its fixes are covered by their tests, and no independent round has read them.