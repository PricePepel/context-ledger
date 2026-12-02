"""A generalised hybrid matcher: the parent's hybrid arm plus switchable fixes.

With every option off it is graphsync.py's hybrid arm: entities linked exactly or through the graphs' own
alias facts, same scope and status, attribute names judged by embedding similarity >= tau, then one-to-one
greedy matching by score (a tiny bonus for an equal value).
"""
import json
import os
import re

import torch

import graphsync as G
from common import HERE, canon, vkey

STATUS_MOVES = {("open", "closed"), ("claimed", "verified"), ("claimed", "failed"), ("current", "superseded"),
                ("open", "verified"), ("open", "failed")}
NUM = re.compile(r"^-?\d+(\.\d+)?$")


def vclass(v):
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, (int, float)):
        return "num"
    if isinstance(v, list):
        return "list"
    if isinstance(v, dict):
        return "dict"
    if v is None:
        return "none"
    return "num" if NUM.match(str(v).strip()) else "str"


def values_compatible(a, b):
    """Rule check for a non-exact attribute match: same kind of value, and numbers within 10x of each other."""
    ca, cb = vclass(a), vclass(b)
    if ca != cb:
        return False
    if ca == "num":
        x, y = abs(float(a)), abs(float(b))
        if x and y and max(x, y) / min(x, y) > 10:
            return False
    return True


def related(s, r):
    """Equal value, or one side's value is in the other side's history (one is the older copy)."""
    sv, rv = vkey(s["value"]), vkey(r["value"])
    return sv == rv or rv in {vkey(h) for h in s.get("history") or []} or sv in {vkey(h) for h in r.get("history") or []}


def strip_the(text):
    return re.sub(r"^the ", "", text)


class LLMVerifier:
    """Yes/no check of an uncertain pair with a small local instruct model on CPU (cached on disk)."""

    def __init__(self, name="Qwen/Qwen2.5-1.5B-Instruct", dtype=torch.float32, with_values=True):
        self.name, self.with_values = name, with_values
        tag = name.replace("/", "_") + ("-v" if with_values else "")
        self.path = os.path.join(HERE, "cache", f"verify-{tag}.json")
        self.cache = json.load(open(self.path)) if os.path.exists(self.path) else {}
        self.model, self.dtype, self.calls, self.new = None, dtype, 0, 0

    def prompt(self, s, r):
        def side(x):
            v = x["value"] if isinstance(x["value"], str) else json.dumps(x["value"])
            return f'"{x["attribute"]}"' + (f" (value: {v[:80]})" if self.with_values else "")
        return (f'Two project notes are about the same thing, "{s["entity"]}" / "{r["entity"]}".\n'
                f'Note A field: {side(s)}\nNote B field: {side(r)}\n'
                'Do the two fields name the same property of it (one note may hold an older value)? '
                'Answer only yes or no.')

    def _load(self):
        from transformers import AutoModelForCausalLM, AutoTokenizer
        self.tok = AutoTokenizer.from_pretrained(self.name)
        self.tok.padding_side = "left"
        self.model = AutoModelForCausalLM.from_pretrained(self.name, dtype=self.dtype).eval()
        self.yes = [self.tok.encode(w, add_special_tokens=False)[0] for w in ("yes", "Yes")]
        self.no = [self.tok.encode(w, add_special_tokens=False)[0] for w in ("no", "No")]

    @torch.no_grad()
    def prefetch(self, pairs):
        todo = list(dict.fromkeys(p for p in (self.prompt(s, r) for s, r in pairs) if p not in self.cache))
        if not todo:
            return
        if self.model is None:
            self._load()
        for start in range(0, len(todo), 16):
            batch = todo[start:start + 16]
            texts = [self.tok.apply_chat_template([{"role": "user", "content": p}], tokenize=False,
                                                  add_generation_prompt=True) for p in batch]
            enc = self.tok(texts, return_tensors="pt", padding=True)
            logits = self.model(**enc).logits[:, -1].float()
            for p, row in zip(batch, logits):
                self.cache[p] = float(torch.logsumexp(row[self.yes], 0) - torch.logsumexp(row[self.no], 0))
            self.new += len(batch)
            if (start // 16) % 20 == 19:
                json.dump(self.cache, open(self.path, "w"))
                print("verified", self.new, "of", len(todo), flush=True)
        json.dump(self.cache, open(self.path, "w"))

    def __call__(self, s, r):
        self.calls += 1
        p = self.prompt(s, r)
        if p not in self.cache:
            self.prefetch([(s, r)])
        return self.cache[p] > 0


def match(sender, receiver, vec, tau, o=None, verifier=None, uncertain=None):
    """{sender index: receiver index}. o: dict of options (see OPTIONS). vec: attribute -> unit vector.

    uncertain: if a list is given, the (s, r) pairs that reached the verifier are appended to it.
    """
    o = o or {}
    sa, ra = G.aliases(sender), G.aliases(receiver)
    if o.get("alias_union"):
        both = {}
        for al in (sa, ra):
            for k, vs in al.items():
                both.setdefault(k, set()).update(vs)
        sa = ra = both
    norm = (lambda e: strip_the(canon(e))) if o.get("strip_the") else canon

    def names(e, al):
        return {norm(e)} | {norm(x) for x in al.get(e, ())}

    def keyof(x):
        return (norm(x["entity"]), canon(x["attribute"]), x["scope"], x["status"])

    multi = {}
    for graph in (sender, receiver):
        seen = {}
        for x in graph:
            seen[keyof(x)] = seen.get(keyof(x), 0) + 1
        for k, n in seen.items():
            if n > 1:
                multi[k] = True
    tau_low = o.get("tau_low", tau)
    rnames = [names(r["entity"], ra) for r in receiver]
    pairs = []
    for i, s in enumerate(sender):
        sn = names(s["entity"], sa)
        for j, r in enumerate(receiver):
            if s["scope"] != r["scope"]:
                continue
            if s["status"] != r["status"]:
                if not (o.get("status_flex") and "proposed" not in (s["status"], r["status"]) and
                        ((s["status"], r["status"]) in STATUS_MOVES or (r["status"], s["status"]) in STATUS_MOVES)):
                    continue
            if not (sn & rnames[j]):
                continue
            exact = canon(s["attribute"]) == canon(r["attribute"])
            sim = 1.0 if exact else float(vec[s["attribute"]] @ vec[r["attribute"]])
            if not exact and o.get("value_gate") and not values_compatible(s["value"], r["value"]):
                continue
            if o.get("set_rule") and (multi.get(keyof(s)) or multi.get(keyof(r))) and not related(s, r):
                continue
            ok = sim >= tau
            if not ok and verifier is not None and not exact and sim >= tau_low:
                if uncertain is not None:
                    uncertain.append((s, r))
                ok = verifier(s, r)
            if ok:
                bonus = 0.01 * (vkey(s["value"]) == vkey(r["value"]))
                if o.get("value_bonus"):
                    bonus += 0.005 * related(s, r) + 0.002 * (s["status"] == r["status"])
                pairs.append((sim + bonus, i, j))
    pairs.sort(reverse=True)
    used_s, used_r, out = set(), set(), {}
    for _, i, j in pairs:
        if i not in used_s and j not in used_r:
            used_s.add(i)
            used_r.add(j)
            out[i] = j
    return out


def bookkeeping(sender, receiver, matched):
    """The parent's counts, by fact id (origin) rather than list position."""
    where = {r["origin"]: j for j, r in enumerate(receiver)}
    out = {"right": 0, "duplicate": 0, "wrong_overwrite": 0}
    for i, s in enumerate(sender):
        j = matched.get(i)
        if j is None:
            out["duplicate" if s["origin"] in where else "right"] += 1
        elif receiver[j]["origin"] == s["origin"]:
            out["right"] += 1
        else:
            out["wrong_overwrite"] += 1
    return out
