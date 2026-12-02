"""Non-exact attribute pairs the hybrid arm matches on the real pair (tau 0.7), with similarity and count."""
import collections, json, sys
import numpy as np
from common import CachedEmbedder, canon
from experiment import vb_match
d = json.load(open(sys.argv[1]))
f, a = d["fable"], d["astra"]
attrs = sorted({r["attribute"] for r in f + a})
vec = {x: v.numpy().astype(np.float32) for x, v in zip(attrs, CachedEmbedder()(attrs))}
m = vb_match(f, a, vec, 0.7, {})
c = collections.Counter()
for i, j in m.items():
    if canon(f[i]["attribute"]) != canon(a[j]["attribute"]):
        c[(f[i]["attribute"], a[j]["attribute"], round(float(vec[f[i]["attribute"]] @ vec[a[j]["attribute"]]), 3),
           canon(f[i]["value"]) == canon(a[j]["value"]))] += 1
for k, n in sorted(c.items(), key=lambda kv: kv[0][2]):
    print(n, k)
