# Which graph should hold the shared project memory? Research report

*Generated: 2026-12-01 | Sources: 22 | Confidence: medium*

Most sources are 2025–26 preprints, vendor papers or blog benchmarks. I read ten of them through fetched pages and the rest through search excerpts. The size measurements in section 2 are our own, on the 12 X1 v2 memories.

## Short answer

Keep the memory as an **append-only log of fact records**, where each record is one fact with its qualifiers (status, scope, time, source, writer) and a link to the record it replaces. That is a temporal graph of many-part facts, stored as rows. Send it to a reader as **entity blocks**: the entity name once, then one short line per fact.

- This is the shape the memory already has, with three additions: a record id, a "replaces" link, and a "valid from" position in the log.
- X1 already sends the reader compact rows, not JSON. Against those rows, entity blocks are 12% smaller (4,330 against 4,900 tokens per memory), and 36% smaller without the source citations.
- A reader test on Fable and Astra (section 2a) found no loss of accuracy with entity blocks, with or without sources, at about 25% lower cost per hand-off without sources. The readers score at the ceiling, so only a large loss would have shown.
- Published tests find that the text format changes token cost a lot and accuracy little, for strong models. Structured state beats a prose summary.
- A graph database, RDF, a community hierarchy (GraphRAG), a hypergraph engine or a CRDT library would each add cost without evidence of a gain at this size (about 175 records).

The reader test covers 11 contexts at one log size, on the fact kinds the writer prompt names. It does not show whether a reader ever needs the source citations to check a fact.

## 1. What the options are, and what the evidence says

| Option | What it is | Evidence | Fit for us |
| --- | --- | --- | --- |
| Flat fact records (today) | Rows of entity, attribute, value, scope, status, history, source | Our X1 runs: read whole, 0.97–1.00 at about a tenth of the full log's cost | Good. Missing: record ids, replace links, one agreed shape for both writers |
| Append-only event log | Facts are never edited; a new record points at the one it replaces | ESAA-Conversational uses a shared append-only log to hand work between Codex, Claude and Grok, but reports only a 570-event case study, no benchmark. Practitioner guides recommend it for provenance and to avoid read-modify-write conflicts | Best fit. Our own two-way test agrees: keep-everything with a reader that uses history scored 0.97. The only sync arm that matched it needs a value rule that fails on real data |
| Temporal knowledge graph (Graphiti/Zep) | Edges with four timestamps; an LLM marks old edges invalid | Zep's own paper: 63.8–71.2% on LongMemEval at 1.6k tokens against 55.4–60.2% for 115k tokens of full context. Other vendors dispute the numbers. Each write costs several LLM calls | Borrow the idea (validity, invalidate instead of delete) as fields. Skip the engine at this size |
| RDF triples, JSON-LD | Subject, predicate, object; qualifiers need extra triples | KG-LLM-Bench: RDF Turtle and JSON-LD cost 3.1× and 5.1× the tokens of a list of edges and score lower (0.35 and 0.34 against 0.41–0.42). Our memories: triples with qualifiers cost 105% of JSON lines | Poor. Every status, scope and source becomes its own triple |
| Hypergraph, many-part facts | One fact links several things at once | HyperGraphRAG and HyperRAG argue two-part triples split facts and lengthen lookups. No head-to-head test for agent memory | Our records already are many-part facts. Keep that; no hypergraph engine needed |
| Community hierarchy (GraphRAG, graphify-style) | Clusters of nodes with a summary per cluster | Microsoft: LazyGraphRAG indexes at 0.1% of full GraphRAG's cost. One 2026 paper finds plain vector search beats standard GraphRAG on all its datasets. Graphs help questions that span a large corpus | Not now. Useful for mapping code or documents, or once the memory is far too big to read |
| CRDT store | Data types that merge concurrent edits automatically | Used for shared code documents (CodeCRDT, AgentRoom). S-Bus argues that state where order matters still needs version checks | An append-only set of fact records already merges by union. No CRDT library needed |

## 2. Text format: tokens per fact

Measured on the 12 X1 v2 memories (2,121 records, mean 177 per memory) with [formats.mjs](formats.mjs) and [formats_tokens.py](formats_tokens.py). Tokens are counted with one open model's tokenizer (GLM-5.3-Flash); Fable and Astra count a little differently, the ratios much less.

| Format | Tokens per record | Tokens per memory | Against JSON lines |
| --- | --- | --- | --- |
| JSON, indented (how the file is stored) | 72.4 | 12,790 | 175% |
| JSON, one record per line | 41.3 | 7,292 | 100% |
| YAML-style list | 48.6 | 8,592 | 118% |
| Triples, qualifiers as extra triples | 43.5 | 7,692 | 105% |
| X1 rows (what the reader gets today) | 27.7 | 4,900 | 67% |
| Table, one header row | 26.8 | 4,729 | 65% |
| **Entity blocks** | **24.5** | **4,330** | **59%** |
| Entity blocks, no sources | 17.8 | 3,151 | 43% |

- Most of the JSON cost is the seven key names repeated in every record.
- Source citations cost about 7 tokens per record, a quarter of the entity-block format.
- Never send the indented file: it costs 75% more than one record per line for the same content.
- X1's memory-all arm already avoids JSON: it sends one pipe-separated row per record. Entity blocks save a further 12%, mostly by writing each entity name once and leaving out "none" and "current".

**What published tests say about format and accuracy:**

- **Format barely moves accuracy for strong models.** An 11-model study (9,649 experiments, SQL tasks) found no significant effect of YAML, Markdown, JSON or TOON on accuracy (p = 0.484), though some open models were sensitive.
- **The compact formats' own benchmarks show ties.** TOON's README reports 72.2% against 71.4% for JSON with overlapping intervals, at 2,474 against 4,308 tokens (2,892 for compact JSON).
- **Small models are more sensitive.** An independent test with GPT-4.1-nano put Markdown key-value lines at 60.7%, JSON at 52.3% and TOON at 47.5%.
- **For graphs written as text,** KG-LLM-Bench found structured JSON (0.419), a plain list of edges (0.412) and YAML (0.406) close together, with the list of edges the cheapest.
- **Structure beats prose.** Dai et al. found triples beat fluent text for fact questions (73.4 against 55.3, ChatGPT). HSC-Bench found structured state beat a narrative summary (92.76 against 87.34), with full history at 94.51.

## 2a. Reader test on Fable and Astra (2026-12-01)

One reader call per context and arm, with X1's own task, checklist, system prompt, CLI call and grader ([formats_reader.mjs](formats_reader.mjs)). Fable read Astra's six memories (seeds 60000–60005) and Astra read Fable's five (61000–61004), all at 48k. The "rows" arm is X1's memory-all result from 2026-11-30, not rerun. The code is a snapshot of X1 commit 2a79893; it regrades all 11 stored memory-all replies to their stored scores.

| Reader | Arm | Contexts | Accuracy | Net input tokens | Cost per hand-off | Mean time | Accuracy against rows (paired) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Fable | rows (X1 memory-all) | 6 | 1.000 | 7,011 | $0.076 | 11.4 s | – |
| Fable | entity blocks | 6 | 1.000 | 6,068 | $0.068 | 11.2 s | no difference in any context |
| Fable | entity blocks, no sources | 6 | 1.000 | 4,844 | $0.057 | 10.4 s | no difference in any context |
| Astra | rows (X1 memory-all) | 5 | 0.973 | 5,080 | $0.050 | 9.8 s | – |
| Astra | entity blocks | 5 | 0.987 | 4,598 | $0.046 | 9.4 s | +0.013 [−0.024, +0.050] |
| Astra | entity blocks, no sources | 5 | 0.987 | 3,545 | $0.037 | 9.2 s | +0.013 [−0.024, +0.050] |

- **Accuracy did not drop** in either direction, but both readers are at or near the top of the scale: the test would show a large loss and cannot show a small one. The rows arm was not run alongside the new arms. The only miss in the new arms is the open-items question on 61004, which the rows arm also missed. The memory has both open blockers; Astra also listed the pending shard migrations as things to finish, which exact grading marks wrong (main report, 2c).
- **Without sources, the message is about 30% smaller** (net input, which includes the task and the checklist) and the hand-off costs about 25% less: 1.9 cents less for Fable, 1.3 cents less for Astra.
- **With sources, the saving is 9–13% of the input.**
- The test cost $1.16 at list price over 22 calls.
- **Limits:** 11 contexts, one log size, synthetic logs, and questions of the kinds the writer prompt names. No question needed a source line, so the test cannot show what dropping sources costs a reader who must verify a fact.

## 3. Merging two writers, updates and provenance

- **Merge.** If records are never edited, merging two agents' memories is a union of their records. Which value is current is decided when reading, from the replace links and the order in the log. This is why no overwrite rule is needed, and why the "sender wins" arm lost facts in our two-way test.
- **Updates.** Zep's rule is the useful one: when a new fact contradicts an old one, close the old one's validity instead of deleting it. In a log, that is the "replaces" link.
- **The remaining hard part is matching.** Two writers still name and cut the same fact differently (report section 1d). A storage format does not fix that. One agreed record shape and a value-equivalence check do.
- **Provenance.** Every record keeps its source lines and its writer. Schema-grounded memory work (xmemory, a vendor paper) argues for the same thing: validated facts with explicit unknowns, under a fixed schema.

## 4. When the memory outgrows "read it all"

At about 4,300 tokens per memory in entity blocks, reading everything stays the right choice for a long time. Past roughly 15k tokens:

1. Send a short index of entities, and let the reader ask for entity blocks. In our offline replay, entity blocks plus "every record of this kind" found 92% of the evidence while reading 69% of the memory, so this is only worth it for much larger memories.
2. Add links between entities that mention each other, and fetch one step out from the entities in the question. This is the point where the graph structure starts to pay.
3. Only for memories of 100k tokens and more would cluster summaries (GraphRAG-style) be worth their indexing cost.

## Ranked recommendation

1. **Store an append-only log of fact records** with a record id, a "replaces" link, a position or time, status, scope, source and writer. Compute the current view when reading.
2. **Send entity blocks to the reader.** Against the rows X1 sends today they are 12% smaller with sources and 36% smaller without, and the reader test found no loss of accuracy (section 2a).
3. **Keep sources in the store; make them optional in what the reader sees.** They are a quarter of the tokens. A reader that wants to check a fact can ask for its lines.
4. **Take validity and "invalidate, don't delete" from temporal graphs** as fields. Do not adopt Graphiti's engine at this size.
5. **Add an entity index and entity-to-entity links only when a memory passes about 15k tokens.**
6. **Do not adopt** RDF or JSON-LD, full GraphRAG, a hypergraph engine or a CRDT library for this.

In money the format change is small: 1.3 to 1.9 cents per hand-off without sources, measured. The larger gains are that merging stops losing facts and that the memory can grow about 1.5 times bigger before reading it whole stops being practical.

## Gaps

- No source compares these storage models head to head for hand-offs between two different closed models.
- The reader test is 11 contexts at 48k, with no question that needs a source line.
- Token counts use one open tokenizer, not Fable's or Astra's.
- The Zep, xmemory and TOON numbers are the vendors' own. The Mem0-versus-Zep figures conflict between sources.

## Sources

1. [KG-LLM-Bench](https://arxiv.org/abs/2504.07087): five ways to write a graph as text, seven models; accuracy and token cost.
2. [Large Language Models Can Better Understand Knowledge Graphs Than We Thought](https://arxiv.org/abs/2402.11541): triples against fluent text.
3. [Structured Context Engineering for File-Native Agentic Systems](https://arxiv.org/abs/2602.05447): format has no significant effect on accuracy across 11 models.
4. [TOON README](https://github.com/toon-format/toon): the format author's benchmark of tokens and retrieval accuracy.
5. [Does Prompt Format Affect LLM Performance?](https://natzir.com/en/seo/prompt-format-json-yaml-toon-llm-performance/): independent tests where Markdown key-value lines beat JSON and TOON.
6. [Benchmarking Task Takeover Across Agent Handoffs (HSC-Bench)](https://arxiv.org/pdf/2610.36523): structured state, narrative summary and full history.
7. [Zep: A Temporal Knowledge Graph Architecture for Agent Memory](https://arxiv.org/html/2501.13956v1): four timestamps per edge, invalidation, LongMemEval numbers.
8. [Mem0 vs Zep comparison](https://vectorize.io/articles/mem0-vs-zep): secondary comparison; conflicting benchmark claims.
9. [Zep vs Mem0: Benchmarks, Pricing](https://atlan.com/know/zep-vs-mem0/): secondary comparison.
10. [From Unstructured Recall to Schema-Grounded Memory](https://arxiv.org/abs/2604.27906): validated facts under a schema (vendor paper).
11. [ESAA-Conversational](https://arxiv.org/abs/2606.23752): event-sourced memory for hand-off across different coding agents; case study only.
12. [Multi-User Shared Agent State](https://tianpan.co/blog/2026/04/16/multi-user-shared-agent-state): when to use CRDTs and when event sourcing.
13. [S-Bus](https://arxiv.org/pdf/2605.17076): where CRDT merging is not enough.
14. [CodeCRDT](https://arxiv.org/pdf/2510.18893): CRDT-backed shared document for coding agents.
15. [AgentRoom](https://arxiv.org/pdf/2608.23740): CRDT-backed shared workspace.
16. [HyperGraphRAG](https://arxiv.org/html/2503.21322v2): many-part facts instead of two-part triples.
17. [HyperRAG](https://arxiv.org/abs/2602.14470): the same argument, with lookup-length examples.
18. [HyperMem](https://aclanthology.org/2026.acl-long.1627.pdf): hypergraph agent memory.
19. [LazyGraphRAG](https://www.microsoft.com/en-us/research/blog/lazygraphrag/): indexing and query cost against full GraphRAG.
20. [UnWeaving the knots of GraphRAG](https://arxiv.org/abs/2603.29875): vector search against graph retrieval, with token cost.
21. [When to use Graphs in RAG](https://arxiv.org/pdf/2506.05690): which questions graphs help.
22. [Always-On Agents survey](https://arxiv.org/pdf/2606.30306): failure modes of concurrent writes to shared agent state.

## Method

Seven web searches and ten fetched pages, on these questions: text formats and tokens; graphs written as text; temporal graphs against flat memory; many-part facts; concurrent writers; when graph retrieval helps. Plus one offline size measurement on our own memories and one reader test of 22 calls.
