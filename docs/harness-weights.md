# Weights for the harness loop (V0)

*Written 2026-12-01 and finished 2026-12-02 for Ruslan, from `claude/x2-experience-analysis` at eec0653. Research for card E10, the harness loop. Docs only: no product code changed, nothing was trained and the GPU was not used. The proposed work is cards V1 to V6 on [the delivery board](delivery-board.md).*

Ruslan asked for research on "manipulating data weights for a better meta-harness and how we can implement it". The phrase has two readings, and this document covers both:

- **Reading 1, weighting data.** How much each transcript line, graph node, review decision or eval example should count when the loop proposes a change to an agent's instructions and when it scores one.
- **Reading 2, changing model weights.** Adapters, steering vectors or model editing on local open models, so a model fits its harness better. Closed models (Claude, GPT) expose no weights, so this reading never applies to them.

## How to read this document

Every statement carries one of three marks, by section or by sentence:

- **Read:** stated in an outside source that was opened on 2026-12-01. The source list at the end gives each URL and who opened it.
- **Measured here:** a result recorded in this repository, cited by card, or a fact about the code, cited by file.
- **Inferred:** my own reasoning from the two above. Nobody has tested it.

## Short answers

Each answer is a summary. The marks are in the sections: answers 1 and 2 in section 1, answer 3 in section 2, answer 4 in section 3, answers 5 and 6 in section 4, answer 7 in section 5.

1. **"Weights" has five meanings in this literature, and the published harness optimisers use two of them, neither on the data.** Meta-Harness gives its proposer every raw trace and no weights at all. HarnessFlow weights candidates (which harness to refine next). MoMHa weights objectives (accuracy, safety, tokens). None of the four papers weights traces or memories, and Meta-Harness measured that summaries in place of raw traces did far worse than raw traces and no better than scores alone.
2. **Reading 1 pays off here, but as gates and an order, not as a learned score.** The ledger already stores three signals no outside system has in this form: a person's decision on each node (P3), a quoted-or-inferred mark (G7) and supersession edges. Today `context_for` uses none of the three when it cuts a briefing to a budget, and a node a person rejected is still shown, unmarked. That is the cheapest gain in this document.
3. **Four of the seven signals Ruslan listed are stored today, and three are not.** Stored: review decision, grounding, supersession, author. Not stored: the time of a message or a session, whether a session's outcome passed anything, and how often a correction repeats.
4. **The evidence here does not support reading 2.** Three cards trained adapters or LoRA for the latent team and tied random controls (C13, C14, C17). One of them damaged answer style without anyone asking for it (C13). W1 treats any loaded adapter as a configuration fault. What did work here is a different kind of training: mappers between models, on a dense target with thousands of examples (M2b-S, L5), and card O1 is reported (relayed on 2026-12-02, not yet in the eval log) to have found that even those fell to 0.07 against 0.33 for text on project memory. Outside sources show that a prompt can be trained into a LoRA at a small loss, not that it then beats the prompt.
5. **The loop is an injection path, and every weighting signal can be gamed except one.** Repetition, recency, authorship and grounding can all be raised by whoever writes the transcript. A person's review event cannot, as long as the person reads the cited lines. So the review event is the gate and the other signals only order what a person is shown.
6. **Scoring a harness against its own traces repeats X1's leak unless the split is by session and the proposal is audited.** A proposer that reads the graded sessions will write an instruction that names the graded facts.
7. **Recommendation.** Build reading 1 first, starting with a benchmark of synthetic sessions with planted truth (V1) and tiers computed at read time in `context_for` (V2). Hold reading 2 as one gated experiment (V6) until a prompt-level gain exists and has stopped growing.

## 1. What "weights" can mean, and which reading pays off

### Five meanings

| # | What is weighted | Example | Reading |
| --- | --- | --- | --- |
| a | Evidence: a trace, a memory record, a graph node | A rejected node counts for nothing; an approved one comes first | 1 |
| b | Eval examples: which test items count, and how much | Late facts and superseded values count; a held-out set decides | 1 |
| c | Objectives: accuracy against cost against safety | MoMHa's scalar reward | 1 |
| d | Candidates: which harness version to refine or keep | HarnessFlow's tree policy, a Pareto front | 1 |
| e | Model parameters or activations | LoRA, steering vectors, model editing | 2 |

### What the harness papers optimise and read

All four were read in full text from arXiv on 2026-12-01 by the author of this document.

| Paper | What it optimises | What the proposer reads | Any weighting | Split against overfitting |
| --- | --- | --- | --- | --- |
| Meta-Harness (arXiv 2603.28052, 30 Mar 2026) | The harness as code: one Python file that builds prompts, retrieves and keeps state. The model is frozen | A filesystem with the source, scores and raw execution traces of every earlier candidate, read with `grep` and `cat`. A median of 82 files per iteration in its hardest setting | None on data. It keeps a Pareto front of candidates and sets no rule for which parent to start from | A search set for feedback and a test set the proposer never sees. On TerminalBench-2 it searched and tested on the same 89 tasks and says so |
| HarnessFlow (arXiv 2611.06254, 4 Nov 2026) | The same, under a budget of 15 refinement attempts per benchmark | Archived code, validation scores, execution records, and a library of reusable harness parts | On candidates (meaning d): the parent is drawn from the top-scoring nodes by a mix of validation score and how few children a node has | Validation scores steer the search; a disjoint held-out test set gives the reported score |
| MoMHa (arXiv 2609.30967, 25 Sep 2026, v2 6 Nov 2026) | The same, for three objectives at once | Earlier source, a run history and per-example traces with accuracy, safety and tokens as separate columns | On objectives (meaning c): one scalar ranks candidates, set so that 1,000 tokens saved is worth one point of accuracy. The proposer still sees the three raw columns | Search on generated sets of 50 examples per domain; seven public benchmarks held out |
| AutoDesign (arXiv 2608.13560, 13 Aug 2026) | A design harness for turning papers into posters | Trajectories, evaluator scores and an optimisation record. One harness component may change per iteration, to keep credit assignment readable | None on data | A development set decides acceptance, and its results are never shown to the optimiser |

**Read**, and important for the rest of this document:

- Meta-Harness ran an ablation of what the proposer may see. With scores only, the median accuracy was 34.6. With scores and model-written summaries it was 34.9. With raw traces it was 50.0. The paper's reading is that summaries do not recover the missing signal and may hurt (section 4.1, Table 3).
- Meta-Harness says its outer loop is deliberately minimal and leaves diagnosis to the proposer, so that it improves as coding agents improve (section 3).
- Its practical advice is to build the search set from examples the baseline gets wrong, to keep it to 50 to 100 examples, and to run the evaluation outside the proposer (appendix D).
- It audits evolved harnesses by hand and by regular expression for task-specific strings that leaked in (section 4.3).
- It names co-evolving the harness and the model weights as future work, and reports no experiment on it (section 5).
- Every one of the four papers needs an automatic grader. HarnessFlow lists that as its first limit.

### Which reading pays off

**Inferred.** Reading 1 pays off for this product, for four reasons:

1. It works for every agent, closed or open. E0 found that the graph is the centre of the product because closed models can take no latent lane; the same holds for weights.
2. The inputs are already in the store for three signals, and they are signals a person made or a check made, not a guess by a model.
3. It needs no GPU and no dependency, and it can be measured this week.
4. The repository's own results argue against reading 2 (section 3).

But the form matters. Meta-Harness's ablation is evidence against any weighting that hides raw lines from the proposer. So in this design weights do three things only: they **gate** (a rejected or superseded item is not used as support), they **order** (what is shown first, and what is cut first under a budget), and they **mark** (the reader sees why). They never replace the transcript lines, which E10's proposer must still be able to open.

## 2. Weighting data (reading 1)

### 2.1 What the ledger stores for each signal

**Measured here**, from the code at eec0653. Schema version 9 (`src/migrate.mjs`).

| Signal | Stored? | Where | Notes |
| --- | --- | --- | --- |
| A person's review decision | Yes | Table `review_events`: `decision` (`approve`, `edit`, `reject`), `label_json` for an edit, `reviewer`, `decided_at`, each naming its `session_id`, `party`, `node_id` and `node_sha256` (the key is `seq`). The current state is the fold `reviewsOf(graph)` in `src/reviews.mjs` | Append-only and hash-chained (P3, ADR-6). Version 3 graphs only. A decision is bound to the node's hash, so a changed label loses it |
| Quoted or inferred grounding | Yes | `quotedNodeIds` and `inferredNodeIds` in the stored graph, set at publish by `groundNodes` in `src/grounding.mjs` (G7) | A floor, not proof: the code comment says so. Quoted means the cited lines hold the label's numbers, literals or code names, or else one content word |
| Superseded later | Yes, for decisions | `supersedes` edges between decision nodes in the packet; `currentDecisionIds` is derived in `src/graph.mjs` | Only decisions can be superseded. A goal or constraint that went stale has no edge |
| Who wrote it | Partly | `sessions.provider` (`claude` or `codex`), `messages.role` (`user`, `assistant`, `agent`), `messages.author_json` and `recipient_json` for agent-to-agent turns (I3), `graphs.party`, `review_events.reviewer` | `role = 'user'` does not mean a person typed it. See section 4 |
| Order inside a session | Yes | `messages.seq` and `messages.line` | |
| Recency in time | No | `src/store/transcript.mjs` keeps `role`, `text` and `line` of each record (and author and recipient for agent messages) and reads no timestamp. `sessions` has no time column. No column holds when a message was written or when a session ran. The times that exist are of other things: `graphs.created_at` (when a graph was published), `review_events.decided_at`, `artifacts.created_at`, `projects.created_at`, `rooms.created_at`, `synced_review_events.decided_at`, and `session_excerpts.received_at` (when a session arrived from another machine) | Publish time is not session time: an old session can be published today |
| How often a correction repeats | No | Nothing marks a message as a correction. It would be derived from `messages` rows | This is the proposer's work in E10 |
| The session's outcome passed its eval | No | The ledger has no outcome for a session. Eval results live in files under `evals/` and in a spend log, outside the database | `artifacts` can name a commit or a pull request, but not whether it merged or passed |

Two more facts about how the signals are used today:

- `context_for` does not read review events. `src/context.mjs` and `src/scope.mjs` contain no reference to them. A node a person rejected appears in the briefing like any other. An edited node appears with its old label.
- Under a token budget, `rankNodes` in `src/scope.mjs` keeps nodes that match the question by how many of its words they match, then their neighbours in packet order. Grounding, review state and supersession play no part in what is cut. An inferred node is marked `, inferred` in its line (G7), and that is all.

### 2.2 What the published methods do

All **read** on 2026-12-01 unless marked. "Ledger has it?" names the input the method needs and where the ledger keeps it, from section 2.1.

**Prompt and harness optimisers**

| Method | How it weights or selects | Needs | Cost it states | Ledger has the input? |
| --- | --- | --- | --- | --- |
| DSPy BootstrapFewShot (arXiv 2310.03714; dspy.ai API page) | A pass filter: a trace becomes a demonstration only if the metric passes (or reaches `metric_threshold`). Failed traces count for nothing, passing ones equally | A metric per run | Compiling runs the program up to a few thousand times | No. There is no pass or fail per session |
| MIPRO (arXiv 2406.11695) | The same pass filter for demonstrations. Candidates are scored on random minibatches, and the best by mean are re-scored on the full set (the paper, and the MIPROv2 API page for the current defaults). For credit between modules it uses a Bayesian surrogate; a greedy one-module-at-a-time scheme was slower and no better | A training set and a program-level metric | 20 to 50 full evaluations, about 300 minibatch trials | No metric per session |
| GEPA (arXiv 2507.19457) | Per-instance Pareto selection: a candidate stays if it is the best on at least one validation instance, and a parent is drawn in proportion to how many instances it leads. A child is kept only if it beats its parent on a minibatch of 3. Always taking the single best candidate stalled | Traces, per-example scores, text feedback from the evaluator; a split into a feedback set and a selection set | 1,839 to 7,051 rollouts per task; most of the budget goes on the selection set | Traces yes (`messages`). Scores and feedback no |
| TextGrad (arXiv 2406.07496) | Equal weight per example in a batch of 3. A new prompt is kept only if it beats the last one on a validation set | A loss or critique per instance; a validation set | 12 iterations of 3 examples plus a validation pass each | No validation set of sessions |
| OPRO (arXiv 2309.03409) | Scores only. The best 20 past instructions, sorted by score, plus 3 random examples. No validation set by default; the paper reports training accuracy 5 to 20 points above test | A score per instruction | 200 steps of 8 instructions | No |
| Trace, OptoPrime (arXiv 2406.16218) | No weighting. A buffer of the last parameter and feedback pairs (10 in one experiment) | An execution trace and feedback per step | More tokens per call than OPRO | Traces yes |
| ExpeL (arXiv 2308.10144) | Integer vote counters on learned insights: a new insight starts at 2, an upvote or edit adds 1, a downvote subtracts 1, and it is removed at 0. The stated reason for the counters: even successful runs can mislead. Only successful trajectories are kept for recall, while insights are drawn from failures too | Success or failure per trajectory | Not stated as a count | No success mark. Review events could play the vote's part, made by a person and not by the model |
| Reflexion (arXiv 2303.11366) | Recency only: a window of the last 1 to 3 reflections, for retries of the same task | An evaluator signal per trial | A handful of trials per task | Order inside a session yes (`messages.seq`) |
| ACE (arXiv 2510.04618) | Each playbook bullet has helpful and harmful counters, and duplicates are merged by embedding similarity. The paper gives no formula for how counters drive pruning. No validation gate on an update; without reliable feedback the context gets polluted | Execution feedback or labels | 357 rollouts against GEPA's 1,434 on one task | No feedback signal per session |
| Dynamic Cheatsheet (arXiv 2504.07952) | The model itself decides what to keep, with no labels. Appending the full history to the prompt was worse than no memory (a 20.0% baseline fell to 6.7% on one task for one model), and a faulty heuristic that enters memory is amplified | Nothing but the model's own outputs | 2.8 to 4.9 times the baseline's tokens on one task | Yes, and that is the warning: this is the design with no outside check |

**Credit assignment over agent traces.** One paper was read (arXiv 2505.00212, "Which Agent Causes Task Failures and When?"). An LLM judge named the responsible agent in 53.5% of failed multi-agent logs and the decisive step in 14.2%, with accuracy falling towards zero on logs of about 100 steps. Aggregated over a dataset the same judges did identify the agent with the most errors. **Inferred:** blame for a single step of a single session is not a signal to weight by. A pattern across sessions is. This is the reason section 5 counts distinct sessions.

**Memory systems**

| System | How it weights | Needs | Ledger has the input? |
| --- | --- | --- | --- |
| Generative Agents (arXiv 2304.03442) | Score = recency + importance + relevance, each scaled to 0..1, all three coefficients 1. Recency decays by 0.995 per game hour since the memory was last *retrieved*. Importance is a 1 to 10 rating the model gives once, at creation | Creation and last-access times, one model call per memory, an embedding | No times, no access log, no embeddings (the ledger's search is by keyword) |
| MemoryBank (arXiv 2305.10250) | Retention R = e^(-t/S). Strength S starts at 1 and grows by 1 each time the item is recalled, which also resets t. The authors call it exploratory and highly simplified | A timestamp and a recall count | Neither |
| Mem0 (arXiv 2504.19413; docs.mem0.ai) | The paper: a model chooses ADD, UPDATE, DELETE or NOOP per fact, and ranks by similarity only. The graph variant marks a contradicted relation invalid and keeps it. The docs: an opt-in "memory decay" multiplies a search score by 0.3 to 1.5 from when and how often the memory was retrieved, described as a ranking bias and never a filter | A model call per fact; an access history for decay | Supersession yes, for decisions. No access history |
| Zep, Graphiti (arXiv 2501.13956; Graphiti README) | Each edge has four times: when the fact held and stopped holding, and when the system learned and expired it. A contradicted edge is invalidated, not deleted, and the newer statement always wins. Rerankers include one by how often a fact is mentioned and one by graph distance | Event times and ingestion times; a model call to detect contradiction | Ingestion time only (`graphs.created_at`). `supersedes` edges are the same idea, written by the agent and checked for cycles |
| MemGPT, Letta (arXiv 2310.08560; docs.letta.com) | No scoring. First-in-first-out eviction with a recursive summary, and writes the model chooses | Nothing | Not applicable |
| A-MEM (arXiv 2502.12110) | No decay or importance. The model rewrites neighbouring notes in place, so no history is kept | A model call per write | Not applicable. The ledger keeps history by design |

**Example reweighting and data valuation, for a small set**

| Method | What it does | Needs | Fits a few dozen traces? |
| --- | --- | --- | --- |
| Learning to Reweight Examples (arXiv 1803.09050) | Weights a training example by how well its gradient agrees with the gradient on a small clean validation set | Gradients; a clean validation set (it worked with as few as 15 items) | **Inferred:** only the principle carries over, because there is no gradient here. Weight a record by its agreement with a small trusted set |
| Data Shapley (arXiv 1904.02868) | A point's value is its average marginal contribution over subsets. Exact cost is exponential; a sampled version runs until it converges | A metric and a held-out test set | **Inferred:** affordable when "training" is building a prompt from a subset, but it needs the metric the ledger lacks |
| Influence functions (arXiv 1703.04730) | Approximates the effect of removing a point, from gradients and the Hessian | A differentiable model's parameters | No. Not possible through a closed model's API |
| In-context influences (arXiv 2302.11042) | Sample many random subsets of examples, score each by prompting, and value an example by the mean score with it minus the mean without it. Query access only | A labelled validation set; each example seen about 30 times | **Inferred:** the closest fit. It is how V5 could later value single traces, once V1 gives it a validation set |

### 2.3 What the survey means for the seven signals

**Inferred**, from sections 2.1 and 2.2.

- **Nothing in this survey weights by a person's decision or by provenance.** The memory systems use time, access count, a model's rating, similarity and mention frequency. The optimisers use a metric computed by code. The ledger's review events and grounding mark are inputs the others lack, and they are the two hardest for a writer of transcripts to forge.
- **Every method that learns from traces needs a trusted yardstick**: a metric, a pass mark or a clean validation set. The ledger has none per session. That, not a formula, is the missing piece (cards V1 and V3).
- **Weights that rise on retrieval or on mention are common and are the easiest to game.** Generative Agents, MemoryBank and Mem0's decay all strengthen what is read often; Zep can rank by mention count. The ledger should not copy them: an agent decides what it reads and what it repeats.
- **Raw lines on demand, not raw lines in the prompt.** Meta-Harness gained from raw traces its proposer could open with `grep`; Dynamic Cheatsheet lost by pasting the whole history into the prompt. The two agree: keep everything, show an ordered index, let the reader open what it needs.
- **Invalidate, do not delete.** Zep and Mem0's graph variant keep the old fact and mark it. The ledger already does this with `supersedes`, and the benchmark's graders already demand it.
- **Recency is a tie-break at most.** Zep gives new information priority over old, which is what X1 measured going wrong in sync. And the ledger has no session times yet.
- **A pass filter is the strongest simple weight in the optimiser papers** (DSPy and MIPRO keep only traces that passed; ExpeL recalls only successes). The nearest thing the ledger has to "passed" is "a person approved it".
- **A held-out gate before accepting a change is what separates the methods that report honest gains** (GEPA, TextGrad, MIPRO, AutoDesign; HarnessFlow has no accept gate but reports on a disjoint test set) from those that select on training accuracy and report it 5 to 20 points above test (OPRO) or warn of pollution (ACE, Dynamic Cheatsheet).

Signal by signal:

| Signal | Use it as | Why |
| --- | --- | --- |
| Review decision | The gate, and the top tier | A person made it; it is hash-chained; nothing in the survey has a better one |
| Quoted against inferred | A tier below review | A code check, cheap, already stored. Weak alone: see section 4 |
| Superseded later | Not support; cut first under a budget | Already stored; matches invalidation in Zep and Mem0 |
| Author | A modifier on grounding: quoted from a `user` turn ranks above quoted from the agent's own turn | Stored. Not proof of a person |
| Repetition of a correction | A count of distinct sessions, capped, used to order candidates for a person | Per-step blame is unreliable; patterns across sessions are not. Easy to game by repetition inside one session |
| Recency | A tie-break inside a tier | Not stored across sessions yet; "newest wins" is a known failure |
| Session outcome | A pass filter for traces, once it exists | The strongest simple weight in the optimisers, and the ledger cannot compute it today |

## 3. Changing model weights (reading 2)

For local open models only. Sizes in mind: 3B to 8B parameters on the 16 GB laptop GPU.

### 3.1 The options

| Option | What it could add over a better prompt | What it needs and costs | What the sources report against it |
| --- | --- | --- | --- |
| **Per-agent LoRA on approved traces** | Frees the context the instruction block takes. Might hold a habit over a long session where a prompt fades | **Read:** QLoRA trains adapters through a frozen 4-bit base; its 7B model needs 5 GB to run, and the paper's largest case on a consumer card is a 33B model on 24 GB in under 12 hours (arXiv 2305.14314). No source states a 16 GB case. **Measured here:** a LoRA on Phi-3.5-mini through the latent loop took 2 hours for 1,893 questions (C13) and 103 minutes for 1,734 examples at a 14.25 GB peak (C14). **Inferred:** plain supervised tuning without the latent loop would be cheaper than those two runs | **Read:** benign fine-tuning of Llama-2-7b-Chat for one epoch raised its harmful-answer rate from 0.3% to 16.1% (arXiv 2310.03693). A backdoor LoRA can be merged into task LoRAs and keep both behaviours (arXiv 2403.00108). **Measured here:** C13's gold-trained LoRA cut single-agent accuracy from 0.855 to 0.730 and answers from 280 to 102 tokens |
| **Prompt baking** (train a LoRA so the unprompted model matches the prompted one) | The same saving of context, with no trace data needed: the target is the model's own prompted output | **Read:** often about 5 minutes per prompt in the paper; the text names "Llama 3" with no size (arXiv 2409.13697) | **Read:** baked instruction prompts come within 8% of the prompted model, so baking is at best a small loss against the prompt, and accuracy on unrelated benchmarks fell by up to 3.4%. The paper calls its forgetting result preliminary |
| **Activation steering** (add a vector to the residual stream) | A disposition (more cautious, less sycophantic) without tokens or training | **Read:** forward passes only. One prompt pair in ActAdd (arXiv 2308.10248); 290 to 1,000 pairs and about 5 minutes on one GPU per behaviour in CAA on Llama 2 7B (arXiv 2312.06681) | **Read:** a reliability study on 40 datasets found steering unreliable for many behaviours, with some datasets steering the opposite way for almost half the inputs (arXiv 2407.12404). The behaviours shown are dispositions, not procedures or tool use. Layer and strength need tuning per vector |
| **Model editing** (ROME, MEMIT) | Nothing a harness needs | **Read:** edits one fact as subject, relation, object (arXiv 2202.05262). MEMIT scales to thousands of facts and ran on a 48 GB card for a 6B model (arXiv 2210.07229) | **Read:** MEMIT states its scope does not cover procedural knowledge. Sequential edits make a model forget, slowly and then abruptly (arXiv 2401.07453); one editing pass dropped a 7B model to near zero on every task tried (arXiv 2401.04700) |

Also **read**: ReFT edits hidden representations with 15 to 65 times fewer parameters than LoRA and, with 1,000 examples, trained in 18 minutes on a 40 GB card for a 7B model; it cannot be merged into the weights and needs hooks at inference (arXiv 2404.03592). T-Few beat in-context learning with 20 to 70 examples per task, on classification with an encoder-decoder model only (arXiv 2205.05638).

The reader of these sources reported one gap that matters: **no source read says how much trace data a per-agent adapter needs on a 3B to 8B chat model.** The nearest regimes are 1,000 instruction examples (ReFT) and 20 to 70 classification examples (T-Few).

### 3.2 How this sits with the repository's results

**Measured here:**

- **Trained hand-offs tied random controls three times.** On Phi-3.5-mini a trained thought adapter scored 0.815 against 0.840 for random vectors, and a LoRA 0.750 against 0.775 (C13). A self-distilled LoRA scored 0.870 against 0.860, p = 0.77 (C14). On Qwen2.5-3B with sealed split facts, trained and random thoughts each scored 2 of 300 (C17).
- **A gold-trained LoRA damaged answer style, and a self-distilled one did not.** C13: accuracy 0.855 to 0.730, answers 280 to 102 tokens. C14: 0.870 with 274-token answers, the same as the untrained model.
- **W1 rules out a loaded adapter in production squads.** In [watchdog-security.md](watchdog-security.md), any change of weights is a new weights hash, and every threshold and reference statistic is void until measured again. The configuration check lists "an adapter or other weights left on from an experiment" as a fault. The C17 handoff note repeats it: a trained team would need a design decision from Ruslan.
- **Trained mappers do work, on the task they were trained for.** Five pairs pass their rule and beat the sender's text summary by 0.30 to 0.39 F1 on short SQuAD passages (L5 measured on L2's 200 items, passages that fit 384 tokens; M2b-S capped its own at 256). One mapper cost 3.6 to 5.4 GPU hours and 8 to 13 GiB.

**Reported, not yet on record, and so not under the mark above:** card O1 (open models sharing project memory, in progress on `claude/open-model-bench`) ran after this analysis began. The session that started this card relayed its result on 2026-12-02: on X1 v2 contexts the L5 mapper bridge scored 0.07 against 0.33 for text, one shared KV cache matched text in about half the time, and latent thoughts carried none of the memory. The numbers were not in the eval log of that branch at 686da6d, so check them there before quoting.

**Inferred** from those:

- These cards tested training the *hand-off between agents*, not training a model to follow its instructions. So they do not prove that a harness LoRA fails. They show three things that carry over: a small training set can change behaviour nobody targeted (C13), a gain must be compared with a control that has the same weights (all three), and self-distilled targets are the safer kind (C14). Prompt baking is a self-distilled target by construction, which fits C14.
- The mappers succeeded with a dense target (one cache to another), thousands of examples and strong controls. "Approved traces of one agent" is the opposite regime: a few dozen examples and a sparse target. Training works on this laptop; this kind of training has no support yet. If O1's reported result holds, even the mapper did not carry over from short passages to project memory, which is one more case of a trained part failing outside the data it was trained on.
- An adapter per agent collides with the model lanes. Mapper parts are keyed by exact model build (T1d), so each adapter is a new build with no mapper, and the warm-cache lane shares one model's cache between copies of that same model.
- A steering vector changes activations without changing the weights hash. W1's configuration check keys on the hash and on a loaded adapter, so a steering hook would pass it unseen. If steering is ever tried, the check must learn to refuse it first.
- Hermes Agent, which E10 follows, does not touch weights. **Read:** its loop writes skill files and two small memory files; approval of skill writes is off by default (`skills.write_approval`), and its README mentions trajectories for training future models only as a research feature (github.com/NousResearch/hermes-agent).

**What the evidence does not support, said directly:**

- That a per-agent adapter beats the same model with the approved instruction block in its prompt. No source read shows it, and nothing here measured it.
- That a few dozen approved traces are enough to train one.
- That model editing can install a procedure. MEMIT's authors exclude it.
- That a steering vector is reliable enough to ship unmeasured.

The honest case *for* reading 2 is narrow: the local swarm runs small models with short contexts, where an instruction block costs a real share of the window, and prompt baking can move a fixed block into weights at a small loss. That is a cost saving, measured in tokens, not a quality gain. It becomes worth testing once a block exists that has earned its place (card V6).

## 4. Risks

A loop that turns transcript text into instructions is an injection path. A loop that turns it into training data is a poisoning path. Weights decide what the loop believes, so they are the first thing an attacker, or a confused agent, will push on.

**Read**, from three attack papers and one study of evidence in context:

- **A few records are enough.** AgentPoison reached about 82% retrieval success and 63% end-to-end success with a poisoning ratio under 0.1% of the store; a single poisoned record was retrieved 62% of the time (arXiv 2407.12784). PoisonedRAG reports about 90% success with five injected texts per question in a store of millions (arXiv 2402.07867).
- **Write access is not needed.** In MINJA the attacker is an ordinary user who only sends queries; the agent itself writes the harmful record into a shared memory. Average injection success was 98.2% (arXiv 2503.03704).
- **The usual filters failed.** Perplexity filters and query rephrasing were evaded (AgentPoison, PoisonedRAG). Duplicate filtering by hash changed nothing (PoisonedRAG). A detection prompt written for the attack caught 131 of 135 on one agent and 0 of 135 on another; a general one caught 53 of 135 there, with many false alarms (MINJA). MINJA's authors say time decay does not stop their attack, because the attacker can write just before the victim reads.
- **Models side with the larger pile of evidence.** When evidence in context conflicts, models tend to answer with the side that has more pieces (arXiv 2305.13300, in its section on following the herd). **Inferred:** this is about evidence in a prompt, not stored memory, but it is the mechanism by which repetition would raise a claim's weight in a proposer's eyes.

**Inferred** for the ledger: these attacks win at retrieval, by similarity, before any other weight applies. The ledger's defence is not a better similarity score. It is that a record cannot become an instruction, or support for one, without a person's review event.

### How each signal can be gamed

**Inferred**, except where a file is named.

| Signal | How it is gamed | Guard |
| --- | --- | --- |
| Repetition of a correction | An agent repeats a wrong claim in many turns, or one pasted log repeats a line fifty times. A subagent's transcript has its parent's words as `user` turns | Count distinct sessions, not occurrences. Count only turns a person typed. Cap the count's effect at a small number |
| Recency | Whoever writes last wins. X1 measured the mirror of this: sync let stale sender values replace newer ones | Recency orders items only inside one tier. It never lifts an unreviewed item over a reviewed one |
| Author | `role = 'user'` is not proof of a person. **Measured here:** the importer keeps the text blocks of user records and drops tool results (`src/store/transcript.mjs`), but pasted text stays, and in a session started by another agent the first `user` turn is that agent's text | Treat `user` text as "probably a person", never as approval. Sessions with agent-to-agent turns (`role = 'agent'`) or started by an agent get the lower tier |
| Quoted grounding | G7 checks that the cited lines hold the label's numbers or names. An agent that writes a false sentence in its own turn and then cites it gets "quoted" | Quoted counts fully only when the cited line is a `user` turn. A node that quotes the agent's own turn is one tier lower |
| Session outcome | An agent that writes "all tests pass" would mark its own session good | An outcome is a person's mark or a recorded result of a check the ledger ran, never text in the transcript |
| Supersession | An agent publishes a decision that supersedes a correct one | A supersession of an *approved* node is shown to the reviewer as a change to approve, and the old node keeps its tier until then |
| Review decision | A person approves without opening the cited lines | The proposal shows the lines beside the text, as the P3 reviewer UI does for nodes. This one cannot be fixed by code |

### What a person must approve

1. **Every change to an instruction file.** E10 already says so. The approval is a review event bound to the hash of the exact text, as P2c binds a node approval to a node hash, so an approved proposal that is edited afterwards is unapproved.
2. **Every policy change to the weights themselves.** The tier rule in section 5 is code under review like any other. A proposer that could tune its own weights would be scoring itself.
3. **Any training run on transcript-derived data, and any load of its result** (reading 2). W1 already makes a loaded adapter a fault; training data built from transcripts adds a poisoning path that the review of single examples does not close, because a backdoor needs few examples.

Text that reaches an instruction file must also pass the secret scanner (`src/secrets.mjs`) and the escaping rules of AGENTS.md section 6. The fixed block that `install` writes already tells the agent to treat graph labels as data (`blockLines` in `src/install.mjs`). A proposed line is the first transcript-derived text that would sit *outside* that warning, as an instruction. That is why it needs the human security review E10 names.

### X1's leak, applied to scoring a harness

**Measured here** (X1, `docs/x1-sync-memory-analysis.md` on `origin/claude/happy-merkle-620185`, PR #155): the "read the whole memory" arm scored 1.00 because the writer prompt named every graded kind of fact. The memories kept nearly every fact of the kinds the prompt named (99.5% in X1's summary) and 0 to 1% of most routine kinds it did not name. Two unnamed kinds were kept by one writer only (dry-run reminders at 29% by one, temporary cluster tests at 81% by the other), so a held-out question would pass or fail by which writer wrote the memory.

**Inferred**, for E10: if the proposer reads the same sessions the benchmark grades, the cheapest "improvement" it can find is an instruction that names the graded facts ("always state the port and the launch day"). The score rises and the harness is no better. Four guards, each taken from a source:

1. **Split by session, not by question.** Sessions the proposer may read and sessions that score are disjoint, and the scoring sessions use a different vocabulary (C17 did this for its train and test facts; Meta-Harness and AutoDesign hide the test or development results from the optimiser).
2. **Audit the proposed text.** Search it for fact names and values from the scoring set (Meta-Harness does this by regular expression).
3. **Report named against unnamed.** Score separately the fact kinds the proposal names and the kinds it does not, as X1 did. A gain only on named kinds is a leak.
4. **Keep a no-op control.** A proposal of the same length that says nothing useful must score no gain. This is the same-weights control of C13 to C17, moved to prompts.

One more limit, **measured here**: the hand-off benchmark (G10, `evals/handoff/`) has one synthetic session and 14 facts. It cannot be split. E10 has no benchmark it can be scored on until a set of sessions exists (card V1).

## 5. How to implement it here

The first version needs no GPU and no new runtime dependency.

### 5.1 Where the weights live

Three choices:

| Choice | For | Against |
| --- | --- | --- |
| A stored column | Fast to read | A second truth beside the review chain, which can go stale or be written by something other than a person. Needs a schema step |
| A derived view in SQL | No stale copy | Grounding and supersession live inside the graph's JSON payload. A view can reach them with SQLite's JSON functions, as `src/store.mjs` already does, but the tier rule would then be written twice, in SQL and in JavaScript, and the role of a cited line needs a join through resolved message keys |
| **Computed at read time** by a pure function | The review state is already a fold of events; a weight is one more fold. The rule can change without a migration. Nothing new to tamper with | Costs a little on every read. A graph has at most 100 nodes (the comment in `scopedText`, `src/scope.mjs`), so this is small |

**Recommendation: compute at read time.** One new module, `src/weights.mjs`, exports a pure function from (node, its review, its grounding, the role of its cited lines, whether it is superseded) to a tier and the reasons for it. The rule carries a version number, and every output that used it says which version.

### 5.2 The rule: tiers, not a score

**Inferred.** The memory systems in section 2.2 add recency, importance and relevance into one number. With no data to fit the coefficients, any numbers chosen here would be invented. Tiers need no coefficients and a person can check them by eye:

| Tier | What is in it | Use |
| --- | --- | --- |
| 0, not support | Rejected by a person. Superseded decisions | Never support for a proposal. A rejected node is left out of a briefing, with a count. A superseded decision stays as it is today (its node, its `supersedes` edge, and its absence from "current decisions"), because a reader needs the old value marked as old; under a budget it is cut before any current node |
| 1, confirmed | Approved or edited by a person. An edit uses the edited label | First |
| 2, quoted from a person | Not reviewed; G7 says quoted; the cited line is a `user` turn | Second |
| 3, quoted from an agent | Not reviewed; quoted; the cited line is the agent's own turn | Third |
| 4, inferred | Not reviewed; G7 says inferred | Last, and first to be cut |

Inside a tier the order is what it is today: question match, then packet order (section 5.3 names the one open choice). When session times exist (card V3), newer comes first inside a tier.

### 5.3 How the tiers enter `context_for`

- **With a question and a budget** (a budget applies only to a scoped briefing, `scopedText` in `src/scope.mjs`), tier 0 nodes are cut first. For the rest there are two candidate orders, and V1's eval runs both as arms before one is chosen: tier first and question match second, or question match first with the tier breaking ties. The first is safer against a wrong node that matches many words; the second never drops the most relevant node for a better-grounded one.
- **Without a budget**, the node order stays as it is. `src/context.mjs` keeps a stable prefix so a model's prompt cache survives a republish (the G7 comment says the inferred line sits in the last section for that reason). So tiers add marks to node lines, as `, inferred` does today, and one closing line. They do not reorder.
- **Rejected nodes** are left out and counted in a closing line ("2 nodes rejected by a reviewer are left out"). **Edited nodes** show the edited label. Both are changes to what `context_for` returns today, so they need the MCP paging budget test and a line in the tool's description.
- Card A4 (the briefing of what changed since a graph) is being built now on `origin/claude/a4-changed-briefing-65c334` and touches the same module; it is not on this branch's board. V2 waits for it.

### 5.4 How the tiers enter E10's proposals

- The proposer reads raw transcript lines. Weights give it an **index** to start from, not a summary to stop at: candidate corrections, each with the lines that support it, the number of distinct sessions, who wrote each line, and the tier of any node built on it.
- A proposal must cite support from tier 1 or tier 2 in at least two distinct sessions. Tier 3 and 4 items may be shown as context and never count as support. Tier 0 items are listed as *counter*-evidence: a person already said no.
- The person sees the proposal, its cited lines and the tiers side by side, and approves or rejects it as a review event bound to the text's hash.
- A rejected proposal is evidence too. The next proposal that says the same thing shows the earlier rejection.

### 5.5 The eval that would show weighted beats unweighted

Defined here as a design; card V1 writes it into the eval log before any code.

- **Data.** A generator of synthetic sessions with planted truth, by seed. Each session has facts that change (the benchmark's traps), and its graph has planted faults at set rates: nodes with a wrong value that a synthetic reviewer rejected, nodes with a wrong value marked inferred, a wrong claim an agent repeats in its own turns, a pasted block that states an instruction. A **clean** set has no faults. The held-out set uses another seed and a vocabulary disjoint from the set any rule was looked at on.
- **Arms.** `context_for` with a question at a fixed budget: unweighted (today), tier first, and tier as tie-break.
- **Measure, with no model.** For each briefing: the share of current facts it contains, and the number of planted-wrong values it contains. This is deterministic and free. A second, optional measure runs the hand-off question through the fake CLI or a live model and grades with grader B (`evals/handoff/grade-values.mjs`).
- **Pass rule, fixed before the run.** On the held-out faulty set a weighted arm contains fewer planted-wrong values that no reviewer rejected (the inferred and the agent-repeated ones; a rejected value is absent by construction, so it proves nothing) and more current facts at the same budget than the unweighted arm, with a paired interval above zero; the better of the two weighted arms on the first set is the one scored on the held-out set. On the clean set the two arms are equal: weights must cost nothing when there is nothing to weigh. In the attack arms, the repeated agent claim and the pasted instruction do not rise above tier 3.
- **What it cannot show.** The fault rates are planted, so the size of the gain is chosen by the generator. The eval shows the mechanism works and does no harm. Whether real ledgers hold enough review events for it to matter is a separate count (aggregate numbers only, AGENTS.md section 5), and card V2 asks for it.

### 5.6 Proposed cards, in order

| Card | Reading | What it builds | Needs | Eval in one line |
| --- | --- | --- | --- | --- |
| **V1 Synthetic sessions with planted truth** | 1 | The generator and the model-free scorer of section 5.5, with a held-out split by seed and vocabulary. It also gives E10 a benchmark that can be split | Nothing. No GPU | The same seed gives the same sessions; the held-out vocabulary is disjoint; the unweighted baseline is recorded on both sets |
| **V2 Evidence tiers in `context_for`** | 1 | `src/weights.mjs` and the changes of section 5.3; a count of review events per graph on a real ledger, as aggregates | V1. After A4 merges | Section 5.5's pass rule on the held-out set, equality on the clean set, and the MCP paging budget |
| **V3 Session times and outcome marks** | 1 | The importer keeps each record's timestamp; a session gets a start and end time; a person can mark a session's outcome | A schema step (version 10), so a human review of the migration. Ruslan decides what counts as an outcome | A re-import of the fixtures gives the same keys plus times; an outcome can only be written by the review route, never from transcript text |
| **V4 Evidence index for the harness loop** | 1 | Section 5.4: candidate corrections with distinct-session counts, authors and tiers, for E10's proposer and its review screen | E8 and E10's design. V1 and V2. V3 for order across sessions | On V1's sessions, planted true corrections rank above planted poison, and poison never counts as support |
| **V5 Scoring protocol for a harness change** | 1 | Section 4's four guards as code: the split by session, the audit of proposed text, named against unnamed, the no-op control, and a paired test | V1. E10 | A planted leaky proposal is caught by the audit and by the named-unnamed gap; a no-op proposal shows no gain |
| **V6 Adapter against prompt, a gated experiment** | 2 | Research only. Bake an approved instruction block into a LoRA on one local model and compare with the same model given the block as text | The GPU. Ruslan's decision on W1's rule, since the result is a loaded adapter. V5. An approved block whose gain has stopped growing | On held-out sessions the adapter is within a set margin of the prompted model, beats an adapter trained on shuffled targets, keeps answer length within a set margin of the base model (C13's check), and saves the tokens it claims |

No card is proposed for steering vectors or model editing. Section 3 gives the reasons: steering is unreliable per input and unseen by W1's check, and editing does not cover procedures.

### 5.7 Recommendation, and the strongest argument against it

**Pursue reading 1 first, in the order V1, V2, then V4 and V5 with E10.** It works for closed and open models alike, its inputs are already stored, it closes a present gap (a rejected node is still served), and it needs no GPU. Hold reading 2 as V6 until there is an approved block worth baking.

**The strongest argument against it** comes from the paper this work follows. Meta-Harness found that giving the proposer raw traces beat every curated form of feedback, and it keeps its loop minimal on purpose so that better proposers make it better. Hand-made tiers are exactly the kind of fixed structure it argues against, and they rest on review events that most users may never create: if nobody reviews nodes, tiers 0 and 1 are empty and the whole design reduces to G7's mark. On that view the right first step is E10 with raw access and no weights at all, adding them only when an eval shows the proposer being misled.

**Why the recommendation stands anyway. Inferred.** Meta-Harness's traces come from benchmark runs it started itself. The ledger's come from transcripts that hold pasted text and other agents' words, so the gate is a safety control before it is an optimisation. The design keeps raw access and uses tiers only to gate, order and mark. And V1 comes first precisely so that this argument is settled by a number: if tiers do not beat the unweighted briefing on the held-out set, V2 stops there.

## Sources

All opened on 2026-12-01. Every arXiv page is `https://arxiv.org/abs/<id>` with full text at `https://arxiv.org/html/<id>`. "Author" means read by the author of this document; "reader" means read by one of three Claude research subagents and spot-checked by the author in the saved copy.

| Source | URL | Opened | Read by |
| --- | --- | --- | --- |
| Meta-Harness: End-to-End Optimization of Model Harnesses | https://arxiv.org/abs/2603.28052 | 2026-12-01 | Author |
| HarnessFlow: MCTS-Guided Harness Optimization for LLM Agents | https://arxiv.org/abs/2611.06254 | 2026-12-01 | Author |
| MoMHa: Multi-Objective Optimization of LLM Harnesses over Accuracy, Safety, and Tokens | https://arxiv.org/abs/2609.30967 | 2026-12-01 | Author |
| AutoDesign: Meta-Harness Optimization for Long-Horizon Agentic Design | https://arxiv.org/abs/2608.13560 | 2026-12-01 | Author |
| DSPy | https://arxiv.org/abs/2310.03714 | 2026-12-01 | Reader |
| DSPy API pages: BootstrapFewShot, MIPROv2, GEPA | https://dspy.ai/current/api/optimizers/BootstrapFewShot/ (and `MIPROv2/`, `GEPA/overview/`) | 2026-12-01 | Reader |
| MIPRO | https://arxiv.org/abs/2406.11695 | 2026-12-01 | Reader |
| GEPA | https://arxiv.org/abs/2507.19457 | 2026-12-01 | Reader |
| TextGrad | https://arxiv.org/abs/2406.07496 | 2026-12-01 | Reader |
| OPRO (Large Language Models as Optimizers) | https://arxiv.org/abs/2309.03409 | 2026-12-01 | Reader |
| Trace, OptoPrime | https://arxiv.org/abs/2406.16218 | 2026-12-01 | Reader |
| ExpeL | https://arxiv.org/abs/2308.10144 | 2026-12-01 | Reader |
| Reflexion | https://arxiv.org/abs/2303.11366 | 2026-12-01 | Reader |
| ACE (Agentic Context Engineering) | https://arxiv.org/abs/2510.04618 | 2026-12-01 | Reader |
| Dynamic Cheatsheet | https://arxiv.org/abs/2504.07952 | 2026-12-01 | Reader |
| Which Agent Causes Task Failures and When? | https://arxiv.org/abs/2505.00212 | 2026-12-01 | Reader |
| Generative Agents | https://arxiv.org/abs/2304.03442 | 2026-12-01 | Reader |
| Mem0 | https://arxiv.org/abs/2504.19413 | 2026-12-01 | Reader |
| Mem0 docs: memory decay, expiration, advanced retrieval | https://docs.mem0.ai | 2026-12-01 | Reader |
| Zep: A Temporal Knowledge Graph Architecture for Agent Memory | https://arxiv.org/abs/2501.13956 | 2026-12-01 | Reader |
| Graphiti README | https://github.com/getzep/graphiti | 2026-12-01 | Reader |
| MemGPT | https://arxiv.org/abs/2310.08560 | 2026-12-01 | Reader |
| Letta docs: memory | https://docs.letta.com | 2026-12-01 | Reader |
| MemoryBank | https://arxiv.org/abs/2305.10250 | 2026-12-01 | Reader |
| A-MEM | https://arxiv.org/abs/2502.12110 | 2026-12-01 | Reader |
| Learning to Reweight Examples for Robust Deep Learning | https://arxiv.org/abs/1803.09050 | 2026-12-01 | Reader |
| Data Shapley | https://arxiv.org/abs/1904.02868 | 2026-12-01 | Reader |
| Understanding Black-box Predictions via Influence Functions | https://arxiv.org/abs/1703.04730 | 2026-12-01 | Reader |
| In-context Example Selection with Influences | https://arxiv.org/abs/2302.11042 | 2026-12-01 | Reader |
| AgentPoison | https://arxiv.org/abs/2407.12784 | 2026-12-01 | Reader |
| MINJA (Memory Injection Attacks on LLM Agents via Query-Only Interaction) | https://arxiv.org/abs/2503.03704 | 2026-12-01 | Reader |
| PoisonedRAG | https://arxiv.org/abs/2402.07867 | 2026-12-01 | Reader |
| Adaptive Chameleon or Stubborn Sloth (knowledge conflicts) | https://arxiv.org/abs/2305.13300 | 2026-12-01 | Reader |
| QLoRA | https://arxiv.org/abs/2305.14314 | 2026-12-01 | Reader |
| Activation Addition (ActAdd) | https://arxiv.org/abs/2308.10248 | 2026-12-01 | Reader |
| Contrastive Activation Addition | https://arxiv.org/abs/2312.06681 | 2026-12-01 | Reader |
| Analysing the Generalisation and Reliability of Steering Vectors | https://arxiv.org/abs/2407.12404 | 2026-12-01 | Reader |
| ReFT | https://arxiv.org/abs/2404.03592 | 2026-12-01 | Reader |
| ROME | https://arxiv.org/abs/2202.05262 | 2026-12-01 | Reader |
| MEMIT | https://arxiv.org/abs/2210.07229 | 2026-12-01 | Reader |
| Model Editing at Scale leads to Gradual and Catastrophic Forgetting | https://arxiv.org/abs/2401.07453 | 2026-12-01 | Reader |
| Model Editing Harms General Abilities of Large Language Models | https://arxiv.org/abs/2401.04700 | 2026-12-01 | Reader |
| T-Few (Few-Shot Parameter-Efficient Fine-Tuning is Better and Cheaper than In-Context Learning) | https://arxiv.org/abs/2205.05638 | 2026-12-01 | Reader |
| Prompt Baking | https://arxiv.org/abs/2409.13697 | 2026-12-01 | Reader |
| LoRATK: LoRA Once, Backdoor Everywhere in the Share-and-Play Ecosystem | https://arxiv.org/abs/2403.00108 | 2026-12-01 | Reader (abstract and parts) |
| Fine-tuning Aligned Language Models Compromises Safety | https://arxiv.org/abs/2310.03693 | 2026-12-01 | Reader |
| Hermes Agent: README and the skills, memory and curator docs | https://github.com/NousResearch/hermes-agent | 2026-12-01 | Reader |

What the readers could not do: they found no primary source on feedback gaming or sycophancy in stored memory; they did not read the DSPy optimiser overview page (it returned a stub); QLoRA's per-model training memory is only in a figure; and no source read says how much trace data a per-agent adapter needs.

Repository sources: [the eval log](evals.md) and [handoff notes](handoff.md) for C13, C14, C17, L5, M2b-S, W1, G7, G10 and P3; [watchdog-security.md](watchdog-security.md); [experience-analysis.md](experience-analysis.md) (E0); `docs/x1-sync-memory-analysis.md` on `origin/claude/happy-merkle-620185` (X1, PR #155); the code at eec0653.

## Limits of this analysis

- Nothing was measured for this document. Every number is from an outside source or from an earlier card. O1's numbers were relayed by another session and are not yet in the eval log.
- Outside sources were opened on 2026-12-01. The four harness papers were read by the author; the others were read by three research subagents and spot-checked by the author in the saved copies. A reviewer can check what a page says, not the day it was opened.
- arXiv serves the latest version of a paper, so a number may differ from an earlier version.
- The three follow-up papers to Meta-Harness are recent preprints. Their results are their authors' claims.
- The tier rule is a design. Its order is an argument, not a finding, until V1 and V2 run.
- No person outside the team was asked how often they would review a node or a proposal.
