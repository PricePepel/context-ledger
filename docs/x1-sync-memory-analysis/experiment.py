"""Parts 1b and 1c: append-all baseline, a reader-side metric, cheap fixes, and a fairer split.

Usage: python experiment.py [--objective reader|oneway] [--llm] [--models]
Writes results.json next to this file. Everything is offline on CPU, on the 11 synthetic X1 memories that
existed on 2026-11-30 (6 written by Astra, 5 by Fable).

--objective says what the fair split tunes tau for:
  reader (default)  what a reader gets right (strict) in the two-way test with the history policy, on a
                    two-way dev set, tau from 0.5 to 0.95
  oneway            one-way right answers minus twice the wrong overwrites, on a one-way dev set, tau from
                    0.6 to 0.95

The two committed result files:
  results-first-run.json     `--objective oneway`, run before the arms all_rules and all_rules+value_link
                             and the value_link option existed, so it has 6 arms
  results-verifier-run.json  `--llm --models` (objective reader)
The oneway branch was written back in from the session's record of the change between the two runs. It
has not been run again since: torch stopped being available on the machine (see the report's Limits).
"""
import collections
import json
import os
import sys
import time
import zlib

import numpy as np

import graphsync as G
from common import (HERE, CachedEmbedder, apply_sync, canon, load_graphs, perturb_one_way, read_scores,
                    tokens_of, two_way, vkey)
import matcher as M

# Synonym families split in two folds (each family stays whole, so a held-out fold has renames the
# threshold never saw). Fold A carries port/timeout/batch/cluster/ticket; fold B cache/rate/workers/issue.
FAMILIES_A = ["port", "timeout", "batch size", "cluster", "ticket", "vendor", "sales engineer", "region",
              "deploy freeze", "deployment freeze", "migrated shards"]
FAMILIES_B = ["cache size", "rate limit", "worker limit", "maximum concurrent workers", "issue", "account manager",
              "release blocker", "region decision", "fix", "pending shards", "shards pending before release"]
SYN_A = {k: G.SYNONYMS[k] for k in FAMILIES_A}
SYN_B = {k: G.SYNONYMS[k] for k in FAMILIES_B}
assert set(SYN_A) | set(SYN_B) == set(G.SYNONYMS) and not set(SYN_A) & set(SYN_B)

def vb_match(sender, receiver, vec, tau, o, verifier=None, uncertain=None):
    """The matcher; with o['value_bonus'] a value-aware tie-break with real weight (equal value +0.10,
    one side's value in the other's history +0.05, same status +0.01) instead of the parent's +0.01."""
    if not o.get("value_bonus"):
        return M.match(sender, receiver, vec, tau, o, verifier, uncertain)
    return _rerank(sender, receiver, vec, tau, o, verifier, uncertain)


def _rerank(sender, receiver, vec, tau, o, verifier, uncertain):
    sa, ra = G.aliases(sender), G.aliases(receiver)
    norm = (lambda e: M.strip_the(canon(e))) if o.get("strip_the") else canon
    names = lambda e, al: {norm(e)} | {norm(x) for x in al.get(e, ())}
    keyof = lambda x: (norm(x["entity"]), canon(x["attribute"]), x["scope"], x["status"])
    multi = {}
    ent_count = [collections.Counter(), collections.Counter()]
    for gi, graph in enumerate((sender, receiver)):
        seen = collections.Counter(keyof(x) for x in graph)
        multi.update({k: True for k, n in seen.items() if n > 1})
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
                        ((s["status"], r["status"]) in M.STATUS_MOVES or (r["status"], s["status"]) in M.STATUS_MOVES)):
                    continue
            if not (sn & rnames[j]):
                continue
            exact = canon(s["attribute"]) == canon(r["attribute"])
            sim = 1.0 if exact else float(vec[s["attribute"]] @ vec[r["attribute"]])
            if not exact and o.get("value_gate") and not M.values_compatible(s["value"], r["value"]):
                continue
            if o.get("set_rule") and (multi.get(keyof(s)) or multi.get(keyof(r))) and not M.related(s, r):
                continue
            if o.get("value_link") and not exact and not M.related(s, r):
                continue  # a renamed attribute may update in place only if the values show it is the same fact
            ok = sim >= tau
            if not ok and verifier is not None and not exact and sim >= tau_low:
                if uncertain is not None:
                    uncertain.append((s, r))
                ok = verifier(s, r)
            if ok:
                eq = vkey(s["value"]) == vkey(r["value"])
                bonus = 0.10 * eq + 0.05 * (M.related(s, r) and not eq) + 0.01 * (s["status"] == r["status"])
                pairs.append((sim + bonus, i, j))
    pairs.sort(reverse=True)
    used_s, used_r, out = set(), set(), {}
    for _, i, j in pairs:
        if i not in used_s and j not in used_r:
            used_s.add(i)
            used_r.add(j)
            out[i] = j
    return out


def exact_match(sender, receiver):
    return G.match(sender, receiver, "exact", None, None)


def reader_view(receiver, truth_by):
    """The receiver as the reader sees it: a 'code name' record is the same fact as the sender's
    description record (written the other way round), and a stale copy lacks the last change in history."""
    out = []
    for r in receiver:
        t = truth_by[r["origin"]]
        rr = dict(r)
        if r["attribute"] == "code name" and t["attribute"] != "code name":
            rr["value"] = t["value"]
        out.append(rr)
    return out


def one_way_case(g, services, seed, synonyms=None):
    sender = [dict(r, origin=i) for i, r in enumerate(g["records"])]
    receiver = perturb_one_way(g["records"], services, seed, synonyms)
    for r in receiver:
        if r.get("stale"):
            r["history"] = list(sender[r["origin"]]["history"][:-1])
    return sender, receiver, sender


ARMS = {
    "hybrid": {},
    "+strip_the": {"strip_the": True},
    "+value_tiebreak": {"strip_the": True, "value_bonus": True},
    "+value_gate": {"strip_the": True, "value_bonus": True, "value_gate": True},
    "+set_rule": {"strip_the": True, "value_bonus": True, "set_rule": True},
    "+status_flex": {"strip_the": True, "value_bonus": True, "status_flex": True},
    "all_rules": {"strip_the": True, "value_bonus": True, "value_gate": True, "status_flex": True, "set_rule": True},
    "all_rules+value_link": {"strip_the": True, "value_bonus": True, "value_gate": True, "status_flex": True,
                             "set_rule": True, "value_link": True},
}


def run_matcher(sender, receiver, vec, tau, opts, verifier=None, uncertain=None):
    if opts == "exact":
        return exact_match(sender, receiver)
    return vb_match(sender, receiver, vec, tau, opts, verifier, uncertain)


def evaluate(cases, vec, arm, tau, opts, policy="sender", verifier=None):
    """Bookkeeping and reader scores, summed over cases. cases: list of (graph name, sender, receiver, truth)."""
    tot = collections.Counter()
    uncertain_total = 0
    for name, sender, receiver, truth in cases:
        truth_by = {t["origin"]: t for t in truth}
        whole = tokens_of(sender)
        if arm == "whole":
            graph = [{"meaning": s["origin"], "value": s["value"], "status": s["status"], "history": list(s.get("history") or []), "stamp": 1}
                     for s in sender]
            sent = list(range(len(sender)))
            bk = {"right": len(sender), "duplicate": 0, "wrong_overwrite": 0}
        elif arm == "append_all":
            rv = reader_view(receiver, truth_by)
            graph = [{"meaning": r["origin"], "value": r["value"], "status": r["status"], "history": list(r.get("history") or []), "stamp": 0} for r in rv]
            graph += [{"meaning": s["origin"], "value": s["value"], "status": s["status"], "history": list(s.get("history") or []), "stamp": 1} for s in sender]
            sent = list(range(len(sender)))
            where = {r["origin"] for r in receiver}
            dup = sum(1 for s in sender if s["origin"] in where)
            bk = {"right": len(sender) - dup, "duplicate": dup, "wrong_overwrite": 0}
        else:
            unc = []
            m = run_matcher(sender, receiver, vec, tau, opts, verifier, unc)
            uncertain_total += len(unc)
            bk = M.bookkeeping(sender, receiver, m)
            graph, sent = apply_sync(sender, reader_view(receiver, truth_by), m, truth_by, policy)
        rs = read_scores(graph, truth)
        for k, v in bk.items():
            tot[k] += v
        for k, v in rs.items():
            tot["r_" + k] += v
        tot["sender_facts"] += len(sender)
        tot["sent_tokens"] += tokens_of([sender[i] for i in sent])
        tot["whole_tokens"] += whole
        tot["truth_tokens"] += tokens_of(truth)
        tot["graph_records"] += len(graph)
        tot["truth_facts"] += len(truth)
        tot["runs"] += 1
    n, f = tot["sender_facts"], tot["truth_facts"]
    return {
        "arm": arm, "tau": tau, "policy": policy, "runs": tot["runs"],
        "right": round(tot["right"] / n, 4), "duplicate": round(tot["duplicate"] / n, 4),
        "wrong_overwrite": round(tot["wrong_overwrite"] / n, 4),
        "delta": round(tot["sent_tokens"] / tot["whole_tokens"], 3),
        "reader_strict": round(tot["r_strict"] / f, 4), "reader_newest": round(tot["r_newest"] / f, 4),
        "reader_history": round(tot["r_history"] / f, 4),
        "missing": round(tot["r_missing"] / f, 4), "conflict": round(tot["r_conflict"] / f, 4),
        "wrong_only": round(tot["r_wrong_only"] / f, 4),
        "records_per_fact": round(tot["graph_records"] / f, 3),
        "verifier_checks": uncertain_total,
    }


def objective_score(cases, vec, opts, tau, objective, verifier=None):
    """What tau is tuned for (see the module docstring)."""
    if objective == "oneway":
        r = evaluate(cases, vec, "m", tau, opts, verifier=verifier)
        return r["right"] - 2 * r["wrong_overwrite"]
    return evaluate(cases, vec, "m", tau, opts, "history", verifier=verifier)["reader_strict"]


def tune(cases, vec, opts, taus, objective="reader", verifier=None):
    """Pick tau on dev cases. A tie goes to the lowest tau, so a flat curve reports the bottom of the grid."""
    best = None
    for tau in taus:
        score = objective_score(cases, vec, opts, tau, objective, verifier)
        if best is None or score > best[0]:
            best = (score, tau)
    return best[1]


def main():
    t0 = time.time()
    data = load_graphs()
    services = data["services"]
    graphs = data["graphs"]
    attrs = sorted({r["attribute"] for g in graphs for r in g["records"]} |
                   {v for vs in G.SYNONYMS.values() for v in vs} | set(G.SYNONYMS) | {"code name"})
    models = [("Qwen/Qwen2.5-1.5B-Instruct", "eol")]
    if "--models" in sys.argv:
        models += [("Qwen/Qwen2.5-1.5B-Instruct", "mean"),
                   ("Qwen/Qwen2.5-0.5B-Instruct", "eol")]
    vecs = {}
    for name, pooling in models:
        import torch
        emb = CachedEmbedder(name, pooling, dtype=torch.float32 if "3B" not in name else torch.bfloat16)
        vecs[(name, pooling)] = {a: v.numpy().astype(np.float32) for a, v in zip(attrs, emb(attrs))}
        print("embedded", name, pooling, round(time.time() - t0), flush=True)
    vec = vecs[models[0]]
    results = {"elapsed": None}

    # Cases. In-sample: all graphs, the full synonym table (the parent's setup).
    seed_of = lambda g, s: zlib.crc32(f"{g['name']}:{s}".encode())
    one_all = [(g["name"],) + one_way_case(g, services, seed_of(g, s)) for g in graphs for s in range(3)]
    two_all = [(g["name"],) + two_way(g["records"], services, seed_of(g, s)) for g in graphs for s in range(3)]
    objective = sys.argv[sys.argv.index("--objective") + 1] if "--objective" in sys.argv else "reader"
    if objective not in ("reader", "oneway"):
        raise SystemExit("--objective must be reader or oneway")
    taus = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95] if objective == "reader" else \
        [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]

    # 1b. Append-all baseline and reader metric, one-way and two-way.
    base = []
    for label, cases in (("one_way", one_all), ("two_way", two_all)):
        for arm, tau, opts, policy in [("whole", None, None, "sender"), ("append_all", None, None, "sender"),
                                       ("exact", None, "exact", "sender"), ("hybrid", 0.7, {}, "sender"),
                                       ("hybrid", 0.8, {}, "sender")]:
            r = evaluate(cases, vec, arm, tau, opts, policy)
            base.append(dict(r, test=label))
    results["baseline"] = base
    print("baseline done", round(time.time() - t0), flush=True)

    # 1c-i. Fixes, in-sample (same data as the parent, tau from the grid), one-way and two-way.
    fixes = []
    for label, cases in (("one_way", one_all), ("two_way", two_all)):
        for arm, opts in ARMS.items():
            for tau in (0.7, 0.8):
                for policy in (("sender", "history") if label == "two_way" else ("sender",)):
                    fixes.append(dict(evaluate(cases, vec, arm, tau, opts, policy), test=label))
    results["fixes_in_sample"] = fixes
    print("fixes done", round(time.time() - t0), flush=True)

    # 1c-ii. Fair split: tune tau on (one writer's graphs, synonym fold X), test on (other writer, fold Y).
    split = []
    for dev_w, test_w, dev_syn, test_syn, tag in (("astra", "fable", SYN_A, SYN_B, "A->F"),
                                                  ("fable", "astra", SYN_B, SYN_A, "F->A")):
        dev = [(g["name"],) + (two_way(g["records"], services, seed_of(g, s), dev_syn) if objective == "reader"
                               else one_way_case(g, services, seed_of(g, s), dev_syn))
               for g in graphs if g["name"].startswith(dev_w) for s in range(3)]
        test = [(g["name"],) + one_way_case(g, services, seed_of(g, s), test_syn)
                for g in graphs if g["name"].startswith(test_w) for s in range(3)]
        test2 = [(g["name"],) + two_way(g["records"], services, seed_of(g, s), test_syn)
                 for g in graphs if g["name"].startswith(test_w) for s in range(3)]
        for (mname, pooling), v in vecs.items():
            for arm, opts in ARMS.items():
                if (mname, pooling) != models[0] and arm not in ("hybrid", "all_rules+value_link"):
                    continue
                tau = tune(dev, v, opts, taus, objective)
                insample_best = max(taus, key=lambda t: objective_score(test2 if objective == "reader" else test,
                                                                        v, opts, t, objective))
                r = evaluate(test, v, arm, tau, opts)
                r2 = evaluate(test2, v, arm, tau, opts, "history")
                split.append(dict(r, split=tag, model=f"{mname.split('/')[-1]}:{pooling}", tuned_tau=tau,
                                  oracle_tau=insample_best, two_way_reader_strict=r2["reader_strict"],
                                  two_way_reader_history=r2["reader_history"], two_way_delta=r2["delta"]))
        for arm in ("whole", "append_all", "exact"):
            r = evaluate(test, vec, arm, None, "exact" if arm == "exact" else None)
            r2 = evaluate(test2, vec, arm, None, "exact" if arm == "exact" else None)
            split.append(dict(r, split=tag, model="-", tuned_tau=None, oracle_tau=None,
                              two_way_reader_strict=r2["reader_strict"], two_way_reader_history=r2["reader_history"],
                              two_way_delta=r2["delta"]))
        print("split", tag, round(time.time() - t0), flush=True)

        # 1c-iii. Verification of uncertain pairs only: accept >= tau_high, reject < tau_low, check between.
        if "--llm" in sys.argv:
            rule = {"strip_the": True, "value_bonus": True, "status_flex": True, "set_rule": True}
            for vname, ver in (("llm-1.5B", M.LLMVerifier("Qwen/Qwen2.5-1.5B-Instruct")), ("rule", None)):
                for lo, hi in ((0.6, 0.9), (0.5, 0.9)):
                    opts = dict(rule, tau_low=lo)
                    if ver is None:
                        opts["value_gate"] = True
                        opts["value_link"] = True
                        r = evaluate(test, vec, "verify", lo, opts)
                        r2 = evaluate(test2, vec, "verify", lo, opts, "history")
                    else:
                        # Collect the uncertain pairs first, check them in batches, then score.
                        pend = []
                        rec = lambda s_, r_: pend.append((s_, r_)) or False
                        for _, s_, r_, t_ in test + test2:
                            vb_match(s_, r_, vec, hi, opts, rec)
                        ver.prefetch(pend)
                        r = evaluate(test, vec, "verify", hi, opts, verifier=ver)
                        r2 = evaluate(test2, vec, "verify", hi, opts, "history", verifier=ver)
                    split.append(dict(r, split=tag, model=vname, tuned_tau=f"{lo}-{hi}", oracle_tau=None,
                                      two_way_reader_strict=r2["reader_strict"],
                                      two_way_reader_history=r2["reader_history"], two_way_delta=r2["delta"],
                                      llm_new_calls=getattr(ver, "new", 0)))
                    print("verify", tag, vname, lo, hi, round(time.time() - t0), flush=True)
    results["fair_split"] = split
    results["elapsed"] = round(time.time() - t0)
    json.dump(results, open(os.path.join(HERE, "results.json"), "w"), indent=1)
    print("done", results["elapsed"])


if __name__ == "__main__":
    main()
