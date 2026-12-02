# Matching, merging and reading two agents' structured memories: research report

*Generated: 2026-11-30 | Sources: about 40 primary sources (papers, official docs, source code) | Confidence: Medium. Mechanisms are well documented; many headline numbers are self-reported and some come from vendors.*

**Method note.** Firecrawl was unavailable (the keyless tier refused requests), so this report uses the built-in web search and fetch tools. Most claims come from arXiv HTML pages, official docs or raw source files on GitHub. Where I could read only an abstract, I say so. Vendor-written papers and blogs are flagged.

## Executive summary

1. The mature recipe for entity and schema matching is a **cascade**. Cheap deterministic blocking and exact rules come first. Embedding retrieval produces top-k candidates. A verifier (rules or an LLM) handles only the uncertain middle band. A **one-to-one cardinality filter** comes last. Nobody publishes a principled way to pick the cut-offs: LLMs4OM uses 0.7 and 0.9 without saying why, and Cognee's own guide drops its 0.85 default to 0.6 to make one example work. The classic answer is the Fellegi-Sunter **two-threshold band**, tuned on held-out data, never on the eval set.
2. Using **values, not just names** helps. Magneto embeds column names together with about 10 sampled values. Peeters et al. found that LLM matchers did better *without* attribute names, which means the values carry the signal.
3. The agent-memory systems that handle updates best **do not delete**. Zep/Graphiti sets `invalid_at` and `expired_at` on contradicted edges. Mem0's graph variant marks relationships invalid. Mem0's newest extraction prompt (V3) is **ADD-only with links to related memories**. Wikidata deprecates rather than deletes. Automerge keeps every losing concurrent value. Base Mem0's DELETE is the outlier, and Memory-R1 shows it causing wrong DELETE+ADD sequences.
4. Graphiti's real code is the closest public analogue to our sync. Exact normalized name, then MinHash or Jaccard of at least 0.9 (gated against short or low-entropy names), then cosine of at least 0.6 for candidates, then an LLM only for the rest. Fact deduplication is **restricted to edges between the same entity pair**. Its prompt says facts differing in numbers, dates or qualifiers are never duplicates, and a contradiction needs explicit evidence, not just recency.
5. Benchmarks show that **conflict resolution and multi-hop updates are the weakest abilities everywhere**. On MemoryAgentBench FactConsolidation multi-hop, every system scores 7% or less. Top-k retrieval structurally undercounts on list and count questions (AGGBench, GlobalQA). For a memory of about 170 records, **full-context reading or a structured "fetch-all by filter" beats top-k search**. Search improves when records are indexed with extra keys (aliases, facts), which gave +9.4% recall in LongMemEval and cut retrieval failures by 49% with contextual BM25 plus embeddings in Anthropic's tests.
6. Newer work (2026) measures the **write stage directly**: fact recall against a gold list, and forgetting or supersede accuracy. It reports that write errors predict QA failures. Of all the ideas here, this transfers most directly to our duplicate and wrong-overwrite problem.

---

## 1. Entity resolution and schema/ontology matching

### 1.1 Fine-tuned and LLM matchers

- **Ditto** (Li, Li, Suhara, Doan, Tan; arXiv 2004.00584, Apr 2020; VLDB 2021). Treats matching as sequence-pair classification on fine-tuned BERT or RoBERTa. Adds domain-knowledge injection, summarization of long strings, and data augmentation. Up to 29% F1 over the previous state of the art, plus up to 9.8% from the three tricks. Matches the prior state of the art with at most half the labels. https://arxiv.org/abs/2004.00584
- **Entity Matching using LLMs** (Peeters, Steiner, Bizer; arXiv 2310.11244, v4 Oct 2024; EDBT 2025). GPT-4 zero-shot vs fine-tuned Ditto (F1): WDC Products 89.6 vs 84.9, Abt-Buy 95.8 vs 91.3, Walmart-Amazon 89.7 vs 86.4, Amazon-Google 76.4 vs 80.1, DBLP-Scholar 89.8 vs 94.3. Records were serialized as **values only**, because attribute names hurt in early tests. In-context demonstrations helped on some datasets and hurt on others. Handwritten matching rules cut F1 by 1–3%. The authors find "no single best prompt", and LLMs are more robust than PLMs on unseen entity types. Cost is roughly $0.06 to $4.74 per 1,000 pairs depending on the model (my estimate from their per-prompt cost table, Aug 2024 prices). https://arxiv.org/html/2310.11244v4
- **Cost-efficient LLM ER** (Li et al.; arXiv 2401.03426, v2 Sep 2024). Models uncertainty over possible clusterings and sends to the LLM only the matching questions with the best uncertainty reduction per unit cost. This is the closest published version of "verify only the uncertain pairs". https://arxiv.org/abs/2401.03426
- **BatchER** (Fan et al.; arXiv 2312.03987, ICDE 2024). Batches several pairs per prompt and picks demonstrations by covering. Reports 4–7x cost savings over one pair per prompt at similar or better accuracy. https://arxiv.org/abs/2312.03987
- **ComEM: Match, Compare, or Select?** (Wang et al.; arXiv 2405.16884). Asking the LLM to *select* the best match among candidates beats independent yes/no matching, because it uses the other candidates as context. A compound strategy adds about 4% F1 at lower cost. **Relevance to us:** ask the verifier "which of these receiver records, if any, is this sender record?" instead of judging pairs one at a time. https://arxiv.org/abs/2405.16884
- **AnyMatch** (arXiv 2409.04073). A fine-tuned GPT-2 comes within 4.4% of GPT-4-based MatchGPT at far lower cost. A small local model can do the first pass. https://arxiv.org/html/2409.04073v2

### 1.2 Schema and ontology matching with LLMs

- **LLMs4OM** (Babaei Giglou et al.; arXiv 2404.10317, Apr 2024; ESWC 2024). A retriever (TF-IDF, SBERT, SPECTER2 or ada embeddings) returns the top-5 candidates; average recall rises from 82.1% at k=5 to 86.8% at k=20. The LLM answers yes or no, and the yes/no token probabilities give a confidence score. Kept pairs need a "yes" with confidence above 0.7, or retriever similarity above 0.9 (a high-precision bypass). A **cardinality filter** stops many-to-one matches. The thresholds are not justified. It beats the top OAEI 2023 systems on some tracks (DOID-ORDO 89.8 vs 75.5) and loses badly on others (SNOMED-FMA 25.6 vs 78.5). https://arxiv.org/html/2404.10317v2
- **OLaLa** (Hertling and Paulheim; arXiv 2311.03837, Nov 2023). LLaMA-2 plus a BERT retriever for top-k candidates, compared against OAEI 2022. I could not find its threshold values. https://arxiv.org/abs/2311.03837
- **Magneto** (arXiv 2412.08194, v2 Jun 2025). A two-phase design. A small LM retrieves candidates by cosine similarity over columns serialized as **name + inferred type + about 10 priority-sampled values**; the best format repeats the name five times before the values. An LLM reranks the top k=20. On the GDC benchmark, LLM reranking at k=5 raised MRR from 0.731 to 0.780. LLM reranking is about 20–50x slower: 545–589 s vs 11–33 s per GDC table, and over 6,000 s if every candidate is reranked. There is no score threshold or calibration; if the LLM output cannot be parsed, it falls back to embedding scores. https://arxiv.org/html/2412.08194v2
- **Valentine** (Koutras et al.; arXiv 2010.07386; ICDE 2021) is the standard schema-matching test suite. It compares schema-based and instance-based matchers (COMA, Cupid, Similarity Flooding, distribution-based, EmbDI and others) and uses recall at the size of the ground truth. I read only the abstract, so details are from general knowledge. https://arxiv.org/abs/2010.07386

### 1.3 Thresholds and calibration without test leakage

- There is no strong published method for LLM matchers. LLMs4OM and Magneto simply fix the values (0.7/0.9) or skip thresholds and use top-k. Cognee's dedup guide lowers its default threshold from 0.85 to 0.6 so that "NYC" matches "New York City" (https://docs.cognee.ai/guides/memify-entity-deduplication). This shows how threshold choice drifts toward whatever fixes the example in front of you.
- The **Fellegi-Sunter / Splink** tradition uses a match probability with two cut-offs: auto-accept above, auto-reject below, and send the band in between to review. Splink estimates its parameters **without labels** by EM, and its docs recommend thresholding on probability (weight 0 = 0.5, weight 4 is about 0.95). Example tutorials use 0.9 or 0.95 with no justification. Other practitioners set the band by manually inspecting pairs near the cut-off. https://moj-analytical-services.github.io/splink/topic_guides/theory/fellegi_sunter.html
- **Inference (not from one source):** to avoid leakage, tune the two cut-offs on a separate development set of synthetic memory pairs, or on pairs from earlier runs, and freeze them before running the eval checklist. Report how many pairs fall in the uncertain band, because that count is the verifier cost.

### 1.4 What maps to our problem

- "cache size" vs "memory cache in MB" is a schema-matching problem (attribute names). "billing" vs "the invoicing service" is entity resolution. The literature resolves **entities first**, then compares attributes **inside matched entity pairs** (Graphiti does exactly this for facts; see 2.2).
- Value-aware matching: the attribute value, unit and scope are strong evidence. Magneto puts values into the embedding text, and Peeters found values alone beat names plus values.

---

## 2. How agent memory systems de-duplicate and update facts

### 2.1 Mem0 (arXiv 2504.19413, Apr 28 2025; vendor paper)
- **Extraction:** the LLM sees a conversation summary, the last 10 messages and the new message pair, and outputs candidate facts.
- **Update:** for each candidate, retrieve the top **s=10** similar memories by embedding. One LLM tool call then picks **ADD / UPDATE / DELETE / NOOP**; there is no separate classifier. The default update prompt says: same meaning means no change ("likes" vs "loves cheese pizza"); more detail means UPDATE, keeping the same ID; a contradiction means DELETE. IDs come only from the input list. https://raw.githubusercontent.com/mem0ai/mem0/main/mem0/configs/prompts.py
- **Old values:** base Mem0 really deletes, but the OSS code keeps a SQLite `history` table (memory_id, old_memory, new_memory, event, is_deleted, actor_id, timestamps). https://raw.githubusercontent.com/mem0ai/mem0/main/mem0/memory/storage.py. **Mem0g** (the graph variant) matches entities to nodes by a similarity threshold, and an LLM resolver **marks conflicting relationships invalid instead of deleting them**.
- **Newer:** the repo now has an `ADDITIVE_EXTRACTION_PROMPT` ("V3") that is **ADD-only**. It skips facts that are "semantically equivalent ... with no meaningful new context". Changed values become a new memory, linked by `linked_memory_ids` to the old one, and the new memory states both the old and new state. Relative dates are anchored to the observation date. (Same prompts.py file; undated, current main branch.)
- **LoCoMo (vendor-run):** overall J score is Mem0 66.9, Mem0g 68.4, Zep 66.0, LangMem 58.1, A-Mem 48.4, and **full context 72.9**, which is the best result. Multi-hop: Mem0 51.2, Mem0g 47.2. Retrieved context is 1.8k tokens vs 26k for full context. Zep's own team has disputed vendor comparisons like this one, so treat cross-vendor rankings as weak evidence.

### 2.2 Zep / Graphiti (arXiv 2501.13956, Jan 20 2025; vendor paper; plus current source code)
- **Entity resolution (code, `node_operations.py` and `dedup_helpers.py`):**
  1. Identity-property lookup.
  2. Exact match on the normalized name (lowercase, collapse whitespace). One hit resolves; several hits go to the LLM.
  3. Fuzzy match: 3-gram shingles, a 32-permutation MinHash, LSH with 8 bands of 4, and **Jaccard of at least 0.9** to resolve. Names shorter than 6 characters with fewer than 2 tokens, or with character entropy below 1.5, skip fuzzy matching and go to the LLM.
  4. Cosine candidate search with `NODE_DEDUP_COSINE_MIN_SCORE = 0.6`.
  5. An LLM call for the unresolved names only, with guardrails: unknown or out-of-range IDs are treated as "new".

  https://raw.githubusercontent.com/getzep/graphiti/main/graphiti_core/utils/maintenance/dedup_helpers.py
- **Fact (edge) dedup (`edge_operations.py`):** duplicate candidates come from hybrid search (RRF of BM25 and embeddings) **filtered to the same two endpoint entities**. An exact same-endpoints, same-normalized-fact match is a fast path with no LLM call. Invalidation candidates come from a separate, *unfiltered* search. The LLM returns `duplicate_facts` and `contradicted_facts` indices. https://raw.githubusercontent.com/getzep/graphiti/main/graphiti_core/utils/maintenance/edge_operations.py
- **Prompt rules (`dedupe_edges.py`):**
  - "NEVER mark facts as duplicates if they have key differences, particularly around numeric values, dates, or key qualifiers."
  - A contradiction only when both facts "cannot both be true", which requires explicit evidence that the old fact stopped being true. "Do NOT infer contradiction from recency alone."
  - Example: a title change is a contradiction; 5 miles Tuesday vs 3 miles Wednesday is neither.

  https://raw.githubusercontent.com/getzep/graphiti/main/graphiti_core/prompts/dedupe_edges.py
- **Bi-temporal model:** `valid_at`/`invalid_at` (when the fact was true in the world) and `created_at`/`expired_at` (when the system learned it or retired it). A contradicted older edge gets `invalid_at` set to the new edge's `valid_at` and is **never deleted**. If an existing candidate starts later than the new edge, the *new* edge is the one closed off. This gives "value at time of event" queries for free.
- **LongMemEval_s (vendor-run):** with gpt-4o, full context 60.2 vs Zep 71.2. Knowledge-update 78.2 vs 83.3, temporal 45.1 vs 62.4, multi-session 44.3 vs 57.9, single-session-assistant 94.6 vs **80.4 (a drop)**. Context is 1.6k tokens vs 115k. The paper has internal inconsistencies (some deltas don't match the tables, and top-10 vs top-20 is stated in different places).

### 2.3 Others
- **Letta / MemGPT:** core memory blocks always sit in context, and the agent self-edits them with `memory_insert`/`memory_replace` (legacy: `core_memory_append`/`core_memory_replace`) plus `memory_rethink`. Archival memory is an external store reached by search. Sleep-time agents rewrite blocks in the background. Dedup is left to the LLM's judgment when it edits; there is no matching algorithm. https://docs.letta.com/guides/agents/architectures/memgpt
- **LangMem:** `create_memory_manager(enable_inserts=True, enable_updates=True, enable_deletes=False)`. The LLM receives the existing memories and is told to "upsert" rather than duplicate. The docs give no explicit decision rule. https://langchain-ai.github.io/langmem/reference/memory/
- **Cognee:** `consolidate_entities` embeds entity names. It clusters pairs above a cosine of 0.85 (default) or with equal normalized names, using only the top-10 nearest neighbours, and only within the same entity type unless `allow_cross_type`. There is **no LLM confirmation**. The canonical entity is the most-connected one (ties go to the oldest). Edges are re-pointed, descriptions merged, duplicates hard-deleted, and a `dry_run` option exists. https://docs.cognee.ai/guides/memify-entity-deduplication
- **A-Mem** (arXiv 2502.12110; NeurIPS 2025): Zettelkasten-style notes with keywords and tags. New notes link to related ones and can trigger "memory evolution", which rewrites the older notes' context. It does not handle contradictions explicitly. https://arxiv.org/abs/2502.12110
- **Memory-R1** (arXiv 2508.19828, Aug 2025, v5 Jan 2026; ACL 2026): uses the same four operations but trains the manager with PPO or GRPO. The motivating failure is a vanilla manager treating "adopted a second dog" as a contradiction (DELETE+ADD) instead of an UPDATE. With LLaMA-3.1-8B, LoCoMo F1 goes from 30.4 (Mem0) to 45.0. https://arxiv.org/abs/2508.19828
- **ForgetEval / "Control-Plane Placement Shapes Forgetting"** (arXiv 2606.15903, Jun 2026; single author; abstract only). Compares 13 configurations.
  - Deterministic supersede rules handle lexical and temporal cases but score 5% on identifier obfuscation and 0% on cross-lingual cases.
  - An LLM at write time ("inscribe-time") gets 100% on canonicalization but 0% on intent-aware deletion.
  - An LLM hook at *mutation time* gets 78–85% on deletion and 91.7–93.2% overall, for about $0.17 per 385 cases and 2.3 s per mutation.

  https://arxiv.org/abs/2606.15903
- **Schema-grounded memory / xmemory** (arXiv 2604.27906, Apr 2026; **all authors from the vendor**). Typed schemas, validation gates, versioned values with provenance, and **structured (SQL-like) reads** for counts and lists. Claims 97.1% F1 vs 80–87% for Mem0, Cognee and Zep on its own benchmark. https://arxiv.org/html/2604.27906v1
- **MemoryOS:** my search returned nothing on its update rules, so it is not covered here.

### 2.4 What maps to our problem
- Our "status: superseded + history" already looks like Graphiti and Wikidata. The lesson is to **never let a match overwrite a value in place without keeping the old value and the source**, so a wrong match can be undone.
- The duplicate vs contradiction split should follow explicit rules. A different number on the same entity and attribute is an *update candidate*, never a duplicate. A different scope is a *different record*.

---

## 3. Graph merge and conflict handling

- **CRDTs.** Shapiro et al. (INRIA RR-7687, 2011) define OR-Sets and LWW registers. Kleppmann and Beresford's JSON CRDT (arXiv 1608.03960, 2016/2017) guarantees convergence with "no updates lost" for nested maps and lists. **Automerge** picks the same winner on every replica by operation ID (counter first, then actor ID, not wall-clock time) and **keeps the losing values**, readable through `getConflicts()`. The next write clears the conflict. https://automerge.org/docs/reference/documents/conflicts/ and https://arxiv.org/abs/1608.03960.
  - **Mapping:** CRDTs assume both sides share the same keys. Our hard part is deciding *which keys are the same*, which is entity resolution and comes before any CRDT merge. Once keys are aligned, a **multi-value register** (keep both claims until one is verified or settled) fits "settled conflicts" and "verified vs claimed" better than last-writer-wins.
- **Truth discovery / data fusion.** Li et al.'s survey (arXiv 1505.02463, 2015) covers methods that jointly estimate source reliability and the true value. Dong, Berti-Equille and Srivastava (PVLDB 2(1), 2009) add detection of *copying between sources*, so copied claims don't count as independent votes. https://arxiv.org/abs/1505.02463 and https://lunadong.com/publication/dependence_vldb.pdf (I read abstracts only.)
  - **Mapping:** two LLM agents that read the same log are dependent sources. Agreement between them is weaker evidence than it looks. Counting distinct `source` log-line IDs is a better tie-breaker than counting agents.
- **Temporal validity and deprecation.** In Wikidata, correct historical values keep normal rank with start-time and end-time qualifiers; the current value gets "preferred" rank; wrong or outdated values are **deprecated, not deleted**, with a "reason for deprecated rank". Deprecated values are excluded from queries unless asked for. https://www.wikidata.org/wiki/Help:Ranking. Zep's bi-temporal edges (section 2.2) are the agent-memory version of the same idea.

---

## 4. Evaluating memory completeness and quality

### 4.1 Benchmarks
- **LoCoMo** (Maharana et al., arXiv 2402.17753, ACL 2024): 10 long conversations. Categories: single-hop (about 55%), multi-hop (18%), temporal (21%), open-domain (6%), and adversarial (usually excluded). 1,540 scored QA items, each with evidence dialog IDs. https://arxiv.org/abs/2402.17753
- **LongMemEval** (Wu et al., arXiv 2410.10813, ICLR 2025): 500 questions over five abilities: information extraction, multi-session reasoning, temporal reasoning, **knowledge update** and **abstention**. There are 30 abstention questions, built as false-premise versions of other questions. Question types: single-session-user, single-session-assistant, single-session-preference, multi-session, knowledge-update, temporal-reasoning. Long-context and commercial assistants lose about 30% accuracy. Design findings:
  - **Key expansion** (index each item with its extracted facts): +9.4% recall@k and +5.4% accuracy on average.
  - **Time-aware query expansion:** +11.3% temporal recall, but only with a strong model (GPT-4o).
  - Fact-only values lose information, except on multi-session questions.
  - Chain-of-Note plus JSON reading helps; a weak reading setup can cost up to 10 points.

  https://arxiv.org/html/2410.10813v2
- **MemoryAgentBench** (Hu, Wang, McAuley; arXiv 2507.05257, v3 Mar 2026; ICLR 2026). Four competencies: accurate retrieval, test-time learning, long-range understanding, and conflict resolution (renamed selective forgetting in v3). **FactConsolidation** results:
  - Single-hop: GPT-4o long context 60%, BM25 48%, HippoRAG-v2 54%, Mem0 18%, Zep 7%, MemGPT 28%.
  - **Multi-hop: 7% or less for every system.**
  - RAG is weak at long-range aggregation (summarization: Mem0 4.8 vs GPT-4o long context 12.3).

  https://arxiv.org/html/2507.05257v3
- **BEAM** (Tavakoli et al., arXiv 2510.27246, ICLR 2026): 100 conversations from 128K to 10M tokens and 2,000 questions over 10 abilities, including the new **contradiction resolution, event ordering, instruction following**, plus knowledge update, temporal reasoning, abstention and summarization. The LIGHT framework (episodic index, working memory, scratchpad) gains 3.5–12.7%. https://arxiv.org/abs/2510.27246
- **MemOps** (arXiv 2607.12893, Jul 2026): gold memory-operation traces (trigger, target, scope, state transition, evidence). Session-level retrieval beats turn-level, and long-context models are weak at rebuilding ordered state histories. Abstract only. https://arxiv.org/abs/2607.12893
- **Ground Truth First** (arXiv 2607.21962, Jul 2026; abstract only). Plants facts with validity intervals into synthetic chat and email, verifies each planted fact appears, and audits memory writes against them. Write quality strongly predicts QA: weakly written facts failed 24% of the time vs 2% for the rest. A provenance-typed graph kept 90% recall of evicted content at nine weeks vs 72% for a curated map. A search snippet also mentioned a two-stage writer at 84.5% vs 74.6% fact recall, but I could not confirm that in the abstract. https://arxiv.org/abs/2607.21962

### 4.2 Retrieval issues for list, count and multi-hop questions
- **Top-k undercounts by design.** AGGBench (arXiv 2602.01355, Feb 2026; 362 aggregation queries) traces systematic undercounting to retrieval omissions and proposes disambiguation, then filtering, then aggregation. GlobalQA (arXiv 2510.26205) finds baseline RAG fails on counting, extremum, sorting and top-k questions. AI21's AIEWF 2025 talk (a practitioner source) argues these are SQL questions over records extracted at ingestion. https://arxiv.org/html/2602.01355 and https://arxiv.org/html/2510.26205v2
- **Hybrid and contextual indexing.** Anthropic's Contextual Retrieval (Sep 19 2024; vendor blog) prepends a 50–100-token LLM-written context to each chunk before embedding and BM25 indexing. Failed retrievals at top-20 dropped 35% with contextual embeddings, 49% when contextual BM25 was added, and 67% with a reranker on top. https://www.anthropic.com/news/contextual-retrieval
- **Multi-hop.**
  - HippoRAG 2 (arXiv 2502.14802, ICML 2025) runs Personalized PageRank over an OpenIE graph and gains about 7% on associative tasks over strong embedding retrieval. https://arxiv.org/abs/2502.14802
  - GraphRAG (arXiv 2404.16130) uses community summaries and map-reduce for "global" questions. https://arxiv.org/abs/2404.16130
  - Zep expands search by BFS from seed nodes.

  All of these amount to **entity-centric expansion**: after the first hit, pull everything attached to the linked entity.

### 4.3 Mapping
- Our checklist is close to the LongMemEval and BEAM types plus some extras: two-hop vendor-to-contact, partial migration, verified vs claimed. A **write-stage metric** (fact recall against a gold fact list, duplicate rate, wrong-overwrite rate) is what Ground Truth First, MemOps and ForgetEval add, and it targets our sync errors directly.
- At about 170 records per memory, the whole memory fits in context. In both Mem0's LoCoMo table and MemoryAgentBench single-hop, full context beats every retrieval system. Search is mainly a cost question here, not a quality one.

---

## 5. Ranked recommendations (cheap and offline first)

1. **Resolve entities before attributes, and match attributes only inside a matched entity pair and the same scope.** Use the graph's own code-name and role facts as alias keys. Never compare "cache size" against attributes of a different entity, and never match across production and staging. *Rests on:* Graphiti edge dedup filtered to the same endpoints; Cognee's same-type-only default.
2. **Deterministic cascade before embeddings.** Exact normalized name, then 3-gram Jaccard of at least 0.9 for names that are long enough and varied enough. Short or low-entropy names (like "db" or "api") and multi-hit exact matches skip fuzzy matching and go to the verifier. *Rests on:* Graphiti `dedup_helpers.py` constants.
3. **Enforce one-to-one assignment.** Each sender record maps to at most one receiver record and the other way round, using mutual best match or Hungarian assignment on scores. This directly cuts wrong overwrites where two sender records land on one receiver record. *Rests on:* the LLMs4OM cardinality filter; standard ontology-matching practice.
4. **Value-aware, unit-aware embeddings.** Embed "entity | attribute | value | unit | scope" rather than the attribute name alone, and normalize units (MB vs GB). Add rules: same entity and attribute with a different number or date is an *update candidate*, never a duplicate; a different scope is a different record. *Rests on:* Magneto (name plus sampled values); Peeters (values carry the signal); Graphiti's prompt rule on numeric and date differences.
5. **Two-threshold band with frozen, leak-free cut-offs.** Auto-accept above the high cut-off, auto-append below the low one, and send only the middle band to a verifier. Tune both on a separate synthetic development set, freeze them, and report band size as cost. *Rests on:* Fellegi-Sunter/Splink; Li et al. 2401.03426 (verify only uncertain pairs). Note the unexplained 0.7/0.9 in LLMs4OM and Cognee's 0.85-to-0.6 change as cautionary examples.
6. **Never overwrite in place; supersede with history, valid time and provenance.** A sync "update" closes the old value (status superseded, end time, source IDs) and keeps it in `history`. A wrong overwrite then becomes reversible and auditable, and "value at time of event" stays answerable. When two agents disagree and neither value is verified, keep both as a multi-value "open conflict" instead of last-writer-wins. *Rests on:* Zep bi-temporal invalidation; Mem0g invalid marking; Mem0 V3 ADD-plus-link; Wikidata deprecated rank; Automerge `getConflicts`.
7. **Verifier as "select one of k, or none", batched, at sync (mutation) time.** For each uncertain sender record, show its top-k receiver candidates (same entity first) and ask which one, if any, is the same fact, and whether it is a duplicate, an update or a contradiction. Use Graphiti's rules: "cannot both be true", explicit evidence required, recency alone is not enough. Map candidate IDs to small integers and reject unknown IDs. *Rests on:* ComEM (select beats pairwise match); BatchER (4–7x cheaper); ForgetEval (mutation-time hook best for supersede and deletion); Graphiti guardrails.
8. **Use provenance to settle conflicts, not agent votes.** Prefer `verified` over `claimed`, and the later source log line over the earlier one. Count distinct source log lines, not agents, because both agents read the same log and are dependent sources. *Rests on:* truth discovery (Li et al. 2015); source-dependence work (Dong et al. 2009).
9. **Add write-stage metrics to the eval.** Per sync, measure fact recall against a gold fact list, duplicate count, wrong-overwrite count and missed-supersede count, alongside reader QA. Write errors predict QA failures. *Rests on:* Ground Truth First (2607.21962); MemOps (2607.12893); ForgetEval (2606.15903).
10. **For the reader, send list and count questions to a filter over records, not BM25 top-k.** For example, "all records with status open", "count of failed fixes" or "all records of entity X". Given about 170 records, also keep a full-memory reading mode as the baseline, since full context won in Mem0's and MemoryAgentBench's tables. *Rests on:* AGGBench; GlobalQA; xmemory's structured reads (vendor); Mem0's LoCoMo table.
11. **Fix vocabulary mismatch with key expansion.** Index each record with its entity aliases (code name and role), attribute synonyms and a short generated description, then run hybrid BM25 plus embeddings with reciprocal rank fusion. *Rests on:* LongMemEval key expansion (+9.4% recall); Anthropic contextual BM25 (49% fewer failures); Zep's hybrid search with RRF.
12. **Do two-hop questions by entity expansion.** After the first hit, for example a vendor, fetch all records of entities linked to it, such as the contact. Expect this to stay hard: every system scores 7% or less on FactConsolidation multi-hop. *Rests on:* Zep BFS; HippoRAG 2 PPR; MemoryAgentBench.

## Evidence quality notes
- **Vendor-authored, not independently replicated:** the Mem0 paper, the Zep paper, the xmemory paper and the Anthropic blog. Zep's paper also has internal number inconsistencies.
- **Read from the abstract only:** ForgetEval, Ground Truth First, MemOps, Valentine, the truth-discovery papers and GraphRAG.
- **No principled threshold method** for LLM-based matchers turned up in any source. The recommendation in item 5 is standard record-linkage practice applied by inference.
- **Gaps:** I found nothing on MemoryOS's update rules or OLaLa's threshold.

## Sources (primary)
1. Mem0 paper, arXiv 2504.19413 (Apr 2025): https://arxiv.org/html/2504.19413
2. Mem0 prompts and storage (main branch): https://raw.githubusercontent.com/mem0ai/mem0/main/mem0/configs/prompts.py ; https://raw.githubusercontent.com/mem0ai/mem0/main/mem0/memory/storage.py
3. Zep paper, arXiv 2501.13956 (Jan 2025): https://arxiv.org/html/2501.13956
4. Graphiti source: https://github.com/getzep/graphiti (dedup_helpers.py, node_operations.py, edge_operations.py, prompts/dedupe_edges.py)
5. Letta docs: https://docs.letta.com/guides/agents/architectures/memgpt
6. LangMem reference: https://langchain-ai.github.io/langmem/reference/memory/
7. Cognee entity dedup guide: https://docs.cognee.ai/guides/memify-entity-deduplication
8. A-Mem, arXiv 2502.12110: https://arxiv.org/abs/2502.12110
9. Memory-R1, arXiv 2508.19828: https://arxiv.org/abs/2508.19828
10. ForgetEval, arXiv 2606.15903: https://arxiv.org/abs/2606.15903
11. xmemory schema-grounded memory, arXiv 2604.27906: https://arxiv.org/html/2604.27906v1
12. Ditto, arXiv 2004.00584: https://arxiv.org/abs/2004.00584
13. Peeters et al., arXiv 2310.11244: https://arxiv.org/html/2310.11244v4
14. Li et al. cost-efficient ER, arXiv 2401.03426: https://arxiv.org/abs/2401.03426
15. BatchER, arXiv 2312.03987: https://arxiv.org/abs/2312.03987
16. ComEM, arXiv 2405.16884: https://arxiv.org/abs/2405.16884
17. AnyMatch, arXiv 2409.04073: https://arxiv.org/html/2409.04073v2
18. LLMs4OM, arXiv 2404.10317: https://arxiv.org/html/2404.10317v2
19. OLaLa, arXiv 2311.03837: https://arxiv.org/abs/2311.03837
20. Magneto, arXiv 2412.08194: https://arxiv.org/html/2412.08194v2
21. Valentine, arXiv 2010.07386: https://arxiv.org/abs/2010.07386
22. Splink Fellegi-Sunter guide: https://moj-analytical-services.github.io/splink/topic_guides/theory/fellegi_sunter.html
23. Automerge conflicts: https://automerge.org/docs/reference/documents/conflicts/
24. JSON CRDT, arXiv 1608.03960: https://arxiv.org/abs/1608.03960
25. Truth discovery survey, arXiv 1505.02463: https://arxiv.org/abs/1505.02463
26. Dong et al. 2009, source dependence: https://lunadong.com/publication/dependence_vldb.pdf
27. Wikidata ranking: https://www.wikidata.org/wiki/Help:Ranking
28. LoCoMo, arXiv 2402.17753: https://arxiv.org/abs/2402.17753
29. LongMemEval, arXiv 2410.10813: https://arxiv.org/html/2410.10813v2
30. MemoryAgentBench, arXiv 2507.05257: https://arxiv.org/html/2507.05257v3
31. BEAM, arXiv 2510.27246: https://arxiv.org/abs/2510.27246
32. MemOps, arXiv 2607.12893: https://arxiv.org/abs/2607.12893
33. Ground Truth First, arXiv 2607.21962: https://arxiv.org/abs/2607.21962
34. AGGBench, arXiv 2602.01355: https://arxiv.org/html/2602.01355
35. GlobalQA, arXiv 2510.26205: https://arxiv.org/html/2510.26205v2
36. Anthropic Contextual Retrieval (Sep 2024): https://www.anthropic.com/news/contextual-retrieval
37. HippoRAG 2, arXiv 2502.14802: https://arxiv.org/abs/2502.14802
38. GraphRAG, arXiv 2404.16130: https://arxiv.org/abs/2404.16130
