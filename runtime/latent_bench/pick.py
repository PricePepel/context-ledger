"""O1b part C1: the sender picks records, the receiver reads them as text (docs/evals/O1b.md).

Qwen2.5-3B holds the whole memory in its cache. For a question, the attention its question tokens
pay to each record ranks the records, and Qwen2.5-1.5B reads the best ones as plain text. Nothing
is trained and no cache crosses between the models. Ranking the records by shared words (BM25) at
the same budget is the control: it needs no sender at all.
"""
import collections
import math
import re

from latent_transfer.data import DOC_PREFIX, doc_text

from .prompts import CAP

WORD = re.compile(r"[a-z0-9]+")


def record_spans(docs):
    """[(record, start, end)]: every record and its characters in the documents read back to back."""
    out, base = [], 0
    for doc in docs:
        if not doc.startswith(DOC_PREFIX):
            raise ValueError("a memory document without its header")
        at = base + len(DOC_PREFIX)
        for record in doc[len(DOC_PREFIX):].split("\n"):
            out.append((record, at, at + len(record)))
            at += len(record) + 1
        base += len(doc)
    return out


def record_scores(spans, offsets, weights):
    """The mean weight of the tokens inside each record; a token belongs to the record it starts in."""
    totals, counts, at = [0.0] * len(spans), [0] * len(spans), 0
    for (start, _), weight in zip(offsets, weights):
        while at < len(spans) and start >= spans[at][2]:
            at += 1
        if at == len(spans):
            break
        if start >= spans[at][1]:
            totals[at] += weight
            counts[at] += 1
    return [t / c if c else 0.0 for t, c in zip(totals, counts)]


def bm25(records, question, k1=1.5, b=0.75):
    """Okapi BM25 of each record for the question's words."""
    texts = [WORD.findall(r.lower()) for r in records]
    average = sum(map(len, texts)) / len(texts)
    found = collections.Counter(w for t in texts for w in set(t))
    scores = []
    for text in texts:
        counts, score = collections.Counter(text), 0.0
        for word in set(WORD.findall(question.lower())):
            if counts[word]:
                idf = math.log(1 + (len(texts) - found[word] + 0.5) / (found[word] + 0.5))
                score += idf * counts[word] * (k1 + 1) / (counts[word] + k1 * (1 - b + b * len(text) / average))
        scores.append(score)
    return scores


def choose(records, scores, count, cap=CAP):
    """The document of the best-scored records that fits `cap` tokens, in the memory's own order.
    Ties keep the earlier record. A record that does not fit is passed over for the next one."""
    taken = []
    for index in sorted(range(len(records)), key=lambda i: (-scores[i], i)):
        trial = sorted(taken + [index])
        if count(doc_text("\n".join(records[i] for i in trial))) <= cap:
            taken = trial
    if not taken:
        raise ValueError(f"no record fits a document of {cap} tokens")
    return doc_text("\n".join(records[i] for i in taken))


def attention_to_memory(model, memory, suffix_ids, first):
    """The mean attention over all layers and heads that the suffix tokens from `first` on pay to
    each memory token. Computed from the query projections, so it does not need eager attention.
    Written for Qwen2 and Llama layouts; a model that normalises its queries is refused."""
    import torch
    from latent_transfer.kv import apply_rope, build_cache, continue_from_cache, rope_tables
    layers, queries, hooks = model.model.layers, [], []
    if hasattr(layers[0].self_attn, "q_norm"):
        raise ValueError("this model normalises its queries; the scores would be wrong")
    keys, values = memory
    tokens = keys[0].shape[2]
    for layer in layers:
        hooks.append(layer.self_attn.q_proj.register_forward_hook(lambda _m, _i, out: queries.append(out[:, first:])))
    try:
        cache = build_cache(model, keys, values)
        ones = torch.ones(1, tokens, dtype=torch.long, device=suffix_ids.device)
        cache = continue_from_cache(model, cache, ones, suffix_ids, torch.ones_like(suffix_ids)).past_key_values
    finally:
        for hook in hooks:
            hook.remove()
    positions = torch.arange(tokens + first, tokens + suffix_ids.shape[1], device=suffix_ids.device)[None]
    cos, sin = rope_tables(model, positions, keys[0].dtype)
    total = torch.zeros(tokens, device=suffix_ids.device)
    for query, layer in zip(queries, cache.layers):
        key, width = layer.keys[:, :, :tokens].float(), layer.keys.shape[-1]
        query = apply_rope(query.view(1, query.shape[1], -1, width).transpose(1, 2), cos, sin).float()
        key = key.repeat_interleave(query.shape[1] // key.shape[1], dim=1)
        total += (query @ key.transpose(-1, -2) / math.sqrt(width)).softmax(-1).mean(dim=(0, 1, 2))
    return (total / len(cache.layers)).tolist()
