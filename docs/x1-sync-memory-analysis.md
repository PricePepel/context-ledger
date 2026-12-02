# X1 bridge: why graph sync loses, and why "read the whole memory" scored 1.00

*Written 2026-11-30, with follow-up checks added 2026-12-01, by the "Deep analysis: graph sync and shared memory (X1)" session for Ruslan. The data is synthetic. Everything ran offline on CPU (Qwen2.5 models, no GPU), with one exception: a reader test of 22 Fable and Astra calls ($1.16 at list price), run on 2026-12-01 with Ruslan's yes (follow-up checks). Scripts are in [x1-sync-memory-analysis/](x1-sync-memory-analysis/) and listed at the end.*

**Terms.** X1 is the pilot that tests whether one agent can take over a project from another by reading a shared memory instead of the full work log. Fable and Astra are the two models used as writer and reader. "Memory-all" is the arm where the reader gets every memory record. τ is the similarity threshold above which two attribute names count as the same, and the "hybrid" matcher links things by exact name and attributes by τ. "The parent" is the session that ran X1 and asked for this analysis; "the brief" is its request.

## Short answers

1. **Graph sync errors have three causes, and two are cheap to fix.**
   - 92 of the 146 hybrid errors at τ=0.7 come from one name-normalisation bug: two of the 11 memories wrote roles as "the intake service", the receiver copy says "intake service", and the matcher compares names literally.
   - The other 54 errors come from false attribute matches, and 19 of the 27 are one pair: Qwen 1.5B rates "cache size" closer to "port number" (0.895) than "port" is to "port number" (0.87). Each wrong match causes one wrong overwrite plus one duplicate.
   - At τ=0.8 another 134 duplicates appear, all one pair: "ticket" ~ "issue id".
   - Stripping articles and a value-aware tie-break bring the parent's test to 0.999 right. The table is in 1c.
2. **On the parent's own test, sync beats append-all only on size, not on what a reader gets right.**
   - The parent's receiver is a strict subset of the sender, and the sender is always newer.
   - In that setting, "append everything" gives a reader who takes the newest record 1.00, and a naive reader 0.95. Hybrid τ=0.7 gives 0.99.
   - Sync's real gains are sending about 30% of the graph instead of 100%, and keeping one record per fact instead of 1.76. Those gains grow with every round, because append-all piles up copies.
3. **On a fairer two-way test, sync at τ=0.7 is worse than append-all for a reader; sync that matches less is about level with it.** Here the receiver also has its own facts and some newer values. At τ=0.7 plain hybrid scores 0.88, against append-all's 0.90 (naive reader) and 0.97 (a reader that uses `history`). Sync overwrites facts only the receiver had, and lets stale sender values replace newer ones. The best single fix in 1c lifts sync to 0.93. Two things close the gap on this synthetic test. Tuning τ for the reader (0.9–0.95) lifts plain hybrid to 0.94–0.95 for a naive reader, above append-all's 0.90–0.92, and to 0.967 with `history`, within 0.006 of append-all; the price is 5–11% duplicates and sending 38% of the graph. Every rule plus the value link reaches 0.97–0.98, but that rule blocks 16 of 22 real same-fact pairs (1d). So for a reader, append-all and sync that matches less are close, and compact low-τ sync is the one that loses.
4. **On the real two-writer pair, "differ" almost never meant "conflict".** Fable and Astra each wrote a memory of the same log. All 21 pairs whose values differ are the same fact in other words. One more pair disagrees on status: a fix is "claimed" in Fable's memory and "failed" in Astra's (the generator's own label is "claimed"). All 12 records only Fable has, and 17 of the 37 only Astra has, are facts the other side also holds, cut into a different number of records or named differently. The one real gap is 14 dry-run reminders Fable never wrote down. Two lessons follow:
   - τ=0.8 would turn 52 real "ticket"/"issue" records into duplicates, so for a compact graph do not raise τ to 0.8. τ=0.7 worked on the real pair; lower values were not tried on it. (Tuned for a reader's accuracy instead, τ comes out at 0.9–0.95, because a duplicate costs a reader less than an overwrite; see 1c.)
   - The value rules that won the synthetic test block up to 16 of 22 real same-fact pairs. What real sync needs is one record shape for both writers and a value-equivalence check, not sharper name matching.
5. **The memory-all 1.00 is inflated by a leak.**
   - `WRITER_SYSTEM` names all 13 of the 13 graded question kinds, in almost the generator's own words.
   - Scored against the generator's own fact list, the memories keep 99.5% of the facts the prompt names (the rest sits in a record's history) and one kind out of 16 that it doesn't name. Where one writer keeps an unnamed kind, the other doesn't (follow-up checks; the earlier pattern probe in 2b agrees).
   - Correction to the brief: the reverse-direction misses (0.93 on two contexts) are **not** items Fable's memory left out. The memory has every blocker with the right status. Astra, reading it, also listed pending shard migrations as "things to finish before ship". That is a reasonable reading of the question that exact grading marks wrong.
6. **Searching the memory is not worth it at this size.** The whole memory is about 3,800 tokens of records (estimated as characters ÷ 4; an open model's tokenizer counts about 4,900 for the same rows). Search reads about 1,000 of them and finds the evidence for only 68% of items. Entity blocks plus "fetch every record of this kind" raise that to 92% while reading 69% of the memory, so the saving is small.

---

## Part 1. Graph sync

### Setup (unchanged from the parent session)

- **Graphs:** 11 real X1 memories (6 by Astra, 5 by Fable), 161–194 records each.
- **Receiver copies:** each graph gets 3 seeded "older receiver" copies. 25% of facts are dropped, 20% of the rest are stale, attributes are renamed from a hand-made synonym table, and services are renamed to their role.
- **Scale:** 33 runs and 5,766 sender facts in all.
- **Hybrid matcher:** entities must match exactly or through the graphs' own alias facts. Embeddings (Qwen2.5-1.5B, PromptEOL, last token) judge only attribute names.
- **Reproduction:** I re-ran the hybrid arm from the same code and got the parent's numbers exactly (0 differences in all 33 runs, at both τ=0.7 and τ=0.8).

### 1a. Every remaining hybrid error, by cause

| Cause | Kind of error | τ=0.7 | τ=0.8 | Where |
| --- | --- | --- | --- | --- |
| **Entity link missing.** The memory wrote roles as "the intake service"; the receiver says "intake service"; `canon()` keeps "the", so the names never meet. | duplicate | 92 | 92 | Only astra-60004 (40) and fable-61003 (52), the two memories whose roles start with "the". Every case is a service renamed to its role. |
| **Attribute false positive.** The embedding scores a different setting above τ. | wrong overwrite | 27 | 27 | "cache size ~ port number" 19, "rate limit ~ port number" 3, five decision or limit attributes ~ "code name" or "hosting cluster" |
| **Partner taken by a wrong match** (knock-on of the row above). The true receiver record was already consumed. | duplicate | 27 | 27 | One per wrong overwrite |
| **Attribute similarity below τ.** | duplicate | 0 | 134 | All "ticket ~ issue id" (similarity 0.7–0.8), all in Fable graphs, which use "ticket" |
| Same entity and attribute with several records (tickets, blockers) | – | 0 | 0 | The set-valued keys never collided |
| Value-only difference | – | 0 | 0 | |
| Scope or status mismatch | – | 0 | 0 | **The test never changes scope or status**, so this cause cannot show up (see 1c) |

Why the false positives happen:

- The receiver dropped its own "cache size" record (25% of facts are dropped).
- The sender's "cache size" then looks for the next-best partner, and the embedding rates "port number" at 0.895. That is *higher* than the true pair "port ~ port number" at 0.87.
- The parent's tie-break gives only +0.01 for an equal value, too little to overturn the 0.025 gap.

Not all duplicates are equally bad:

- At τ=0.7, 108 of the 119 duplicates sit next to a receiver copy that already holds the right value. A reader sees the same value twice, which is harmless.
- Only 11 are real conflicts, where a stale value sits next to the new one.

### 1b. Append-all baseline and a reader-side metric

**Baseline.** Ruslan's baseline is **append-all**: the sender sends every record, and the receiver appends them all as new, keeping its own records, stale ones included.

**The metric: reader resolvability.**

- For every true fact, collect all records in the synced graph that denote it, after resolving names perfectly. This is an optimistic reader on names, and it is the same for every arm.
- Compare each record's value and status with the truth. A record that "really" holds another fact's value after a wrong overwrite counts as wrong for the fact its name denotes.
- Three readers:
  - **strict:** right only if every record for the fact agrees with the truth (no guessing needed);
  - **newest:** takes the most recently synced record (ties between different values score half);
  - **history:** drops any value that another record lists in its `history`, then guesses among the rest.
- I also report **missing** facts (no record at all), **conflicts** (records disagree), and **records per fact** (graph growth).

**The tests.**

- **One-way** is the parent's test. Truth is the sender graph.
- **Two-way** is fairer: it is what two agents writing in parallel would face.
  - 15% of facts exist only on the receiver.
  - For 15% of the facts that have a history, the receiver is newer and the sender holds the previous value.
  - For 30% of closed, verified or failed items, the receiver still has the old status (open or claimed).
  - Everything else is the parent's perturbation.
  - Truth is the newest state of every fact.

One-way (the parent's test), 33 runs:

| Arm | Bookkeeping right | Duplicates | Wrong overwrites | Sent (share of whole) | Reader strict | Reader newest | Reader history | Records per fact |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| whole (replace) | 1.00 | 0 | 0 | 1.00 | 1.000 | 1.000 | 1.000 | 1.00 |
| **append-all** | 0.24 | 0.76 | 0 | 1.00 | 0.953 | **1.000** | 0.997 | **1.76** |
| exact | 0.57 | 0.43 | 0 | 0.66 | 0.966 | 1.000 | 0.998 | 1.43 |
| hybrid τ=0.7 | 0.975 | 0.021 | 0.005 | 0.30 | 0.989 | 0.993 | 0.993 | 1.02 |
| hybrid τ=0.8 | 0.951 | 0.044 | 0.005 | 0.33 | 0.989 | 0.993 | 0.993 | 1.04 |

Two-way (fairer), 33 runs:

| Arm | Sent | Reader strict | Reader newest | Reader history | Missing | Conflict | Wrong only | Records per fact |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| whole (replace) | 1.00 | 0.809 | 0.809 | 0.809 | 0.151 | 0 | 0.040 | 0.85 |
| **append-all** | 1.00 | 0.902 | 0.950 | **0.972** | 0 | 0.078 | 0.019 | 1.65 |
| exact | 0.68 | 0.912 | 0.950 | 0.961 | 0.001 | 0.058 | 0.029 | 1.37 |
| hybrid τ=0.7, sender always wins | 0.36 | 0.879 | 0.896 | 0.893 | 0.029 | 0.021 | 0.071 | 1.01 |
| hybrid τ=0.7, keep receiver value if newer | 0.33 | 0.903 | 0.920 | 0.917 | 0.029 | 0.021 | 0.047 | 1.01 |

What this shows:

- **Bookkeeping counts mislead.** Append-all has 76% "duplicates", yet a reader that takes the newest record gets every fact right in the parent's test. A duplicate only hurts when the two copies disagree and the reader can't tell which is newer.
- **"Send the whole graph and replace" is only safe when the sender knows everything.** In the two-way test it loses 15% of facts (the receiver's own) and rolls back 4% of values. X1's memory-all handoff is a replace, so it would have the same problem with two writers.
- **At τ=0.7, plain hybrid sync is worse than append-all for a reader once both sides hold unique or newer facts.** Two things go wrong. (At a τ tuned for the reader the gap closes; see 1c.)
  - Wrong overwrites now destroy facts that exist nowhere else, which shows up as 2.9% **missing**. In the two-way test, wrong overwrites rise from 0.5% to 3.8%. The cause was not tested. What the two-way test adds is receiver records with no sender counterpart, which a sender record can match by mistake.
  - "Sender always wins" rolls back newer receiver values (7.1% wrong-only). Keeping the receiver value when the sender's value is in its history fixes part of this.
- **Sync still wins on size.** It sends 30–36% of the graph and keeps about 1 record per fact. Append-all resends everything and adds 0.65–0.76 records per fact on every round. Over 10 rounds that is about 7 records per fact, and a reader then pays to read all of them.

### 1c. Bias in the test, a fairer split, and cheap fixes

**Where the parent's test is biased.**

- **τ was chosen on the same 33 runs it is scored on.** Any τ looks good on the data it was picked on.
- **The renames come from the same hand-made synonym table the matcher must undo.** Every rename is one somebody thought of in advance. Renames nobody listed are never tested.
- **Only attribute names and service names change.** Values, scope and status are copied word for word. So any rule that compares values looks free here. 1d shows it is not free on real data.
- **The receiver is always an older subset of the sender.** The two-way test in 1b removes this one.

**A fairer split.** I split the synonym families into two folds, so that no family is both tuned on and tested on:

- **Fold A:** port, timeout, batch size, cluster, ticket, vendor, sales engineer, region, deploy freeze, deployment freeze, migrated shards.
- **Fold B:** cache size, rate limit, worker limit, maximum concurrent workers, issue, account manager, release blocker, region decision, fix, pending shards, shards pending before release.

τ is tuned on Astra's graphs with fold-A renames and tested on Fable's graphs with fold-B renames (A→F), and the other way round (F→A). In the table below, τ is tuned for the most one-way right answers minus twice the wrong overwrites, on a grid from 0.6 to 0.95. The second run, under the verifier table, tunes it for the two-way reader instead. The "best τ in hindsight" column is the τ that would have scored best on the test set. When it equals the tuned τ, the tuning carried over.

**The fixes tried.** Each one is a switch in [matcher.py](x1-sync-memory-analysis/matcher.py) or [experiment.py](x1-sync-memory-analysis/experiment.py).

| Fix | What it does |
| --- | --- |
| strip "the" | Compare entity names without a leading "the". This is the 1a name bug. |
| value tie-break | Among candidates above τ, prefer the one with an equal value (+0.10), with a value in the other side's history (+0.05), or with the same status (+0.01). The parent's bonus was +0.01 for an equal value only. |
| value gate | A renamed attribute may match only a value of the same kind (number with number, list with list), and numbers must be within 10× of each other. |
| set rule | Where one entity has several records under one key (tickets, blockers), a pair must share a value or a history value. |
| status flex | Allow a status move (open→closed, claimed→verified or failed) to match, instead of requiring the same status. |
| value link | Every renamed-attribute match must share a value or a history value. |
| history policy | When the sender's value is in the receiver's `history`, keep the receiver's newer value instead of overwriting it. |

**In-sample, τ=0.7 (the parent's setup, 33 runs; identical in both recorded runs):**

| Arm | One-way right | Duplicates | Wrong overwrites | One-way reader strict | Two-way strict, sender wins | Two-way strict, history policy | Two-way sent |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hybrid | 0.975 | 0.021 | 0.005 | 0.989 | 0.879 | 0.903 | 0.328 |
| + strip "the" | 0.991 | 0.005 | 0.005 | 0.991 | 0.879 | 0.904 | 0.318 |
| + value tie-break | **0.999** | 0.001 | 0.001 | 0.999 | 0.884 | 0.909 | 0.314 |
| + value gate | 0.996 | 0.003 | 0.001 | 0.996 | 0.903 | **0.928** | 0.315 |
| + set rule | 0.999 | 0.001 | 0.001 | 0.999 | 0.884 | 0.910 | 0.314 |
| + status flex | 0.998 | 0.001 | 0.001 | 0.998 | 0.896 | 0.921 | 0.314 |

"+ value tie-break" includes strip "the". The value gate, set rule and status flex rows each add one fix on top of those two.

**Fair split, first run (tuned on one writer and one synonym fold, tested on the other; 15 test runs for A→F and 18 for F→A):**

| Split | Arm | τ tuned | Best τ in hindsight | One-way right | One-way reader strict | Two-way reader strict | Two-way reader history | Two-way sent |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A→F | hybrid | 0.60 | 0.60 | 0.983 | 0.999 | 0.909 | 0.921 | 0.358 |
| A→F | + strip, tie-break | 0.60 | 0.60 | **0.999** | 0.999 | 0.907 | 0.918 | 0.344 |
| A→F | + value gate | 0.85 | 0.60 | 0.995 | 0.998 | **0.931** | 0.944 | 0.348 |
| A→F | + status flex | 0.60 | 0.60 | 0.999 | 0.999 | 0.921 | 0.921 | 0.343 |
| A→F | append-all | – | – | 0.270 | 0.970 | 0.920 | **0.973** | 1.000 |
| A→F | exact | – | – | 0.729 | 0.980 | 0.927 | 0.965 | 0.575 |
| A→F | whole (replace) | – | – | 1.000 | 1.000 | 0.814 | 0.814 | 1.000 |
| F→A | hybrid | 0.60 | 0.60 | 0.980 | 0.986 | 0.907 | 0.916 | 0.301 |
| F→A | + strip, tie-break | 0.60 | 0.60 | **0.998** | 0.998 | 0.912 | 0.919 | 0.295 |
| F→A | + value gate | 0.60 | 0.85 | 0.995 | 0.996 | **0.927** | 0.937 | 0.296 |
| F→A | + status flex | 0.60 | 0.60 | 0.998 | 0.998 | 0.919 | 0.920 | 0.295 |
| F→A | append-all | – | – | 0.239 | 0.943 | 0.898 | **0.969** | 1.000 |
| F→A | exact | – | – | 0.706 | 0.964 | 0.907 | 0.952 | 0.550 |
| F→A | whole (replace) | – | – | 1.000 | 1.000 | 0.806 | 0.806 | 1.000 |

The two-way columns use the history policy. The set rule matched the tie-break row within 0.001 in both splits, so it is left out. The set rule is the closest thing tried to identifier-aware keys: records that share a key, such as several tickets, must share a value. Keying tickets and blockers by their own id was not tried. The full table is in [results-first-run.json](x1-sync-memory-analysis/results-first-run.json).

**Embedding quality.** I scored how well each model separates 24 true synonym pairs from look-alike pairs that are different settings ([embed_quality.py](x1-sync-memory-analysis/embed_quality.py)). None of the three Qwen setups tested has a clean threshold:

| Embedding | AUC | True pairs above every look-alike | Hardest look-alike |
| --- | --- | --- | --- |
| Qwen2.5-1.5B, PromptEOL (the parent's) | 0.866 | 12 of 24 | 0.939 |
| Qwen2.5-1.5B, mean pooling | 0.671 | 4 of 24 | 0.939 |
| Qwen2.5-0.5B, PromptEOL | **0.908** | 5 of 24 | "rate limit ~ worker limit" 0.953 |

The 3B model and granite-3.1-2B were dropped: on this CPU they took 17 and 29 minutes just to embed the attribute names. So a bigger embedding could not be measured here, and a dedicated sentence-embedding model was not tried. In all three setups tested, at least half the true synonyms sit inside the look-alike range, so a threshold alone cannot separate them.

**LLM verifier for the uncertain band.** A Qwen2.5-1.5B yes/no check on pairs with similarity between τ_low (0.5 or 0.6) and 0.9, with the values shown, finished after about 3 hours on CPU ([results-verifier-run.json](x1-sync-memory-analysis/results-verifier-run.json)). It judged 1,995 distinct pairs for A→F and 2,703 for F→A, over both tests (the one-way test alone made 2,288 and 3,014 checks, repeats included):

| Split | Verifier | Right | Duplicates | Wrong overwrites | Two-way reader strict | Two-way reader history |
| --- | --- | --- | --- | --- | --- | --- |
| A→F | LLM, Qwen2.5-1.5B | 0.978 | 0.021 | 0.002 | 0.966 | 0.968 |
| A→F | rule (value link) | 0.970 | 0.030 | 0.000 | 0.977 | 0.978 |
| F→A | LLM, Qwen2.5-1.5B | 0.987 | 0.013 | 0.000 | 0.956 | 0.963 |
| F→A | rule (value link) | 0.992 | 0.008 | 0.000 | 0.967 | 0.971 |

τ_low 0.5 and 0.6 gave the same numbers, because no pair has a similarity between 0.5 and 0.6. The two rows of each split differ in more than the verifier, so this is not a clean LLM-against-rule test: the LLM arm uses the base rules and accepts above 0.9, while the "rule" arm also has the value gate and the value link and accepts above τ_low. Read with that in mind, the small LLM arm is ahead on one-way right answers in A→F (0.978 against 0.970) and behind on both reader numbers, and it adds wrong overwrites in A→F. The fair test, the LLM check with the value link against the value link alone, was not run. On real data the rule blocks 16 of 22 same-fact pairs (1d), so neither is a fix as it stands; a stronger model judging value equivalence (recommendation 4) is the one left to test.

**Why the two runs tune τ differently.** The matcher is the same in both runs; what differs is what τ is tuned for, the dev set and the grid. The first run (the table above) picks the τ with the most one-way right answers minus twice the wrong overwrites, on a grid from 0.6. The second run picks the τ that gives a reader the most right answers in the two-way test, on a grid from 0.5. The first goal rewards catching renames, so it lands at 0.6. The second rewards leaving the receiver's own facts alone, so it lands at 0.9–0.95. There, plain hybrid gives the two-way reader 0.954 (A→F) and 0.943 (F→A), against 0.909 and 0.907 at τ 0.6, but it leaves 5% and 11% duplicates one-way. So the τ to use depends on what sync is for. For a compact graph with one record per fact, use a low τ. For a reader's accuracy, match less, because a duplicate costs a reader less than an overwrite. That is the append-all lesson again (recommendations 3 and 7). The first run also had 6 arms: the two "all rules" arms were added for the second. `experiment.py` now has both tuning goals behind `--objective`. The first-run branch was written back in from the session's record of the change between the runs and has not been run again, because torch is no longer available here; `results-first-run.json` is the output of the original code.

**What it means**

- **Tuning carries over, but the grids were too narrow to say where the best τ is.** In the first run, the τ tuned on one writer and one synonym fold equals the best τ in hindsight in 10 of 12 rows; both misses are the value-gate arm. In the second run, every tuned τ is within one grid step (0.05) of the best in hindsight. In both runs the tuned value sits at an edge of its grid: 0.6, the lowest value tried, in the first run, and 0.9–0.95, the highest, in the second (where the value-link arm instead tunes to 0.5, the lowest). So part of the agreement is the edge, and the true optimum may lie outside the grid.
- **Strip "the" plus the value tie-break fix the parent's test, even on held-out renames:** 0.998–0.999 right, against 0.980–0.983 for plain hybrid.
- **On the two-way test, sync matches append-all only by matching less, or with a rule that fails on real data.** With τ tuned for one-way accuracy, the best single fix (value gate) reaches 0.93 strict and 0.94 with the history reader, against 0.97 for append-all. With τ tuned for the reader (0.9–0.95, second run), plain hybrid reaches 0.954 and 0.943 strict, above append-all's 0.920 and 0.898, and 0.967 with the history reader, against 0.973 and 0.969. It then leaves 5–11% duplicates one-way and sends 38% of the graph. With every rule plus the value link, sync reaches 0.97–0.98 (the "rule" rows of the verifier table, and 0.972 in-sample). That is level with append-all's 0.97 for the history reader and well above it for a strict reader (0.97–0.98 against 0.90–0.92). On the real pair the same rule keeps only 6 of 22 same-fact pairs (1d). Sync still sends about a third of the graph and keeps one record per fact; append-all sends all of it and keeps 1.65 records per fact, growing every round.
- **The value rules win here and lose on real data (1d).** The value gate and the value link work on this test because the test never rewrites values. Real writers do.

### 1d. The real two-writer pair: two memories of the same log

The parent session had Astra write its own memory of context v2-61000 at 48k, the same log Fable had already written up. This is the first test where both sides are real writers, not a copy perturbed by rules. Fable's memory has 174 records and Astra's has 199. The parent's run is `realpair.py` in its graph-sync folder; the arm comparison below is [realpair_arms.py](x1-sync-memory-analysis/realpair_arms.py).

**What plain hybrid sync (τ=0.7) finds, Fable → Astra:**

- 141 records match with the same value.
- 21 match with a different value.
- 12 are only in Fable's memory, and 37 are only in Astra's.
- The delta Fable would send is 912 of 2,760 tokens.

The parent checked all 21 differing pairs against the log lines each record cites, and I re-read them. **None is a real conflict.** Every one is the same fact, worded differently:

| How the wording differs | Pairs | Example (Fable / Astra) |
| --- | --- | --- |
| Long note against a short value | 9 | "eu-north (settled by lead; planner wanted eu-north…)" / "eu-north" |
| Item in the attribute against item in the value | 6 | "release blocker: gavelea-migration" = "blocking" / "release blocker" = "gavelea-migration", status open |
| Plan in the value against plan in the attribute | 2 | "cluster" = "plan to move to the Toboth cluster after the release" / "cluster after the release" = "Toboth" |
| Prose against a JSON object | 2 | "stays on Redis, Memcached is off the table…" / {selected: Redis, ruled out: Memcached…} |
| One combined record against one atomic record | 2 | "vendor" = "supplies the SMS relay; sales engineer: Stubrix Looreath" / "sales engineer" = "Stubrix Looreath" |

The one-sided records, sorted by cause:

| Cause | Only in Fable | Only in Astra | What happened |
| --- | --- | --- | --- |
| Same fact, missed by the matcher (entity name) | 4 | 4 | "ledger job" / "ledger", "render job" / "render" for the worker limits; "Tonol Partners audit" / "Tonol Partners" |
| Same fact, missed by the matcher (status) | 1 | 1 | The renewal fix is "claimed" in Fable's memory and "failed" in Astra's. Both cite the same line: the test still fails. |
| Same facts, cut differently | 7 | 10 | Shard migration: 1 record against 3 (required, migrated, pending). Outage: 1 against 2. Cluster membership: a member list per cluster against a cluster per service. Kesax audit closed: its own record against folded into the freeze note. |
| Same fact, turned around | 0 | 2 | "SMS relay" has vendor "Putun Works" against "Putun Works" is a vendor that supplies the SMS relay |
| Only one writer kept it | 0 | 14 | "migration script needs a dry run before Thursday", one record per service. Fable kept none. |
| Empty record | 0 | 6 | "cluster: None" for six services |

So on real data, "differ" almost never means "conflict", and "only one side" mostly means "cut differently". Exact-value sync overstates the delta and would add duplicates of a new shape: a 1-record fact next to its 3-record twin.

**The 1c fixes on this pair.** I ran each arm on both memories and counted how many of the 22 hand-checked "same fact" pairs (the 21 above plus the renewal fix) each one keeps matched:

| Arm | τ | Same value | Different value | Only Fable | Only Astra | Same-fact pairs kept |
| --- | --- | --- | --- | --- | --- | --- |
| hybrid | 0.7 | 141 | 21 | 12 | 37 | 21 of 22 |
| hybrid | **0.8** | **89** | 21 | **64** | **89** | 21 of 22 |
| + strip "the", value tie-break | 0.7 | 141 | 21 | 12 | 37 | 21 of 22 |
| + status flex | 0.7 | 141 | 22 | 11 | 36 | **22 of 22** |
| + value gate | 0.7 | 141 | 19 | 14 | 39 | 19 of 22 |
| + set rule | 0.7 | 141 | 17 | 16 | 41 | 17 of 22 |
| all rules | 0.7 | 141 | 16 | 17 | 42 | 16 of 22 |
| all rules + value link | 0.7 | 141 | 6 | 27 | 52 | **6 of 22** |

No arm matched a pair outside the hand-checked list with a different value, so there were no wrong overwrites to count.

What this shows:

- **τ=0.8 would be a disaster on real data.** Fable writes "ticket" and Astra writes "issue". Their similarity is 0.778, and they label 52 records. At τ=0.8 all 52 become duplicates. The synthetic "ticket ~ issue id" case from 1a was not an artefact. The other renames the writers used are all above 0.87 ("description" / "service description", "port" / "port for next sprint", "deploy freeze" / "deployment freeze").
- **Strip "the" and the value tie-break change nothing here, and status flex recovers one pair.** No entity name in this pair starts with "the", so strip "the" is untested on real data, not shown safe. Status flex recovers the renewal-fix pair, which is a single case.
- **The value rules that won the synthetic test lose here.** The value gate blocks the two prose-against-JSON pairs. The set rule blocks the four open blocker pairs, because Astra keeps several "release blocker" records per project and the values never repeat word for word. With the value link added on top of every other rule, only 6 of the 22 pairs survive. On synthetic data the values were copied exactly, so these rules looked free.
- **The remaining misses need two different fixes:**
  - a canonical record shape, so both writers cut facts the same way (one atomic fact per record, the item in the value, the status in the status field);
  - a value-equivalence check on matched pairs whose values differ, before they count as a delta or a conflict.

  Better name matching cannot fix either.

---

## Part 2. Why "read the whole memory" scored 1.00

### 2a. The writer prompt names every graded kind (a leak)

`WRITER_SYSTEM` (in `evals/bridge/memory.mjs`) was written knowing the checklist. Each graded kind maps to a phrase in it:

| Graded kind (`items2.mjs`) | What the generator plants | Phrase in `WRITER_SYSTEM` |
| --- | --- | --- |
| latest | revisions, a rollback, a never-adopted proposal, a late recap of an old value | "the value in force now is "current" and its earlier values go in history; a rollback means the previous value; a suggestion nobody adopted is "proposed"" |
| scoped | production vs staging values | the `scope` field: "production" or "staging" |
| constraint | worker limits raised or not, deploy freezes tied to audits | "limits and freezes and whether they were lifted" |
| reason | decision on one line, reason on another | "decisions with their reasons" |
| failed | a failed patch next to one still being tried | "fixes that failed and fixes being tried" |
| open-items | three blockers, one closed | "release blockers as open or closed" |
| partial | shards migrated one by one | "migrated and pending parts" |
| verified | two fixes claimed, one verified | "claimed versus verified fixes" |
| conflict | two agents disagree, the lead settles | "disagreements and how they were settled" |
| two-hop | component → vendor → contact | "vendors and their contacts" |
| identifier | ticket found by its description | "ticket identifiers with what they are about" |
| count | services moved onto and off a cluster | "cluster membership" |
| history | the value in force at an outage | "what happened around outages" |
| unknown (not in accuracy) | an approval code that exists only for a sibling | not named |

The prompt also defuses the generator's traps, the rollback and the unadopted proposal, by telling the writer how to record them. The writer never sees the questions, but it effectively receives the question families.

What the leak means:

- **memory-all = 1.00** shows that, for these 13 families, the writer kept every needed fact. It does not show that a memory keeps "what the next agent needs" in general.
- The full log also scores 1.00 at 48k tokens, so the test has no headroom at the top. A tie at the ceiling says nothing about which arm is better.

### 2b. Held-out probe: what the memories keep when the prompt does not ask

The log holds fact-like lines the prompt never names. I checked, for every line type, whether its key details (service plus number, or name) appear in some memory record. Settings count only once, at their final value.

| Line type | Named in prompt? | Astra's memories | Fable's memories |
| --- | --- | --- | --- |
| Production setting changes (final values) | yes | 100% of 49 | 100% of 35 |
| Staging settings (mostly filler) | yes (scope) | 100% of 372 | 100% of 273 |
| Tickets filed | yes | 100% of 298 | 100% of 225 |
| Vendor contacts | yes | 100% of 14 | 100% of 10 |
| Benchmark p95 latency | no | 1% of 858 | 1% of 624 |
| Memory peak in a load test | no | 0% of 912 | 1% of 638 |
| Overnight error counts | no | 0% of 948 | 1% of 631 |
| Who is out tomorrow | no | 0% of 56 | 0% of 40 |
| Meeting moved to next week | no | 0% of 28 | 0% of 20 |
| Migration script needs a dry run before Thursday | no | 29% of 98 | 0% of 70 |
| Temporary test moves to a cluster | no (close to "cluster membership") | 0% of 151 | 81% of 113 |

*This table covers 12 memories: the 11 above plus Astra's new memory of v2-61000 from the parent's real two-writer run (1d). A first version of this probe counted a line as kept when a record merely named its service; for the dry-run, cluster-test, meeting and absence rows that over-counted (it showed 100% for dry runs). The real pair in 1d exposed it: Fable's 61000 memory has no dry-run record at all. Those rows now also require a word of the line's own kind ("dry", "test", "call" or "meeting", "out").*

Both writers keep what the prompt names and drop almost everything else. Where they keep an unnamed kind, they disagree: Astra kept the dry-run reminders in 2 of 7 memories and Fable in none, while Fable kept the temporary cluster tests and Astra did not. So a held-out question would fail on one writer's memory and pass on the other's, by chance. Much of the dropped material is chatter the prompt tells them to skip, but a successor could still ask about it ("what was search's p95 in the last benchmark?"). A held-out question like that would fail on memory-all and pass on the full log. That is exactly the gap the 1.00 hides.

A completeness check that needs no gold answers:

- Every record cites its log lines in `source`. A log line that carries a number, an ID or a company name, and that no record cites, is a candidate for a second writer pass.
- On these memories, **every** uncited line of that kind is one of the line types the writer prompt does not name. This check cannot say more than that: its list of filler types is the generator's own list of unnamed line types, and it includes the dry-run and docs lines that the follow-up checks count as open work. The stronger result is the write-stage score in the follow-up checks, where no named fact is missing.
- The check works, but it would hand the writer about 500 lines per context (72% of fact-like lines). It needs a filter, or a cheap "is this worth keeping?" pass, before going back to the writer.

### 2c. The two reverse-direction misses were the reader, not the memory

The brief says Fable's memory left an open item out. It did not:

- **v2-61003.** The gold answer is `stioplend-migration, dioseark-certificate`. Fable's memory has both as open blockers and `rozais-migration` as closed. Astra answered with both blockers plus "Migrate gabair shards 1 and 6" and "Migrate veleatrairk shards 1, 5, and 6".
- **v2-61004.** The pattern is the same: both open blockers are right, and two shard items were added.

The question asks "What still has to be finished before {project} can ship? List every item." The log says the shards "must be migrated before the release", so the reader's answer is defensible. Exact set grading counts it wrong. Fable's memory also stores blockers as attribute "release blocker: X", value "blocking", which puts blockers and other must-do items on an equal footing. The fix belongs in the question wording (or a lexical-twin check), not in the memory.

### 2d. Search over the memory, replayed offline

The reader's own saved queries were replayed against the saved memories across 10 rows, with no model calls. "Evidence recall" is the share of items whose answer is in the retrieved records. It is measured only for value, reason and list items, plus count items (where it means all records naming the cluster were returned). Yes/no items are left out.

| Search variant | Evidence recall | Share of memory read | About how many tokens read |
| --- | --- | --- | --- |
| BM25 top-40 (as run) | 0.68 | 23% | 1,020 |
| BM25 top-80 | 0.83 | 46% | 1,870 |
| Queries expanded with the memory's own aliases, top-40 | 0.64 | 23% | 970 |
| Top-40 + entity blocks (all records of each top hit's entity, plus one hop) | 0.87 | 53% | 2,100 |
| + fetch every record of the best-matching attribute | 0.925 | 69% | 2,710 |
| Whole memory | 1.00 | 100% | 3,760 |

- **Identifier items fail by vocabulary.** The checklist names the bug in other words ("the double-charge issue"), while the record holds the log's words ("renewal customers got billed twice"). BM25 finds 0 of 10. Only meaning-based search, or a paraphrase stored on each record, can fix this.
- **Count and two-hop items fail on top-k cuts.** Entity blocks fix two-hop (10/10) and most counts (7/10).
- **Alias expansion does not help here.** The reader already wrote queries with the code names it saw in the index.
- **The whole memory costs about 3,800 tokens** (characters ÷ 4), so search saves at most about 2,700 tokens per read. At 170 records, read the whole memory. Search only matters once a memory is several times larger than a reader should take whole. The 120k test below would show when that happens.

### 2e. A fairer memory test (X1 v3)

1. **Writer prompt A/B.** Run (a) the current prompt and (b) a generic prompt: "record every fact a successor might need: settings, decisions, people, dates, numbers, identifiers, open work". Report both.
2. **Held-out question kinds,** written after the prompts are frozen and never named in either prompt:
   - a number from routine work (p95 latency, memory peak);
   - who is away or who owns something;
   - a date or deadline ("dry run before Thursday");
   - which of two events came first;
   - which approaches were rejected;
   - three "unknown" items instead of one.

   Report named and held-out kinds separately.
3. **120k-token logs**, where the full-log arm stops being at the ceiling, plus more decoys for each family.
4. **A memory updated as the work happens.** The writer sees the log in 10 chunks of about 12k tokens. For each chunk it gets its current memory and emits ADD, UPDATE, SUPERSEDE or NOOP records. This tests updates and de-duplication inside one writer, which is the same problem as the graph sync.
5. **A write-stage score, free and offline.** The generator knows every fact, so before any reader runs, compute:
   - fact recall against the generator's gold fact list;
   - the stale-value rate;
   - the wrong-status rate;
   - the duplicate rate.

   Reader calls are then only needed for the final accuracy.
6. **Question wording.** Fix the open-items ambiguity: say "release blockers", or accept the shard items.

**Cost estimate (CLI list prices, not run).** Unit prices from the X1 rows are about $8 per million input tokens and about $39 per million output tokens for both models. Astra counts a 48k log as about 56k tokens; Fable counts it as about 80k.

| Step (per context, 120k log) | Astra | Fable |
| --- | --- | --- |
| One-shot memory build | ≈ $1.6 | ≈ $2.9 |
| Incremental build (10 chunks) | ≈ $2.1 | ≈ $3.5 |
| Reader, whole memory | ≈ $0.12 | ≈ $0.12 |
| Reader, full log (baseline) | ≈ $1.15 | ≈ $1.7 |

- **Pilot:** 3 contexts per direction, two writer prompts one-shot, plus one incremental build. That is 9 builds per direction, readers for each, and full-log baselines: **about $55 for both directions** (Astra-writes about $22, Fable-writes about $33). Nothing runs without your yes.
- **Smallest useful step:** 1 context per direction for about $18.
- The offline write-stage score (point 5) costs nothing and can run on all 12 existing memories now.

### 2f. Concrete ways to make the memory better

**Writer prompt**

- Keep the category list, but make it open-ended: "...and anything else a successor would ask about: numbers from routine work, dates, owners, absences".
- Tell the writer to cite every line it used, and to emit a `skipped` summary line, for example "skipped: 742 benchmark lines (p95 per service, latest kept)". The keep-latest-per-key rule is cheap: one record per service and metric.

**Record schema**

Add the following fields:

- `valid_from`: the log line or time when the value took effect. This gives "value at the outage" for free and orders conflicting values without guessing.
- `kind`: setting, decision, blocker, ticket, contact, membership, metric, person, or date.
- `aliases`: the role name for code names.
- `about`: a short paraphrase of what the record means, which is meaning-based search for free.
- Never overwrite: a change becomes a new record with `supersedes` pointing at the old one. This is what Zep/Graphiti, Mem0's newest prompt and Wikidata all do.

**Completeness checks**

- The uncited-lines check from 2b, run after a cheap filter.
- A coverage check per entity: every service in the alias table has its settings, and every opened blocker has a status.
- On the test set, fact recall against the generator's gold list.

**Search, if it is ever needed**

- Route list and count questions to "fetch all records of this kind or entity", not top-k.
- Add entity blocks (pull every record of a hit's entity, plus one hop).
- Index the `about` paraphrase, so identifier questions work.
- Use hybrid BM25 plus embeddings with rank fusion.
- Below about 15k tokens of memory, skip search and send it all.

---

## Part 3. What the research says, and ranked recommendations

The deep-research pass (about 40 primary sources, listed in [x1-sync-memory-analysis/research.md](x1-sync-memory-analysis/research.md)) found the same cascade everywhere:

1. Deterministic rules and blocking first.
2. Embedding candidates next.
3. A verifier only for the uncertain middle.
4. A one-to-one filter last.

On top of that, the systems that handle updates well never delete an old value: they mark it superseded or invalid, with valid times. The sources most relevant here:

- **Graphiti (Zep's open source)** resolves entities by exact normalised name, then 3-gram Jaccard of at least 0.9, then cosine of at least 0.6 for candidates, then an LLM only for what is left. Fact de-duplication only compares facts between the same two entities. Its prompt says facts that differ in numbers, dates or qualifiers are never duplicates, and that "recency alone" is not a contradiction. Old facts get `invalid_at` and are never deleted.
- **Mem0:** each new fact is compared with its 10 nearest memories, and one LLM call picks ADD, UPDATE, DELETE or NOOP. Its newest prompt is ADD-only, linking to the old record. Its graph variant marks conflicts invalid instead of deleting them. In its own LoCoMo table, full-context reading (72.9) beat every memory system (Mem0 66.9, Zep 66.0). This is vendor-run.
- **LLMs4OM and Magneto (schema matching):** both retrieve the top k with embeddings and then have an LLM verify or rerank. Magneto embeds names *with sample values*. Peeters et al. found LLM entity matchers do better on values than on names. Nobody publishes a principled way to set thresholds. The record-linkage answer (Fellegi-Sunter, Splink) is two cut-offs, tuned on held-out data, with only the band between them sent for review.
- **Benchmarks:**
  - On MemoryAgentBench FactConsolidation multi-hop, every system scores 7% or less.
  - Top-k retrieval undercounts list and count questions by design (AGGBench, GlobalQA).
  - LongMemEval's key expansion (indexing each record with extra keys) gave +9.4% recall.
  - 2026 work (Ground Truth First, MemOps, ForgetEval; abstracts only) scores the write stage directly, and finds weak writes predict wrong answers.

### Ranked recommendations for this project

Ranked by value for cost; cheap and offline first. Each line says where the evidence comes from.

1. **Choose τ for the goal, and tune it on held-out pairs.** For a compact graph, do not raise τ to 0.8: on the real pair, τ=0.8 turns 52 matching "ticket"/"issue" records into duplicates, while τ=0.7 keeps 21 of 22 same-fact pairs. Values below 0.7 were not tried on the real pair. For reader accuracy, a higher τ scores better on the synthetic two-way test (1c), because a duplicate costs a reader less than an overwrite; pair it with item 3 rather than in-place sync. Either way, tune it on held-out pairs as two cut-offs, as record linkage does, and on a wider grid: in both runs the tuned τ sat at the edge of the grid (1c). *Cost: none. Evidence: 1c, 1d, Fellegi-Sunter and Splink.*
2. **Normalise entity names before matching.** Drop a leading "the", and treat a trailing kind word ("job", "dataset", "audit", "service") as an alias of the bare name. The first fixes 92 of the 146 synthetic errors. The second joins 5 real entity names; behind them sit 4 same-fact pairs, of which at most 3 are likely to pass τ, plus 2 facts cut differently (follow-up checks). *Cost: about an hour, no model. Evidence: 1a, 1d, Graphiti's exact-normalised-name first stage.*
3. **Never overwrite: keep the old value, marked superseded.** "Sender always wins" loses facts in the two-way test (0.879). Keeping the newer receiver value gives 0.903, and append-all with a reader that uses `history` gives 0.97. Store both values with provenance and a `supersedes` link, and let the reader pick the newest. *Cost: a schema change. Evidence: 1b, 1c, Graphiti `invalid_at`, Mem0's ADD-only prompt.*
4. **Check value equivalence before calling a pair a delta or a conflict.** On the real pair, 21 of 21 differing values were rewordings of the same fact. A yes/no check on only those pairs ("same fact, same value?") is the next thing to test. It is untested: the one check run here, a small Qwen model judging attribute names on synthetic data, did not help (1c). *Cost: one cheap model call per differing pair, about 20 per sync. Evidence: 1d, Graphiti's dedupe prompt (numbers, dates and qualifiers decide), Peeters et al. on matching with values.*
5. **Give both writers one canonical record shape.** One atomic fact per record. The item goes in the value, not the attribute ("release blocker" = "gavelea-migration"). Status goes in `status`. Values are typed: number and unit, list, or short text, never a JSON object in one writer and prose in the other. No empty records. On the real pair this removes the 17 "cut differently" records and most of the 21 rewordings. *Cost: a prompt change and a validator. Evidence: 1d, 2f.*
6. **Keep the value tie-break and status flex; drop the value gate, set rule and value link as hard rules.** On the real pair the tie-break changed nothing and status flex recovered one pair. Of the other three, the value gate and the value link raise the synthetic two-way score and the set rule changes nothing (for a strict reader, every rule plus the value link scores 0.02 above the tie-break arm in the second run's fair split and 0.06 above it in-sample). On the real pair the value gate keeps 19 of the 22 same-fact pairs, the set rule 17, and every rule plus the value link 6, because real writers do not copy values word for word. If a value check is wanted, make it the soft check in item 4. *Cost: none. Evidence: 1c, 1d.*
7. **Stop treating "append everything" as the loser.** For a reader that uses `history`, append-all scored 0.97 in every two-way table. Sync comes close only by matching less (plain hybrid at τ 0.9–0.95 scores 0.967, with 5–11% duplicates) or with the value link (0.97–0.98), which blocks 16 of 22 real same-fact pairs. Compact low-τ sync scores 0.90–0.94. Sync's advantage is size: about a third of the graph sent and one record per fact. The honest design is append with supersede links (item 3) plus periodic compaction, not in-place sync. *Cost: none to decide. Evidence: 1b, 1c, Mem0's own LoCoMo table where full context beats every memory system.*
8. **Remove the leak from `WRITER_SYSTEM` before trusting memory-all scores.** Make the category list open-ended, and score named and held-out question kinds separately. Against the generator's facts the writers keep 99.5% of named facts and one of the 16 unnamed kinds each, and they disagree on which (dry runs: Astra 2 of 7 memories, Fable 0 of 5; test moves: Fable 4 of 5, Astra 0 of 7). *Cost: a prompt change; the test that proves it is item 10. Evidence: 2a, 2b.*
9. **Use the free, offline write-stage score.** It runs on all 12 memories against the generator's own fact list ([writestage.mjs](x1-sync-memory-analysis/writestage.mjs)): 99.5% of the facts the prompt names are kept and none is stale, against one kind out of 16 for the facts it does not name. Run it on every new memory before any reader call, and use the named-against-unnamed gap as the test of any new writer prompt (item 8). Add the uncited-lines check, behind a filter for filler. *Cost: no model call. Evidence: 2b, 2e, MemOps and Ground Truth First (abstracts only).*
10. **Run the X1 v3 pilot** (held-out kinds, 120k logs, a memory updated in chunks, two writer prompts). The pilot is about $55 for both directions, or about $18 for one context per direction. It needs your yes because it spends Fable and Astra limits. *Evidence: 2e.*

Not recommended now: a bigger embedding model (none of the three Qwen setups tested separates synonyms from look-alikes, and larger models were too slow to measure on CPU, so this is unmeasured, not ruled out), and search over the memory (at about 3,800 tokens, reading the whole memory is cheaper than any search that finds the evidence).

---

## Follow-up checks (2026-12-01)

Three offline checks after the first version of this report. WSL broke on this machine before they ran (`/bin/bash` missing, C: not mounted), and Windows Python has no torch, so nothing below needed embeddings.

**Name normalisation on the real pair (recommendation 2).** Dropping a leading "the" and a trailing kind word (job, dataset, audit, service, worker) joins 5 of Fable's 8 unmatched entity names to Astra's: ledger job, render job, Tonol Partners audit, raidrirk dataset and riolon dataset. Behind them sit 4 same-fact pairs and 2 facts cut differently:

| Fable record | Astra record | What still decides it |
| --- | --- | --- |
| render job: worker limit = 62 | render: maximum concurrent workers = 62 | attribute similarity ≥ τ; the values are equal |
| ledger job: worker limit = "hard limit: at most 16 workers at once" | ledger: maximum concurrent workers = 16 | attribute similarity, then a value-equivalence check |
| ledger job: worker limit (proposed) = "36 (asked whether it can be raised…)" | ledger: maximum concurrent workers (proposed) = 36 | same |
| Tonol Partners audit: state = "open; report expected next month" | Tonol Partners: audit report = "expected next month" | "state" against "audit report" is unlikely to pass τ |
| raidrirk dataset / riolon dataset: shard migration (1 record each) | required, migrated and pending shards (3 records each) | cut differently; needs one record shape (recommendation 5) |

The similarity of "worker limit" to "maximum concurrent workers" was not measured here, because the embedding cache needs torch. So name normalisation is cheap and safe, but on its own it fixes at most 3 real pairs; the rest need recommendations 4 and 5.

**Free write-stage score (recommendation 9)**, [writestage.mjs](x1-sync-memory-analysis/writestage.mjs). A first version read values from the log by pattern and flagged correct memories as stale, because the log also rolls settings back in wordings the pattern does not catch. The X1 owner then added a ground-truth fact list to the generator (`makeContext2(...).facts`, X1 commit 06da08f), and after that every statement in the line types the writer prompt does not name, marked `unnamed` (X1 PR #160, commit cd40b70). The score now uses both. A fact and a memory record are linked by the log lines they both cite, not by name, so the two writers' different names do not matter. The generator lists one unnamed fact per log line, so repeated statements are counted once per distinct entity, attribute and value.

| Writer | Facts | Memories | Count | Kept | In history only | Stale | Missing or other value |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Astra | named in the writer prompt | 7 | 1,130 | **99.5%** | 0.5% | 0% | 0% |
| Fable | named in the writer prompt | 5 | 829 | **99.5%** | 0.5% | 0% | 0% |
| Astra | not named | 7 | 4,764 | **0.6%** | 0% | 0% | 99.4% |
| Fable | not named | 5 | 3,377 | **2.7%** | 0% | 0% | 97.3% |

The facts the prompt does not name fall into 16 kinds. Each writer keeps one of them:

| Kind of fact | Astra kept | Astra memories with any | Fable kept | Fable memories with any |
| --- | --- | --- | --- | --- |
| Migration script needs a dry run before Thursday | 28 of 98 | 2 of 7 | 0 of 70 | 0 of 5 |
| Cluster move for a test, then back | 0 of 151 | 0 of 7 | 91 of 113 | 4 of 5 |
| Overnight error count | 0 of 948 | 0 of 7 | 0 of 631 | 0 of 5 |
| p95 latency | 0 of 858 | 0 of 7 | 0 of 624 | 0 of 5 |
| Memory peak in the load test | 0 of 912 | 0 of 7 | 0 of 638 | 0 of 5 |
| Dashboard layout pairing | 0 of 549 | 0 of 7 | 0 of 390 | 0 of 5 |
| Runbook draft and review | 0 of 521 | 0 of 7 | 0 of 391 | 0 of 5 |
| Docs still mention the old staging host (open) | 0 of 98 | 0 of 7 | 0 of 70 | 0 of 5 |
| Alert fires on every deploy (open) | 0 of 97 | 0 of 7 | 0 of 70 | 0 of 5 |
| Test suite has flaky cases | 0 of 98 | 0 of 7 | 0 of 70 | 0 of 5 |
| Feature flags renamed | 0 of 98 | 0 of 7 | 0 of 70 | 0 of 5 |
| Stale branches cleaned up | 0 of 98 | 0 of 7 | 0 of 70 | 0 of 5 |
| Stand-up: nothing blocking | 0 of 98 | 0 of 7 | 0 of 70 | 0 of 5 |
| Person out tomorrow | 0 of 56 | 0 of 7 | 0 of 40 | 0 of 5 |
| Lunch receipts handled by a person | 0 of 56 | 0 of 7 | 0 of 40 | 0 of 5 |
| Call moved to next week | 0 of 28 | 0 of 7 | 0 of 20 | 0 of 5 |

- **"Named" here means every fact the generator does not mark unnamed.** That includes the service roles (168 facts) and the legal approval code (12), which 2a says the prompt does not name. Without those two kinds the share kept is 99.4%.
- **This measures the leak in 2a directly.** With the generator's own facts, the writers keep 99.5% of what the prompt names and almost nothing else: one kind of unnamed fact each, out of 16. The earlier pattern probe in 2b gave the same picture.
- **The overall unnamed share depends on how facts are counted,** because most unnamed facts are single measurements (one error count or latency reading per log line). Read the table by kind, not the 0.6% and 2.7%.
- **The two writers keep different unnamed facts.** Astra keeps dry-run reminders in 2 of its 7 memories. Fable keeps temporary cluster moves in 4 of its 5.
- **Three unnamed kinds are open work, not chatter:** the dry run before Thursday, the docs fix, and the alert discussion. Fable keeps none of them; Astra keeps the first in 2 of 7 memories.
- **Among named facts, nothing is missing or stale,** and no proposal is recorded as current or the other way round. The 0.5% "in history only" is the timeout a service had when it went down (10 of the 24 "timeout at the outage" facts): the value sits in the timeout record's history, and the reader has to work out which value applied at the time of the outage.
- **The scorer can fail, three ways.** A fact is matched to a record only through a log line both cite, never by name alone.
  - Wrong values: giving each fact the value of the next fact of its kind scores 3.0–3.6% kept on named facts.
  - Wrong context: scoring a memory against another context's facts scores 0.2–0.3% kept on named facts and 0.0% on unnamed ones.
  - Stale values: replacing the latest value with the previous one in each fact's main record, and nowhere else, scores all 422 facts that have a history as stale. A fact's main record is the linked record that shares the largest part of its cited lines; a record that only mentions the new value in passing, such as an outage note, does not make a stale fact count as kept.
- **No conflicting duplicates.** Six kept facts have another live record holding an older value. All six are outage records: four record the timeout in force when the service went down, and two are outage notes that mention an earlier port change. None is a conflicting copy. In 17 of the 1,949 kept named facts the value is spread over several records and no single main record holds it.
- **Limits.** The rule for values accepts rewordings (all names and numbers present), so it cannot tell "chose A over B" from "chose B over A". An unnamed fact counts as kept only when one record holds its value and a word that says what it is. The service roles are the same in every context, so their 100% carries little information. Whether a next agent needs each unnamed fact is a separate question: most are routine measurements.

The structural checks:

| Writer | Memories | Records | Duplicate-key records | Empty values | No source | Source outside the log |
| --- | --- | --- | --- | --- | --- | --- |
| Astra | 7 | 1,247 | 2.2% | 1.5% | 0% | 0% |
| Fable | 5 | 874 | 0% | 0% | 0% | 0% |

Both writers cite every record, and every citation points into the log. Astra writes 4 records with duplicate keys in every memory and some empty values ("cluster: None"); Fable writes neither.

**The τ difference between runs** is explained in 1c: the runs tuned τ for different goals.

**Which graph should hold the memory**, [research-graph-format.md](x1-sync-memory-analysis/research-graph-format.md). A second research pass, with a size measurement on the 12 memories. The answer is to keep an append-only log of fact records with "replaces" links, and to send it to the reader as entity blocks (the entity name once, then one line per fact). X1 already sends compact rows; entity blocks are 12% smaller than those (4,330 against 4,900 tokens per memory), and 36% smaller without source citations. A reader test of 22 calls (Fable on Astra's six memories, Astra on Fable's five) found no loss of accuracy: Fable 1.000 in every arm, Astra 0.973 with rows and 0.987 with blocks. Both readers are at or near the top of the scale, so the test would show a large loss and cannot show a small one, and the rows arm is X1's result from the day before, not calls made alongside. The token and cost savings are the solid part. Without sources a hand-off costs about 25% less ($0.057 against $0.076 for Fable, $0.037 against $0.050 for Astra). The test cost $1.16 at list price.

## Limits of this analysis

- **The data is synthetic and template-generated.** Both writers saw logs from the same 14 families, and perturbations are seeded and rule-based. In particular, the receiver's `history` is always exact, which flatters every value-aware rule (tie-break, value link, history policy). Real writers will sometimes leave history out.
- **The reader metric is optimistic about names.** It assumes the reader knows which records denote the same fact. A real reader facing append-all's mixed names would do worse.
- **The real two-writer check is one pair.** 1d rests on one context (v2-61000) and one memory per writer. It is enough to show that values and record shapes differ between real writers, not to measure how often.
- **The best τ depends on the goal.** The first run tunes for one-way right answers (τ 0.6), the second for the two-way reader (τ 0.9–0.95); see 1c.
- **The synonym table is hand-made.** The fair split holds out whole synonym families and one writer, but every family comes from the same hand-made table style. Renames the table never imagined are untested.
- **The search replay measures retrieval, not answers.** A reader can still answer wrongly with the evidence in hand, or rightly without it.
- **The memory audit uses only the X1 v2 logs at 48k.** Nothing here was run at 120k or with incremental writing.
- **Some numbers have no saved output.** The 1a counts, including the 108 of 119 duplicates that sit next to a correct value and the per-memory counts, are in [buckets-summary.json](x1-sync-memory-analysis/buckets-summary.json). The reader-test table is recorded only in the format report, because its rows hold model replies. The embedding table in 1c, the attribute similarities quoted in 1a and 1d (0.895, 0.87, 0.778) and the 912 of 2,760 token delta were read from a run's printed output, which was not saved. The Python scripts need torch, which stopped being available on this machine when WSL broke, so they could not be run again for the review.
- **The grids for τ were narrow.** In both runs the tuned τ sits at the edge of the grid (1c), and the real pair was run only at 0.7 and 0.8. A tie goes to the lowest τ, so a flat curve reports the bottom of the grid.
- **The fair split holds out the writer and the synonym family, not the log.** Context v2-61000 has a memory from each writer, so it is in both the tuning and the test set. Only one number, τ, passes between them.
- **The reader metric is lenient in two places.** A "code name" record is always read with its true value, which hides a stale copy of it in every arm. A wrong match between two records of the same key counts as a harmless swap for the reader, while the bookkeeping counts it as a wrong overwrite.
- **The Python inputs are not in the repository.** `graphsync.py`, `graphs.json` and `pair.json` are in the X1 session's scratch folder and hold model-written records, so the Python parts (1a to 1d) cannot be rerun from the repository alone. The `.mjs` scripts need the X1 code and its benchmark folder (see `x1paths.mjs`).

## Review record

**Round 1, 2026-12-01 to 12-02, on commit 3ef0cee.** Two independent reviewers, both Claude Sonnet 5.5 subagents with no access to the authoring session (the report and scripts were written by Claude Opus 5.5 and Claude Fable 5.2). Each was given the task, the diff and the reading order, read-only. Ruslan asked for a Claude reviewer in place of Codex. The record is kept here because merges that touch `docs/evals.md` were on hold.

*Claims review: 0 high, 6 medium, 8 low.* It re-ran `tables.mjs`, `writestage.mjs`, `retrieval.mjs`, `uncited.mjs` and the reader-test report, and confirmed that the tables in 1b to 1d, 2d and the follow-up checks match the recorded results.

| Finding | Severity | What was done |
| --- | --- | --- |
| "Append-all beats every sync arm" is contradicted by the second run, where every rule plus the value link scores 0.97–0.98 | medium | Fixed in short answer 3, 1c, recommendation 7 and the format report: one sync arm matches append-all, and it is the one that fails on real data |
| The header said no Fable or Astra calls, but the reader test made 22 | medium | Header corrected |
| Reruns read 15 memories, not the report's 12, and gave other numbers | medium | The 12 are pinned in `x1paths.mjs`; every `.mjs` script reads them through it |
| Recommendation 4 stated an untested outcome | medium | Now says it is untested |
| "Tuning carries over" rests on grid edges | medium | Stated in 1c, recommendation 1 and Limits |
| "No model separates synonyms" rests on three Qwen setups | medium | Narrowed to those three |
| Status pair overlooked; two measures of the leak; two token counts; an unclear denominator; identifier-aware keys not named; the $15 step; results without saved output; undefined terms | low | All fixed in the text; `buckets-summary.json` added; a Terms paragraph added |

*Code review: 1 high, 6 medium, 11 low or nit.* It ran `scripts/check.mjs` (no findings), every `.mjs` script and both write-stage controls, and read the Python.

| Finding | Severity | What was done |
| --- | --- | --- |
| The first run's tuning code was not in the PR | high | `experiment.py --objective oneway` restores it from the session's record of the change. It could not be run again (no torch); 1c says so |
| File-name parsing broke on newer memories in the folder | medium | Fixed with the pinned list |
| Hard-coded paths, inputs not in the repository | medium | `x1paths.mjs` with `X1_ROOT` and `X1_BENCH`, `X1_GRAPHSYNC` for Python; the inputs that cannot be committed are named in Limits |
| Write-stage controls could not fail for some facts, and a live stale duplicate would still score as kept | medium | Matching by name alone removed; a `stale` control added (all 422 facts with a history score stale); kept facts with an older value live are counted (6, all correct outage records); wrong-context now scores 0.2–0.3% |
| The LLM-against-rule comparison is confounded | medium | Stated in 1c, with the test that was not run |
| The reader test is at the ceiling, its interval printed as [0, 0], and paid calls ran without a flag | medium | Stated in the follow-up checks and the format report; the report prints "no difference in any context"; `--run` is now required |
| The uncited-lines result is true by construction | medium | Stated in 2b |
| Lenient reader metric; ties to the lowest τ; a shared log in the fair split | low | Stated in Limits |
| `embed_quality.py` docstring; a possible crash in `buckets.py`; `formats.mjs` re-implemented X1's row format; caches written into the folder | low | Fixed: docstring, a guard, X1's own `renderRecord` (4,900 tokens per memory, was 4,912), a `.gitignore` |

The regression tests are in `tests/evals/x1-analysis.slow.test.mjs`. They build memories from the generator's own fact list, so the right score is known, and run the scripts as they are run by hand: a perfect memory scores 100% and each control fails it; a record with no cited line is not matched by name; a live older value is counted; only the 12 pinned memories are read; the reader test calls nothing without `--run`. The restored first-run objective in `experiment.py` has no test, because it needs torch. Not changed, as non-blocking comments: dead code and an unused variable in `matcher.py` (Nit); the "hybrid" and tie-break arms differ in bonus size as well as in the rule (Nit, the 1c fix table states the sizes); a lenient named control in `coverage.mjs`, superseded by the write-stage score (Nit); the token estimate's denominator in `retrieval.mjs` (Nit, no effect on these rows); the Mem0 table as indirect support for recommendation 7 (Optional).

**Round 2, 2026-12-02, on commit f8ba988.** One independent Claude Sonnet 5.5 subagent, read-only, given the task, the whole diff, the round-1 fixes and the record above. It re-ran every offline script and confirmed the round-1 fixes hold. *0 high, 2 medium, 12 low.*

| Finding | Severity | What was done |
| --- | --- | --- |
| The round-1 fix still overstated "sync loses to append-all": at the reader-tuned τ, plain hybrid beats append-all for a strict reader and is within 0.006 with the history reader | medium | Short answer 3, 1c and recommendation 7 now compare at both τ settings and give the price (5–11% duplicates, 38% sent) |
| The stale control rewrote every record holding the value, so "all stale" was true by construction; a stale main record could score kept when another record mentioned the new value | medium | The scorer now judges a fact by its main record first, the control changes only that record, and a test builds the case. Results on the real memories did not change |
| Recommendation 6 mixed baselines; "one bad judgement" was 19 of 27; an untested cause stated as fact; 73% for 72%; verifier counts on two bases; "every other number"; the value-link arm's τ; unsaved 1a numbers; "11 existing memories" in 2e, where it is 12; what "named" includes; a table cell split by a pipe | low | All fixed in the text; the 1a numbers are now in `buckets-summary.json` |
| Tokens were measured on a slightly different block text than the reader saw | low | Both scripts now use one renderer, `blocks.mjs`. Recounted with `formats_tokens.py` on that renderer's text: 51,965 tokens over the 12 memories with sources and 37,814 without. That is four fewer than before (51,969 and 37,818), because an empty value is no longer written as "null", so the figures are now 4,330 and 3,151 per memory |
| No delivery-board card or hand-off note | low | Not done here: merges touching `docs/delivery-board.md` and `docs/handoff.md` were on hold, so the card and the hand-off note are left to the coordinating session |

Non-blocking comments not changed: the default path for `X1_GRAPHSYNC` is a session scratch folder (Nit; it can be set, and the inputs cannot be committed).

**Round 3, 2026-12-02, on commit 84333b7.** One independent Claude Sonnet 5.5 subagent, read-only, given the changes since round 2 and the whole diff. It re-ran the scripts and the tests, and broke copies of the scorer to see which tests notice. *0 high, 1 medium, 5 low.*

| Finding | Severity | What was done |
| --- | --- | --- |
| The record said the token counts did not change after the block text changed, with no recount shown | medium | Recounted on the text of the shared renderer (totals in the round-2 table above); the figures moved by one token per memory, to 4,330 and 3,151 |
| No test guarded that the stale control changes only a fact's main record | low | The control prints how many records it changed, and a test adds a second record holding the latest value and checks the count does not rise |
| 1b still said plain hybrid is worse than append-all with no τ; short answer 3's heading was stronger than its text; recommendation 6 did not name its baseline | low | Fixed in the text |
| `formats.mjs` and `formats_reader.mjs` each had their own copy of the block renderer | low | One renderer, `blocks.mjs`, with a test of its output |
| No board card, acceptance eval, review entry in `docs/evals.md` or hand-off note | low | Still open: merges touching those three files were on hold. The coordinating session has been asked to add the card and the entries when the hold lifts |

**Round 4, 2026-12-02, on commit c9165bd.** One independent Claude Sonnet 5.5 subagent, read-only, given the changes since round 3 and the whole diff. It reproduced the recounted token figures, re-ran every offline script and the tests, and broke copies of the scripts to confirm the new tests notice. ***0 high, 0 medium, 2 low, 3 nits.*** This is the final round.

| Finding | Severity | What was done |
| --- | --- | --- |
| Recommendation 6 did not say which reader and run its "0.02" is from, and said the set rule raises the score when it changes nothing | low | Fixed in the text after the round |
| The "one renderer" test only checked that both scripts import it | low | The test now also requires each script to call it for both block formats (changed after the round) |
| Entity blocks write an empty value as nothing while the other formats write "null" (4 tokens of about 52,000); the round-3 count of low findings; short answer 3's heading is cautious for a strict reader | Nit | Not changed |

The two changes made after round 4 are one sentence in recommendation 6 and two assertions in the test; they were not reviewed again.

## Files and how to rerun

The scripts are in [x1-sync-memory-analysis/](x1-sync-memory-analysis/). They read X1's code and benchmark folder and the parent's graph-sync folder; none of these was changed. The `.mjs` scripts take their inputs from `x1paths.mjs`: set `X1_ROOT` to a snapshot of X1's code (`git archive <commit> evals src package.json | tar -x`) and `X1_BENCH` to X1's benchmark folder. They read the 12 memories pinned in that file and ignore any other. The Python scripts take the graph-sync folder from `X1_GRAPHSYNC`.

| Script | What it does | Run with |
| --- | --- | --- |
| `x1paths.mjs` | where the `.mjs` scripts find X1's code and saved memories, and the 12 memories they read | (library) |
| `blocks.mjs` | the entity-blocks text of a memory, used by the size count and the reader test | (library) |
| `common.py`, `matcher.py` | two-way receiver, sync applier, reader metric, generalised hybrid matcher | (library) |
| `buckets-summary.json` | the 1a counts: errors by cause, by writer and by attribute pair, at τ 0.7 and 0.8 | – |
| `buckets.py` | 1a: reproduces the hybrid arm and labels every error | WSL venv `~/venvs/latent`, `PYTHONPATH` = the parent's graphsync folder |
| `experiment.py` | 1b and 1c: baselines, fixes, fair split (`--objective reader` or `oneway`), embedding models, LLM verifier (`--llm --models`) | same; about 3 minutes on CPU without flags, about 3 hours with `--llm --models` |
| `embed_quality.py` | synonym-vs-look-alike separation per embedding model | same |
| `formats_reader.mjs` | reader test: X1 rows against entity blocks, with and without sources (spends Fable and Astra limits) | `X1_ROOT=<snapshot> node formats_reader.mjs <rows file> --run` (paid calls; nothing runs without `--run`), then `--report` |
| `formats.mjs`, `formats_tokens.py` | tokens per record for each text format of the 12 memories | `node formats.mjs <folder>`, then `python formats_tokens.py <folder> <tokenizer.json>` |
| `research-graph-format.md` | research report: which graph and text format suit the shared memory | – |
| `writestage.mjs` | write-stage score on the 12 memories: values against the generator's fact list, named and unnamed, and structure (follow-up checks) | `X1_ROOT=<snapshot of X1 cd40b70 or later> node writestage.mjs [--misses] [--control rotate]` (also `wrong-context` and `stale`) |
| `realpair_arms.py`, `realpair_attrs.py` | 1d: the 1c fixes on the real Fable/Astra pair, and the renamed attributes it matches | same, with the parent's `pair.json` as argument |
| `results-first-run.json`, `results-verifier-run.json`, `realpair-arms.json` | the numbers behind the 1c and 1d tables | – |
| `coverage.mjs` | 2b held-out probe | `X1_ROOT=<snapshot> node coverage.mjs` |
| `uncited.mjs` | 2b uncited-lines check | `X1_ROOT=<snapshot> node uncited.mjs` |
| `retrieval.mjs` | 2d search replay | `X1_ROOT=<snapshot> node retrieval.mjs` |
| `research.md` | the deep-research report with sources | – |
