"""How well each cached embedding separates true attribute synonyms from look-alike settings.

Positives: every pair of names within one hand-picked family of the same setting, variant with variant too
(port ~ port number); 24 pairs. The families are listed below and are separate from graphsync's synonym table.
Negatives: names from two different setting families (cache size ~ port number), the confusions that
caused the hybrid arm's wrong overwrites. Reports AUC and the share of positives scoring above the
highest-scoring negative (a clean threshold exists only when that share is 1).
"""
import glob
import itertools
import os

import torch

import graphsync as G
from common import HERE

FAMILIES = {
    "port": ["port", "listening port", "port number"],
    "cache": ["cache size", "memory cache in MB", "cache memory"],
    "timeout": ["timeout", "time limit in seconds", "request timeout"],
    "rate": ["rate limit", "request ceiling per minute", "requests per minute cap"],
    "batch": ["batch size", "items per batch", "batch"],
    "workers": ["worker limit", "maximum concurrent workers", "max workers", "maximum concurrent job workers"],
    "ticket": ["ticket", "tracking ticket", "issue id"],
}


def main():
    pos = [(a, b) for f in FAMILIES.values() for a, b in itertools.combinations(f, 2)]
    neg = [(a, b) for f1, f2 in itertools.combinations(FAMILIES.values(), 2) for a in f1 for b in f2]
    for path in sorted(glob.glob(os.path.join(HERE, "cache", "emb-*.pt"))):
        cache = torch.load(path)
        if not all(t in cache for p in pos + neg for t in p):
            print(os.path.basename(path), "missing strings")
            continue
        sim = lambda a, b: float(cache[a].float() @ cache[b].float())
        ps = [sim(a, b) for a, b in pos]
        ns = [sim(a, b) for a, b in neg]
        auc = sum((p > n) + 0.5 * (p == n) for p in ps for n in ns) / (len(ps) * len(ns))
        top_neg = max(ns)
        worst = max(neg, key=lambda x: sim(*x))
        print(f"{os.path.basename(path)[4:-3]:45s} AUC {auc:.3f}  positives above every negative {sum(p > top_neg for p in ps)}/{len(ps)}"
              f"  hardest negative {worst[0]} ~ {worst[1]} {top_neg:.3f}  sim(port, port number) {sim('port', 'port number'):.3f}"
              f"  sim(cache size, port number) {sim('cache size', 'port number'):.3f}")


if __name__ == "__main__":
    main()
