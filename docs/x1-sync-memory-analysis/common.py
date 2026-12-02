"""Shared pieces for the graph-sync deep analysis (offline, CPU, synthetic data only).

Reuses the parent session's graphsync.py (perturbation, aliases, hybrid matcher) unchanged and adds:
  - a disk cache for attribute embeddings, per model and pooling;
  - a two-way receiver (receiver-only facts, and facts where the receiver is newer than the sender);
  - a sync applier that tracks what every record in the synced graph means (which fact) and its value;
  - reader-side scores: can a reader get each fact unambiguously and correctly from the synced graph?
"""
import json
import os
import random
import re
import sys
import zlib

import torch

# The X1 session's graph-sync folder: graphsync.py (the parent's matcher and perturbations), graphs.json
# (the 11 memories as graphs), pair.json (the real two-writer pair) and sync-rows-hybrid.json. These hold
# model-written records, so they are not in Git; without them the Python scripts here cannot run.
GRAPHSYNC_DIR = os.environ.get("X1_GRAPHSYNC", "/mnt/c/Users/Asus/AppData/Local/Temp/claude/1f5c07d4d467b48c/"
                               "85b694f9-7722-47c6-ab67-3948f9485b77/scratchpad/graphsync")
sys.path.insert(0, GRAPHSYNC_DIR)
import graphsync as G  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
HF = os.path.expanduser("~/.cache/huggingface/hub")


def load_graphs():
    return json.load(open(os.path.join(GRAPHSYNC_DIR, "graphs.json")))


def canon(x):
    return G.canon(x if not isinstance(x, (dict, list)) else json.dumps(x, sort_keys=True))


def vkey(v):
    """A value as a comparable key (numbers and their strings agree)."""
    return canon(v)


# ---------------------------------------------------------------- embeddings with a disk cache
class CachedEmbedder:
    """Attribute-name embeddings. pooling: 'eol' (PromptEOL last token, as graphsync.py) or 'mean'."""

    def __init__(self, name="Qwen/Qwen2.5-1.5B-Instruct", pooling="eol", dtype=torch.float32):
        self.name, self.pooling, self.dtype = name, pooling, dtype
        self.path = os.path.join(HERE, "cache", f"emb-{name.replace('/', '_')}-{pooling}.pt")
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        self.cache = torch.load(self.path) if os.path.exists(self.path) else {}
        self.model = None

    def _load(self):
        from transformers import AutoModelForCausalLM, AutoTokenizer
        self.tok = AutoTokenizer.from_pretrained(self.name)
        self.tok.padding_side = "left"
        if self.tok.pad_token is None:
            self.tok.pad_token = self.tok.eos_token
        self.model = AutoModelForCausalLM.from_pretrained(self.name, dtype=self.dtype).eval()

    @torch.no_grad()
    def __call__(self, texts):
        todo = [t for t in dict.fromkeys(texts) if t not in self.cache]
        if todo:
            if self.model is None:
                self._load()
            for start in range(0, len(todo), 16):
                batch = todo[start:start + 16]
                if self.pooling == "eol":
                    prompts = [f'This phrase: "{t}" means in one word: "' for t in batch]
                else:
                    prompts = list(batch)
                enc = self.tok(prompts, return_tensors="pt", padding=True)
                hs = self.model(**enc, output_hidden_states=True).hidden_states[-1].float()
                if self.pooling == "eol":
                    h = hs[:, -1]
                else:
                    m = enc["attention_mask"].unsqueeze(-1).float()
                    h = (hs * m).sum(1) / m.sum(1)
                for t, v in zip(batch, torch.nn.functional.normalize(h, dim=-1)):
                    self.cache[t] = v
            torch.save(self.cache, self.path)
        return torch.stack([self.cache[t] for t in texts])


# ---------------------------------------------------------------- receivers
def perturb_one_way(sender, services, seed, synonyms=None):
    """The parent's receiver: a subset of the sender, older, renamed. Optional synonym table override."""
    if synonyms is None:
        return G.perturb(sender, services, seed)
    saved = G.SYNONYMS
    G.SYNONYMS = synonyms
    try:
        return G.perturb(sender, services, seed)
    finally:
        G.SYNONYMS = saved


def two_way(records, services, seed, synonyms=None, own=0.15, newer=0.15):
    """A fairer receiver for a real two-writer sync.

    Starting from one writer's graph (the full truth):
      - `own` of the facts are known only to the receiver (removed from the sender);
      - `newer` of the facts that have a history are newer on the receiver: the sender holds the previous
        value (its history shortened by one), the receiver holds the current one;
      - the rest goes through the parent's perturbation (drops, stale, renames) for the receiver.
    Every record keeps `origin` (the fact id). Truth is the full original graph.
    """
    rng = random.Random(seed ^ 0x5EED)
    truth = [dict(r, origin=i) for i, r in enumerate(records)]
    own_ids = {i for i in range(len(records)) if rng.random() < own}
    newer_ids = {i for i, r in enumerate(records) if i not in own_ids and r.get("history") and rng.random() < newer}
    sender = []
    for i, r in enumerate(truth):
        if i in own_ids:
            continue
        s = dict(r)
        if i in newer_ids:
            s["value"], s["history"], s["stale"] = r["history"][-1], list(r["history"][:-1]), True
        sender.append(s)
    # The receiver: perturb the full truth, then make sure own facts are present and newer facts current.
    rec = perturb_one_way([{k: v for k, v in r.items() if k != "origin"} for r in truth], services, seed, synonyms)
    present = {r["origin"] for r in rec}
    for r in rec:
        if r["origin"] in newer_ids:
            r["value"], r["stale"] = truth[r["origin"]]["value"], False
        elif r.get("stale"):
            r["history"] = list(truth[r["origin"]]["history"][:-1])  # a real stale copy lacks the last change
    for r in rec:  # a stale status: the receiver never heard that the item was closed or checked
        if r["origin"] not in newer_ids and r["status"] in ("closed", "verified", "failed") and rng.random() < 0.3:
            r["status"], r["stale"] = ("open" if r["status"] == "closed" else "claimed"), True
            r["value_status_stale"] = True
    for i in sorted(own_ids - present):
        rec.append(dict(truth[i]))  # receiver-only facts the perturbation had dropped: put them back
    return sender, rec, truth


# ---------------------------------------------------------------- applying a sync and reading the result
def same_set_key(a, b):
    return (canon(a["entity"]), canon(a["attribute"]), a["scope"], a["status"]) == \
           (canon(b["entity"]), canon(b["attribute"]), b["scope"], b["status"])


def apply_sync(sender, receiver, matched, truth_by_origin, policy="sender"):
    """The receiver's graph after the delta. Each record: {meaning, value, history, stamp}.

    meaning is the fact the record's name denotes (its origin). When a matched update moves a value between
    two records of the same set-valued key (two open release blockers of one project), the record now
    simply holds the other member, so its meaning follows the value (a harmless swap, not a loss).
    policy: 'sender' (a matched update always overwrites) or 'history' (keep the receiver's value when the
    sender's value is in the receiver's history, i.e. the sender is the stale one).
    """
    out = [{"meaning": r["origin"], "value": r["value"], "status": r["status"],
            "history": list(r.get("history") or []), "stamp": 0} for r in receiver]
    sent = []
    for i, s in enumerate(sender):
        j = matched.get(i)
        if j is None:
            out.append({"meaning": s["origin"], "value": s["value"], "status": s["status"],
                        "history": list(s.get("history") or []), "stamp": 1})
            sent.append(i)
            continue
        r = out[j]
        if vkey(r["value"]) == vkey(s["value"]) and r["status"] == s["status"]:
            if receiver[j]["origin"] != s["origin"] and same_set_key(truth_by_origin[receiver[j]["origin"]], truth_by_origin[s["origin"]]):
                r["meaning"] = s["origin"]
            continue
        if policy == "history" and vkey(s["value"]) in {vkey(h) for h in r["history"]}:
            continue  # the receiver already moved past the sender's value; nothing to send
        sent.append(i)
        moved_within_set = receiver[j]["origin"] != s["origin"] and \
            same_set_key(truth_by_origin[receiver[j]["origin"]], truth_by_origin[s["origin"]])
        r.update(value=s["value"], status=s["status"], history=list(s.get("history") or []), stamp=1)
        if moved_within_set:
            r["meaning"] = s["origin"]
    return out, sent


def read_scores(graph, truth):
    """Reader-side outcome for every true fact.

    strict   right only if every record that denotes the fact carries the true value (no guessing needed)
    newest   a reader that takes the most recently synced record (ties between different values: half)
    history  a reader that drops any value another record lists in its history, then guesses among the rest
    Also: missing, conflict (records disagree), wrong-only (no record has the true value), records per fact.
    """
    by = {}
    for rec in graph:
        by.setdefault(rec["meaning"], []).append(rec)
    out = {"facts": len(truth), "strict": 0.0, "newest": 0.0, "history": 0.0,
           "missing": 0, "conflict": 0, "wrong_only": 0, "redundant": 0, "records": len(graph)}
    for f in truth:
        recs = by.get(f["origin"], [])
        fact = lambda x: (vkey(x["value"]), x["status"])
        want = fact(f)
        vals = [fact(r) for r in recs]
        if not recs:
            out["missing"] += 1
            continue
        if len(recs) > 1:
            out["redundant"] += 1
        distinct = set(vals)
        if distinct == {want}:
            out["strict"] += 1
        elif want in distinct:
            out["conflict"] += 1
        else:
            out["wrong_only"] += 1
        top = max(r["stamp"] for r in recs)
        newest = {fact(r) for r in recs if r["stamp"] == top}
        out["newest"] += (want in newest) / len(newest)
        superseded = {vkey(h) for r in recs for h in r["history"]}
        alive = {v for v in distinct if v[0] not in superseded and v[1] not in superseded} or distinct
        out["history"] += (want in alive) / len(alive)
    return out


def render(r):
    return G.render(r)


def tokens_of(records):
    return sum(len(render(r)) for r in records) / 4
