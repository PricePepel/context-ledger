## O1b — Why the bridge loses project memory (defined 2026-12-24, before the code and any run)

Card O1b. In O1 the bridge (Qwen2.5-3B's cache mapped into Qwen2.5-1.5B) answered 0.06 of the checklist against 0.33 for the same 1.5B reading the text. Two things differ between those arms: the mapper, and that the bridge encodes each chunk of at most 384 tokens on its own, so no chunk sees another. This card separates them, then tries one improvement.

What O1's stored replies suggest (read before this definition, so not evidence for it): the bridge often answers with a damaged copy of the right value, such as a name with its last letters changed or a code cut short. That points at copying, which part B measures directly.

### Part A — the same task, with the controls O1 lacked

Same inputs, prompts, models, checkpoint and grading as O1 (11 test contexts, input fingerprint `86f8324a45f572c4`).

| Arm | What happens |
| --- | --- |
| `text15`, `bridge` | As O1. O1's stored rows are used if a rerun of one context gives the same replies word for word; otherwise both arms are rerun on all 11 |
| `chunk15` | Qwen2.5-1.5B encodes each chunk document itself, alone; the position-free caches are joined exactly as the bridge joins them. No mapper |
| `chunk15_one`, `bridge_one` | As `chunk15` and `bridge`, but the chat header and instruction that open every chunk are kept only for the first. The later copies are cut out of the joined cache |

Comparisons, read with O1's words (beats, loses, matches inside ±0.10, else inconclusive), paired over contexts with a 95% t interval:

1. `chunk15` − `text15`: what chunk-by-chunk encoding costs without a mapper.
2. `bridge` − `chunk15`: what the mapper costs on top.
3. `chunk15_one` − `chunk15` and `bridge_one` − `bridge`: whether the repeated headers matter.

How the first two decide the next step:

| Result | Next step |
| --- | --- |
| 1 loses, 2 matches | The chunking is the problem. Work on joining caches; the mapper stays |
| 1 matches, 2 loses | The mapper is the problem. Train it on this kind of text |
| Both lose | Both; the larger loss first |
| Anything else | The probe in part B decides |

### Part B — the copy probe

A lookup with nothing else in the way: synthetic records in the memory's format, each question names its entity and attribute outright, and the answer is one value to copy.

- **Data:** made from a seed, no downloads. Entities and names are invented syllables. Three kinds of value: a 4-digit number, a code such as `KTR-48213`, an invented name. Values are unique within a memory.
- **Size:** 1, 2, 4, 8 and 16 chunks; 12 memories per size, 6 questions each (2 per kind), so 72 questions per size. The asked records are spread over the whole memory.
- **Arms:** `text15`, `chunk15`, `chunk15_one`, `bridge`, `pick15`, and `bridge_zero` at 1 and 16 chunks.
- **Score:** exact match after trimming and case folding. Beside it, for the wrong answers: the share that is a value of another record (wrong place) and the share that is close to the right value but not equal, edit similarity of at least 0.5 (damaged copy).
- **Intervals:** paired over the 12 memories of a size, 95% t interval.
- **Reading:** if `bridge` already trails `chunk15` at 1 chunk, the mapper cannot copy this text even inside the length it was trained on. If it matches at 1 chunk and falls with more, joining is the limit.
- **Validity:** `text15` must reach 0.90 at 1 chunk. If it does not, the questions are too hard for the reader and the probe says nothing.

### Part C1 — pick the records, send words (added 2026-12-24 after the literature check below, before any run)

| Arm | What happens |
| --- | --- |
| `pick15` | Qwen2.5-3B holds the whole memory in its cache. The attention its question tokens pay to each record (mean over layers, heads and the record's tokens) ranks the records, and Qwen2.5-1.5B reads the best ones as text, at most one document of 384 tokens. No training, and no cache crosses between the models |
| `lex15` | The same budget, the records ranked by shared words (BM25). No sender. If this ties with `pick15`, the sender adds nothing |
| `bridge_pick` | `pick15` with the whole memory's mapped cache in front. If this ties with `pick15`, the mapped cache adds nothing over a few chosen records |

- **Pass:** `pick15` beats `lex15` and beats `bridge`, and does not lose to `text15`.
- **Worth using:** it passes, and it also beats `text3`, or matches it in less time per answer. If the 3B answers as well by itself in the same time, there is no reason to involve the 1.5B.
- The ranking rule is fixed as written. No layer, head or budget is chosen on the test contexts.

### Part C2 — train the mapper on this text (only if A and B blame the mapper or both)

Its training data, budget and pass rule are added here before it runs. Fixed now: training records come from other seeds and other name lists than any test, several chunks are joined during training as they are in use, and the SQuAD score of the registered mapper may drop by at most 0.05 F1.

### What others measured (read 2026-12-24, before any run)

- **Encoding chunks alone costs a small model a lot without any mapper.** Llama-3.2-1B falls from 44.6 to 18.6 on NQ and from 49.3 to 20.5 on HotpotQA ([KVLink, arXiv 2502.16002](https://arxiv.org/html/2502.16002)). So `chunk15` is expected to lose to `text15`.
- **One shared header, one copy kept, is the free repair.** Without any recomputation it took Llama-3.2-3B from 23.5 to 51.3 on RULER at 8k tokens, against 83.1 for reading the text whole, and Qwen2.5-14B from 47.6 to 55.0 against 89.2 ([arXiv 2612.32638](https://arxiv.org/html/2612.32638), tables 1 and 20). That is `chunk15_one`.
- **Exact copying through a mapped cache is possible, in an easier setting.** With one tokenizer on both sides, whole prefixes and no joining, a mapped pair recalled every needle at 2k to 8k tokens ([arXiv 2611.12062](https://arxiv.org/html/2611.12062v1), part 1). The same paper's other pair recalled 9 of 100 until token identities were added, but its authors tie that gap to recurrent state, which our models do not have. Our mapper already takes the receiver's token embeddings (`latent_transfer.pair.predict`).
- **Words picked by one model and read by another are a strong rival.** Speculative prefill across model families needs no training and largely keeps 90 to 100% of the full-prompt score ([arXiv 2603.02631](https://arxiv.org/html/2603.02631v3)). In another study a mapped cache added significantly to 16 copied words on one routing task, and nothing significant on HotpotQA, code or maths ([arXiv 2612.08683](https://arxiv.org/pdf/2612.08683)). That is why C1 comes before any training.

### Costs measured

Build time, time per answer, peak GPU memory and KV size, as O1. The receiver reading the text itself is the cost to beat, not only the text summary: in O1 the 1.5B read the memory in 0.7 s and the bridge took 11.4 s to build it.

### Limits known before the run

One pair (Qwen2.5-3B to Qwen2.5-1.5B), one laptop GPU, synthetic data, and a 1.5B receiver that answers only a third of O1's checklist from the text.
