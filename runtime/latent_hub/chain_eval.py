"""T1b: pivot-hub chains built from L5's trained direct mappers, measured on L5's items.

A route is a list of models, for example qwen3 -> qwen1.5 -> qwen3. Each step is a direct
mapper L5 trained and registered in latent_compare.models.MAPPERS. Only the first model
prefills the passage; every later model's cache is the previous mapper's prediction, so
the last model answers from a cache that went through every hop.

Arms per item (docs/evals.md, "T1b — pivot chains on L5 mappers"):
    hub          the route as described
    mismatched   the route run on the next item with a different passage
    zeroed       the route with the first model's cache set to zero
    oracle       only the last hop, fed the true cache of the model before it (for a
                 two-hop route this is that hop's own direct mapper): the gap to `hub`
                 is what predicting the intermediate cache costs
    direct       a registered direct mapper from the first model to the last, where one exists
    text         the last model reads the passage itself
    t2t          the last model reads the first model's summary (L5's saved summaries)

Run in the GPU environment from runtime/ (only under the GPU lock, see CLAUDE.local.md):
    python -m latent_hub.chain_eval --route r1 --out ~/t1b
    python -m latent_hub.chain_eval --route r1 --out ~/t1b --limit 50      # smoke test
    python -m latent_hub.chain_eval --route r1 --out ~/t1b --report         # tables, no GPU

Results stay on the GPU machine (they hold model answers); docs/evals.md records the
aggregates only.
"""
import argparse
import hashlib
import json
import os
import time

ROUTES = {
    # Round trips: start and end are one model, so its own reading of the passage is
    # the comparator and no direct mapper is needed. One tokenizer on every hop.
    "r1": {"models": ["qwen3", "qwen1.5", "qwen3"]},
    "r2": {"models": ["qwen1.5", "qwen3", "qwen1.5"]},
    # Three hops with a registered direct mapper for the same start and end.
    "d5": {"models": ["qwen3", "qwen1.5", "qwen3", "qwen0.5"]},
    # Longer loops of pairs 2 and 3: how the loss grows with the number of hops.
    "k3": {"models": ["qwen3", "qwen1.5", "qwen3", "qwen1.5"]},
    "k4": {"models": ["qwen3", "qwen1.5", "qwen3", "qwen1.5", "qwen3"]},
}
MAX_TOKENS = 384          # latent_compare's MAPPER_TOKENS: L5 measured its mappers at this cap
MAX_NEW_TOKENS = 24
MARGIN = -0.05            # T1a / L5: a lower bound above this keeps quality
ARMS = ("hub", "mismatched", "zeroed", "oracle", "direct", "text", "t2t")


# Pure helpers (no torch) ---------------------------------------------------
def legs_of(models):
    """The (sender, receiver) pairs a route needs, in order."""
    if len(models) < 2:
        raise ValueError("A route needs at least two models.")
    return list(zip(models, models[1:]))


def one_rule(rules):
    """The alignment rule every hop shares; a route mixing rules is refused (hub.chain does the same)."""
    rules = set(rules)
    if len(rules) != 1:
        raise ValueError(f"The hops were trained with different alignment rules: {sorted(rules)}.")
    return rules.pop()


def verdict(rows, has_oracle, has_direct, rounds=10000):
    """Per-route verdict from per-item scores, by the rule written before the run.

    rows: {item_id: {arm: {"f1":, "hit":}}} with every arm present for every item counted.
    Returns the comparisons and the words for each rule.
    """
    from latent_compare.stats import compare
    ids = sorted(i for i, arms in rows.items() if all(a in arms and "f1" in arms[a] for a in needed(has_oracle, has_direct)))

    def col(arm, metric="f1"):
        return [rows[i][arm][metric] for i in ids]

    def diff(a, b, metric="f1"):
        return compare(col(a, metric), col(b, metric), rounds=rounds)

    out = {"n": len(ids), "means": {arm: round(sum(col(arm)) / len(ids), 4) if ids else None
                                     for arm in needed(has_oracle, has_direct)},
           "hit": {arm: round(sum(col(arm, "hit")) / len(ids), 4) if ids else None
                   for arm in needed(has_oracle, has_direct)}}
    if not ids:
        out["verdict"] = "no items"
        return out
    out["hub-mismatched"] = diff("hub", "mismatched")
    out["hub-zeroed"] = diff("hub", "zeroed")
    out["hub-t2t"] = diff("hub", "t2t")
    out["hub-text"] = diff("hub", "text")
    out["hub-text hit"] = diff("hub", "text", "hit")
    carries = out["hub-mismatched"]["low"] > 0 and out["hub-zeroed"]["low"] > 0
    beats = out["hub-t2t"]["low"] > 0
    out["carries the passage"] = carries
    out["beats the text summary"] = beats
    primary = "direct" if has_direct else ("oracle" if has_oracle else None)
    if has_oracle:
        out["hub-oracle"] = diff("hub", "oracle")
        out["hub-oracle hit"] = diff("hub", "oracle", "hit")
    if has_direct:
        out["hub-direct"] = diff("hub", "direct")
        out["hub-direct hit"] = diff("hub", "direct", "hit")
    if primary:
        d = out[f"hub-{primary}"]
        word = ("keeps quality" if d["low"] > MARGIN else
                "loses quality" if d["high"] < 0 else "inconclusive")
        out["primary"] = {"against": primary, "word": word}
    if not carries:
        out["verdict"] = "fails: does not carry the passage"
    elif not beats:
        out["verdict"] = "carries the passage, does not beat the text summary"
    elif primary:
        out["verdict"] = f"carries and beats the summary; against {primary}: {out['primary']['word']}"
    else:
        out["verdict"] = "carries and beats the summary"
    return out


def needed(has_oracle, has_direct):
    arms = ["hub", "mismatched", "zeroed", "text", "t2t"]
    if has_oracle:
        arms.append("oracle")
    if has_direct:
        arms.append("direct")
    return arms


def mismatch_index(rows, index):
    """The next item with a different passage (latent_compare.run.mismatch_index)."""
    for step in range(1, len(rows)):
        other = (index + step) % len(rows)
        if rows[other]["passage"].strip() != rows[index]["passage"].strip():
            return other
    raise ValueError("Every item has the same passage, so there is no mismatched control.")


# Torch part ----------------------------------------------------------------
def check_pivots(batches):
    """Each intermediate model must hold the same tokens on both sides of it, or the next
    mapper's positions would point at tokens the previous one never wrote."""
    import torch
    for into, out_of in zip(batches, batches[1:]):
        same = (into.receiver_ids.shape == out_of.sender_ids.shape
                and torch.equal(into.receiver_ids, out_of.sender_ids)
                and torch.equal(into.receiver_mask, out_of.sender_mask))
        if not same:
            raise ValueError("Two hops kept different tokens of an intermediate model for this document.")


def run_route(models, mappers, batches, start=0, zero_sender=False):
    """Keys and values (at the last model's scale, keys before RoPE) after the hops from
    `start` on. The model at `start` prefills its side of batches[start]; every later cache
    is a mapper's prediction. start=len(mappers)-1 is the oracle arm."""
    import torch

    from latent_transfer.kv import prefill
    first = batches[start]
    cache = prefill(models[start], first.sender_ids, first.sender_mask)
    keys, values = cache.keys, cache.values
    if zero_sender:
        keys = [torch.zeros_like(k) for k in keys]
        values = [torch.zeros_like(v) for v in values]
    for hop in range(start, len(mappers)):
        batch, mapper = batches[hop], mappers[hop]
        embeds = models[hop + 1].get_input_embeddings()(batch.receiver_ids)
        cuda = embeds.device.type == "cuda"
        # As TransferPair.predict: fp32 mapper weights, bf16 compute on the GPU.
        with torch.autocast("cuda", dtype=torch.bfloat16, enabled=cuda):
            raw = mapper(embeds, batch.receiver_mask, keys, values, batch.sender_pos,
                         batch.cross_allowed & batch.sender_mask.bool()[:, None, :])
        keys, values = mapper.scaled(*raw)
    return keys, values


def answer_from(model, tokenizer, keys, values, mask, suffix, eos):
    import torch

    from latent_transfer.kv import build_cache, greedy_after_cache
    cache = build_cache(model, keys, values)
    ids = torch.tensor([tokenizer(suffix, add_special_tokens=False)["input_ids"]], device=mask.device)
    tokens = greedy_after_cache(model, cache, mask, ids, MAX_NEW_TOKENS, eos)
    return tokenizer.decode(tokens, skip_special_tokens=True).strip()


class Route:
    """The models, tokenizers and registered mappers of one route, each model loaded once."""

    def __init__(self, names, device="cuda", direct=True):
        import torch
        from transformers import AutoTokenizer

        from latent_compare.models import MAPPERS, MODELS
        from latent_transfer.align import RULE_RAW
        from latent_transfer.data import end_ids
        from latent_transfer.kv import model_shape
        from latent_transfer.mapper import Mapper, init_weights
        from latent_transfer.pair import load_model

        self.names, self.device = list(names), device
        self.tokenizers, self.models = {}, {}
        for name in dict.fromkeys(self.names):
            self.tokenizers[name] = AutoTokenizer.from_pretrained(MODELS[name]["id"])
            self.models[name] = load_model(MODELS[name]["id"], device)

        def mapper_for(sender, receiver):
            spec = MAPPERS.get((sender, receiver))
            if spec is None:
                raise ValueError(f"No registered mapper for {sender} -> {receiver}.")
            state = torch.load(os.path.expanduser(spec["checkpoint"]), map_location="cpu", weights_only=True)
            if state["id"] != spec["id"]:
                raise ValueError(f"{spec['checkpoint']} is {state['id']}, not the registered {spec['id']}.")
            if (state["sender"], state["receiver"]) != (MODELS[sender]["id"], MODELS[receiver]["id"]):
                raise ValueError(f"{spec['checkpoint']} is for {state['sender']} -> {state['receiver']}.")
            config = {k: v for k, v in state["config"].items() if k != "receiver_embed_dim"}
            s_model, r_model = self.models[sender], self.models[receiver]
            mapper = init_weights(Mapper(model_shape(s_model), model_shape(r_model),
                                         receiver_embed_dim=r_model.get_input_embeddings().embedding_dim, **config))
            mapper.load_state_dict(state["mapper"])
            mapper.to(device).eval()
            return mapper, {"pair": f"{sender}>{receiver}", "id": state["id"],
                            "alignment": state.get("alignment", RULE_RAW)}

        built = [mapper_for(s, r) for s, r in legs_of(self.names)]
        self.mappers = [m for m, _ in built]
        self.legs = [info for _, info in built]
        self.rule = one_rule(info["alignment"] for info in self.legs)
        self.direct = None
        if direct and len(self.legs) > 1 and (self.names[0], self.names[-1]) in MAPPERS:
            mapper, info = mapper_for(self.names[0], self.names[-1])
            if info["alignment"] != self.rule:
                raise ValueError("The direct mapper uses another alignment rule than the route.")
            self.direct, self.direct_leg = mapper, info
        self.eos = end_ids(self.tokenizers[self.names[-1]])

    def batches(self, document, names=None):
        from latent_transfer.batch import make_pair
        names = names or self.names
        out = [make_pair(self.tokenizers[s], self.tokenizers[r], [document], MAX_TOKENS, self.rule).to(self.device)
               for s, r in legs_of(names)]
        check_pivots(out)
        return out

    def models_of(self, names=None):
        return [self.models[n] for n in (names or self.names)]

    def answer(self, keys, values, batch, suffix):
        last = self.names[-1]
        return answer_from(self.models[last], self.tokenizers[last], keys, values, batch.receiver_mask, suffix, self.eos)

    def route_answer(self, document, suffix, start=0, zero_sender=False):
        batches = self.batches(document)
        keys, values = run_route(self.models_of(), self.mappers, batches, start, zero_sender)
        return self.answer(keys, values, batches[-1], suffix)

    def direct_answer(self, document, suffix):
        names = [self.names[0], self.names[-1]]
        batches = self.batches(document, names)
        keys, values = run_route(self.models_of(names), [self.direct], batches)
        return self.answer(keys, values, batches[-1], suffix)

    def text_answer(self, document, suffix):
        """The last model reads the document, cut as the last hop cuts it (L5's text_m2b)."""
        from latent_transfer.kv import prefill
        batch = self.batches(document, self.names[-2:])[-1]
        own = prefill(self.models[self.names[-1]], batch.receiver_ids, batch.receiver_mask)
        return self.answer(own.keys, own.values, batch, suffix)


def digest(ids):
    return hashlib.sha256("\n".join(ids).encode()).hexdigest()[:16]


def run(route_key, out, compare_root, limit=None):
    import torch

    from latent_compare.stats import score
    from latent_transfer.data import doc_text, question_suffix
    names = ROUTES[route_key]["models"]
    rows = json.load(open(os.path.join(compare_root, "items.json")))["main"]
    if limit:
        rows = rows[:limit]
    summaries = json.load(open(os.path.join(compare_root, "summaries", f"{names[0]}.json")))["summaries"]
    target = os.path.join(out, f"{route_key}{'-' + str(limit) if limit else ''}.json")
    os.makedirs(out, exist_ok=True)
    data = json.load(open(target)) if os.path.exists(target) else None
    route = Route(names)
    head = {"route": route_key, "models": names, "legs": route.legs, "rule": route.rule,
            "direct": route.direct_leg if route.direct is not None else None,
            "items": len(rows), "itemsDigest": digest([r["id"] for r in rows]), "maxTokens": MAX_TOKENS}
    if data is None or {k: data.get(k) for k in head} != head:
        data = {**head, "results": {}}
    results = data["results"]
    started, todo = time.time(), [i for i, r in enumerate(rows) if r["id"] not in results]
    with torch.no_grad():
        for count, index in enumerate(todo, 1):
            item = rows[index]
            document, suffix = doc_text(item["passage"]), question_suffix(item["question"])
            donor = doc_text(rows[mismatch_index(rows, index)]["passage"])
            record = {}

            def put(arm, work):
                begin = time.perf_counter()
                try:
                    reply = work()
                    record[arm] = {"answer": reply, **score(reply, item), "ms": round((time.perf_counter() - begin) * 1000)}
                except Exception as error:  # a failed arm is recorded and counted, never scored as zero
                    record[arm] = {"error": f"{type(error).__name__}: {error}"}

            put("hub", lambda: route.route_answer(document, suffix))
            put("mismatched", lambda: route.route_answer(donor, suffix))
            put("zeroed", lambda: route.route_answer(document, suffix, zero_sender=True))
            if len(route.mappers) > 1:
                put("oracle", lambda: route.route_answer(document, suffix, start=len(route.mappers) - 1))
            if route.direct is not None:
                put("direct", lambda: route.direct_answer(document, suffix))
            put("text", lambda: route.text_answer(document, suffix))
            summary = summaries.get(item["id"]) or {}

            def t2t():
                if "summary" not in summary:
                    raise ValueError("The first model's saved summary of this item is missing.")
                return route.text_answer(doc_text(summary["summary"]), suffix)
            put("t2t", t2t)
            results[item["id"]] = record
            if count % 10 == 0 or count == len(todo):
                save(target, data)
                print(f"{route_key} {len(results)}/{len(rows)} items, {time.time() - started:.0f}s", flush=True)
    save(target, data)
    return target


def save(target, data):
    with open(target + ".tmp", "w", encoding="utf-8") as handle:
        json.dump(data, handle)
    os.replace(target + ".tmp", target)


def report(target):
    data = json.load(open(target))
    rows = {i: {a: v for a, v in arms.items() if "f1" in v} for i, arms in data["results"].items()}
    failed = sum(1 for arms in data["results"].values() for v in arms.values() if "error" in v)
    has_oracle = any("oracle" in a for a in data["results"].values())
    has_direct = data.get("direct") is not None
    out = verdict(rows, has_oracle, has_direct)
    if out["n"] < data["items"]:
        # The rule is fixed on every planned item: a failed or missing arm leaves no verdict.
        out["verdict"] = f"no verdict: {out['n']} of {data['items']} items have every arm"
    out.update({"route": data["route"], "models": data["models"], "legs": data["legs"], "failedArms": failed,
                "itemsRun": len(data["results"]), "itemsPlanned": data["items"]})
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--route", choices=sorted(ROUTES), required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--compare-root", default="~/l5-mappers/compare")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--report", action="store_true")
    args = parser.parse_args()
    out, root = os.path.expanduser(args.out), os.path.expanduser(args.compare_root)
    target = os.path.join(out, f"{args.route}{'-' + str(args.limit) if args.limit else ''}.json")
    if not args.report:
        target = run(args.route, out, root, args.limit)
    print(json.dumps(report(target), indent=1))


if __name__ == "__main__":
    main()
