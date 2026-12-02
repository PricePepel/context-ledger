"""Part 1a: every remaining duplicate and wrong overwrite of the hybrid arm, with its cause.

Reproduces the parent's hybrid arm (same graphs, seeds, perturbation, Qwen2.5-1.5B PromptEOL attribute
embeddings) and labels each error. Writes buckets.json. Usage: python buckets.py
"""
import collections
import json
import os
import zlib

import graphsync as G
from common import HERE, CachedEmbedder, canon, load_graphs, vkey
from matcher import match, bookkeeping


def main():
    data = load_graphs()
    emb = CachedEmbedder()
    attrs = sorted({r["attribute"] for g in data["graphs"] for r in g["records"]} |
                   {v for vs in G.SYNONYMS.values() for v in vs} | set(G.SYNONYMS) | {"code name"})
    vec = dict(zip(attrs, emb(attrs)))
    parent = json.load(open(os.path.join(G.__file__.rsplit("/", 1)[0], "sync-rows-hybrid.json")))
    parent = {(r["graph"], r["seed"], r["tau"]): r for r in parent if r["arm"] == "hybrid"}
    report = {}
    for tau in (0.7, 0.8):
        errors, repro = [], []
        for g in data["graphs"]:
            sender = [dict(r, origin=i) for i, r in enumerate(g["records"])]
            for seed in range(3):
                receiver = G.perturb(g["records"], data["services"], zlib.crc32(f"{g['name']}:{seed}".encode()))
                m = match(sender, receiver, vec, tau)
                bk = bookkeeping(sender, receiver, m)
                p = parent[(g["name"], seed, tau)]
                repro.append((bk["duplicate"] - p["duplicate"], bk["wrong_overwrite"] - p["wrong_overwrite"]))
                where = {r["origin"]: j for j, r in enumerate(receiver)}
                taken_by = {j: i for i, j in m.items()}
                sa, ra = G.aliases(sender), G.aliases(receiver)
                names = lambda e, al: {canon(e)} | {canon(x) for x in al.get(e, ())}
                for i, s in enumerate(sender):
                    j = m.get(i)
                    base = {"graph": g["name"], "seed": seed, "writer": g["name"].split("-")[0],
                            "sender": G.render(s)}
                    if j is None and i in where:
                        rs = receiver[where[i]]
                        sim = 1.0 if canon(s["attribute"]) == canon(rs["attribute"]) else float(vec[s["attribute"]] @ vec[rs["attribute"]])
                        e = dict(base, error="duplicate", receiver=G.render(rs), sim=round(sim, 3),
                                 renamed_entity=rs["entity"] != s["entity"], stale=bool(rs.get("stale")))
                        if not (names(s["entity"], sa) & names(rs["entity"], ra)):
                            e["bucket"] = "entity link missing"
                        elif sim < tau:
                            e["bucket"] = "attribute similarity below threshold"
                            e["pair"] = f'{s["attribute"]} ~ {rs["attribute"]}'
                        else:
                            i2 = taken_by.get(where[i])
                            if i2 is None:  # free partner, similar enough: scope or status kept them apart
                                e["bucket"] = "partner free, scope or status differs"
                            else:
                                s2 = sender[i2]
                                same_key = canon(s2["entity"]) == canon(s["entity"]) and canon(s2["attribute"]) == canon(s["attribute"])
                                e["bucket"] = "partner taken by a same-key record" if same_key else "partner taken by a wrong match"
                                e["taken_by"] = G.render(s2)
                        errors.append(e)
                    elif j is not None and receiver[j]["origin"] != i:
                        r = receiver[j]
                        t = sender[r["origin"]]
                        same_key = canon(t["entity"]) == canon(s["entity"]) and canon(t["attribute"]) == canon(s["attribute"])
                        sim = 1.0 if canon(s["attribute"]) == canon(r["attribute"]) else float(vec[s["attribute"]] @ vec[r["attribute"]])
                        e = dict(base, error="wrong overwrite", receiver=G.render(r), really=G.render(t), sim=round(sim, 3),
                                 harmless_swap=same_key and t["scope"] == s["scope"] and t["status"] == s["status"],
                                 own_record_left=i in where, value_equal=vkey(r["value"]) == vkey(s["value"]))
                        e["bucket"] = "same key, several records" if same_key else "attribute false positive"
                        e["pair"] = f'{s["attribute"]} ~ {r["attribute"]}'
                        errors.append(e)
        counts = collections.Counter((e["error"], e["bucket"]) for e in errors)
        by_writer = collections.Counter((e["error"], e["bucket"], e["writer"]) for e in errors)
        pairs = collections.Counter((e["error"], e.get("pair")) for e in errors if e.get("pair"))
        report[str(tau)] = {
            "reproduction_diff_nonzero_runs": sum(1 for d in repro if d != (0, 0)),
            "reproduction_total_diff": [sum(d[0] for d in repro), sum(d[1] for d in repro)],
            "counts": {f"{k[0]} | {k[1]}": v for k, v in counts.most_common()},
            "by_writer": {f"{k[0]} | {k[1]} | {k[2]}": v for k, v in sorted(by_writer.items())},
            "pairs": {f"{k[0]} | {k[1]}": v for k, v in pairs.most_common(40)},
            "errors": errors,
        }
        print(tau, json.dumps({k: v for k, v in report[str(tau)].items() if k != "errors"}, indent=1))
    json.dump(report, open(os.path.join(HERE, "buckets.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
