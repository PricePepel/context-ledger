"""The rule fixes from 1c on the real two-writer pair (Fable's and Astra's own memories of v2-61000-48000).

No ground truth per record, so it counts what each arm does: pairs with the same value, pairs with a
different value, records left unmatched, and how many of the 22 hand-checked "same fact, worded
differently" pairs (the parent's 21 differ pairs plus the renewal fix claimed/failed pair) each arm keeps.
Usage: run.sh realpair_arms.py <pair.json> [out.json]
"""
import json
import sys

import numpy as np

from common import CachedEmbedder, canon
from experiment import ARMS, vb_match

# (Fable entity, Fable attribute) -> (Astra entity, Astra attribute): checked by hand against cited log lines.
SAME = {
    ("exporter", "deploy freeze"): ("exporter", "deployment freeze"),
    ("mailer", "deploy freeze"): ("mailer", "deployment freeze"),
    ("ingest", "cache store decision"): ("ingest", "cache decision"),
    ("archive", "cache store decision"): ("archive", "cache decision"),
    ("gateway", "region"): ("gateway", "region decision"),
    ("search", "region"): ("search", "region decision"),
    ("billing memory leak", "Nitrear patch"): ("billing memory leak", "Nitrear patch"),
    ("profile memory leak", "Zairar patch"): ("profile memory leak", "Zairar patch"),
    ("profile pictures rotated sideways on upload", "fix"): ("profile pictures rotated sideways on upload", "fix"),
    ("billing", "cluster"): ("billing", "cluster"),
    ("telemetry", "cluster"): ("telemetry", "cluster"),
    ("ledger", "cluster"): ("ledger", "cluster after the release"),
    ("mailer", "cluster"): ("mailer", "cluster after the release"),
    ("Putun Works", "vendor"): ("Putun Works", "sales engineer"),
    ("Lumuth Works", "vendor"): ("Lumuth Works", "account manager"),
    ("renewal customers got billed twice", "fix"): ("renewal customers got billed twice", "fix"),
}
BLOCKERS = ["stolus-certificate", "stivelis-migration", "gavelea-migration", "draikrark-migration",
            "driodriol-signoff", "bistios-signoff"]


def same_fact(f, a):
    if f["attribute"].startswith("release blocker: "):
        item = f["attribute"].split(": ", 1)[1]
        return a["attribute"] == "release blocker" and a["value"] == item and a["entity"] == f["entity"]
    want = SAME.get((f["entity"], f["attribute"]))
    if want != (a["entity"], a["attribute"]):
        return False
    if f["entity"] in ("ledger", "mailer") and f["attribute"] == "cluster":
        return f["status"] == a["status"] == "proposed"
    return True


def main(src, dst=None):
    data = json.load(open(src))
    fable, astra = data["fable"], data["astra"]
    attrs = sorted({r["attribute"] for r in fable + astra})
    emb = CachedEmbedder()
    vec = {a: v.numpy().astype(np.float32) for a, v in zip(attrs, emb(attrs))}
    known = sum(1 for f in fable for a in astra if same_fact(f, a))
    out = {"known_same_pairs": known, "arms": []}
    for arm, opts in ARMS.items():
        for tau in (0.7, 0.8):
            row = {"arm": arm, "tau": tau}
            for name, snd, rcv in (("fable_to_astra", fable, astra), ("astra_to_fable", astra, fable)):
                m = vb_match(snd, rcv, vec, tau, opts)
                same = sum(canon(snd[i]["value"]) == canon(rcv[j]["value"]) for i, j in m.items())
                pairs = [(snd[i], rcv[j]) if name == "fable_to_astra" else (rcv[j], snd[i]) for i, j in m.items()]
                kept = sum(same_fact(f, a) for f, a in pairs)
                odd = [f"{f['entity']} | {f['attribute']}  <->  {a['entity']} | {a['attribute']}"
                       for f, a in pairs if canon(f["value"]) != canon(a["value"]) and not same_fact(f, a)]
                row[name] = {"same": same, "differ": len(m) - same, "only_sender": len(snd) - len(m),
                             "known_kept": kept, "other_differ": odd}
            out["arms"].append(row)
            fa, af = row["fable_to_astra"], row["astra_to_fable"]
            print(f"{arm:22s} tau {tau}  F->A same {fa['same']:3d} differ {fa['differ']:2d} only {fa['only_sender']:2d}"
                  f"  | A->F only {af['only_sender']:2d}  | known kept {fa['known_kept']}/{known}"
                  f"  | other differ {len(fa['other_differ'])}", flush=True)
            for o in fa["other_differ"]:
                print("     ", o)
    if dst:
        json.dump(out, open(dst, "w"), indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:])
