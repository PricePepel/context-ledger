"""O1b part B: can the bridge copy one exact value, and how does that change with more chunks?

    python -m latent_bench.probe --out probe.jsonl [--sizes 1,2,4,8,16] [--memories 12] [--arms ...] [--minutes 30]
    python -m latent_bench.probe --report probe.jsonl

Synthetic records in the project memory's format. Each question names its entity and attribute
outright, so the reader only has to find one record and copy one value. Making the data and the
report need the standard library only; a run needs torch, the models and the GPU lock.
"""
import argparse
import difflib
import json
import math
import random
import sys
import time

from .prompts import documents
from .run import append_row, load_rows

SIZES = (1, 2, 4, 8, 16)
MEMORIES = 12
KINDS = ("number", "code", "name")
ATTRIBUTES = {"number": ("port", "memory limit", "queue depth"), "code": ("ticket", "approval code", "build tag"),
              "name": ("vendor", "owner team", "region")}
ARMS = ("text15", "chunk15", "chunk15_one", "bridge", "bridge_zero", "pick15")
ONSETS = "b br d dr f g gl k kr l m n p pl r s sk t tr v z".split()
VOWELS, CODAS = "aeiou", ["", "l", "n", "r", "s", "nd", "rk"]
NEAR = 0.5   # edit similarity from which a wrong answer counts as a damaged copy
# Two-sided 97.5% quantiles of Student's t for 1 to 20 degrees of freedom, as evals/openbench/score.mjs.
T975 = (12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131,
        2.120, 2.110, 2.101, 2.093, 2.086)


def word(rng, syllables):
    return "".join(rng.choice(ONSETS) + rng.choice(VOWELS) + rng.choice(CODAS) for _ in range(syllables))


def value(rng, kind):
    if kind == "number":
        return str(rng.randrange(1000, 10000))
    if kind == "code":
        return "".join(rng.choice("ABCDEFGHJKLMNPRSTUVWXYZ") for _ in range(3)) + f"-{rng.randrange(10000, 100000)}"
    return word(rng, 3).capitalize()


def make_memory(seed, size, counters, questions_per_kind=2):
    """(documents, questions) of one memory of exactly `size` chunks. Every (entity, attribute)
    and every value occurs once, so a wrong answer can be traced to the record it came from."""
    rng = random.Random(f"o1b-probe-{seed}-{size}")
    records, facts, seen = [], [], set()
    docs, line = [], 0
    while True:
        kind = KINDS[len(records) % 3]
        entity, attribute, answer = word(rng, 2), rng.choice(ATTRIBUTES[kind]), value(rng, kind)
        if entity in seen or answer.lower() in seen:
            continue
        seen.update((entity, answer.lower()))
        line += rng.randrange(1, 9)
        record = f"M{len(records) + 1} {entity} | {attribute} | {answer} | production | current | L{line}"
        grown = documents(records + [record], counters)
        if len(grown) > size:
            break
        records.append(record)
        facts.append({"kind": kind, "entity": entity, "attribute": attribute, "answer": answer})
        docs = grown
    questions = []
    for kind in KINDS:   # one record from each equal part of the memory, so the places are spread out
        own = [f for f in facts if f["kind"] == kind]
        for part in range(questions_per_kind):
            low, high = part * len(own) // questions_per_kind, (part + 1) * len(own) // questions_per_kind
            fact = own[rng.randrange(low, high)]
            questions.append({"id": f"{kind}{part + 1}", "format": "value", "kind": kind, "answer": fact["answer"],
                              "question": f"What is the {fact['attribute']} of {fact['entity']}?"})
    return docs, questions, [f["answer"] for f in facts]


def clean(text):
    """A reply without surrounding spaces, quotes and full stops, in one letter case."""
    return str(text).strip(" \t\r\n\"'`.").casefold()


def judge(reply, answer, values):
    """exact, other (another record's value), damaged (close to the right value) or wrong."""
    got, want = clean(reply), clean(answer)
    if got == want:
        return "exact"
    if got in {clean(v) for v in values}:
        return "other"
    return "damaged" if difflib.SequenceMatcher(None, got, want, autojunk=False).ratio() >= NEAR else "wrong"


def interval(diffs):
    """Mean and paired 95% t interval over memories."""
    n = len(diffs)
    mean = sum(diffs) / n
    if n < 2:
        return mean, -math.inf, math.inf
    half = T975[n - 2] * math.sqrt(sum((x - mean) ** 2 for x in diffs) / (n - 1) / n)
    return mean, mean - half, mean + half


def report(rows):
    """The tables of the eval: shares per size and arm, exact match per kind, paired differences."""
    rows = [r for r in rows if not r.get("error")]
    by = {}
    for row in rows:
        by.setdefault((row["size"], row["arm"]), {})[row["seed"]] = row
    share = lambda group, verdict, kind=None: (lambda hits: sum(hits) / len(hits))(
        [v == verdict for r in group.values() for q, v in r["verdicts"].items() if kind is None or q.startswith(kind)])
    lines = ["| Chunks | Arm | Memories | Exact | Damaged copy | Another record's value | Exact: number / code / name | Build ms | Answer ms |",
             "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    mean = lambda group, key: sum(r[key] for r in group.values()) / len(group)
    for (size, arm), group in sorted(by.items(), key=lambda item: (item[0][0], ARMS.index(item[0][1]))):
        kinds = " / ".join(f"{share(group, 'exact', kind):.2f}" for kind in KINDS)
        lines.append(f"| {size} | `{arm}` | {len(group)} | {share(group, 'exact'):.2f} | {share(group, 'damaged'):.2f} | "
                     f"{share(group, 'other'):.2f} | {kinds} | {mean(group, 'buildMs'):.0f} | {mean(group, 'answerMs'):.0f} |")
    lines += ["", "| Chunks | Difference in exact match | Memories | Mean | 95% interval |", "| --- | --- | --- | --- | --- |"]
    exact = lambda row: sum(v == "exact" for v in row["verdicts"].values()) / len(row["verdicts"])
    for size in sorted({size for size, _ in by}):
        for arm, against in (("chunk15", "text15"), ("chunk15_one", "chunk15"), ("bridge", "chunk15"),
                             ("bridge", "bridge_zero"), ("pick15", "text15")):
            a, b = by.get((size, arm), {}), by.get((size, against), {})
            both = sorted(set(a) & set(b))
            if both:
                m, low, high = interval([exact(a[s]) - exact(b[s]) for s in both])
                lines.append(f"| {size} | `{arm}` − `{against}` | {len(both)} | {m:+.2f} | {low:+.2f} to {high:+.2f} |")
    return "\n".join(lines)


def plan(sizes, memories, arms):
    """(seed, size, arm) in an order that has every size and arm early, so a stopped run is balanced.
    The zeroed control runs at the smallest and the largest size only."""
    ends = {min(sizes), max(sizes)}
    return [(seed, size, arm) for seed in range(memories) for size in sizes for arm in arms
            if arm != "bridge_zero" or size in ends]


def main(argv=None):
    started = time.monotonic()
    parser = argparse.ArgumentParser(prog="latent_bench.probe")
    parser.add_argument("--out")
    parser.add_argument("--report")
    parser.add_argument("--sizes", default=",".join(map(str, SIZES)))
    parser.add_argument("--memories", type=int, default=MEMORIES)
    parser.add_argument("--arms", default=",".join(ARMS))
    parser.add_argument("--minutes", type=float, default=30.0)
    args = parser.parse_args(argv)
    if args.report:
        print(report(load_rows(args.report)))
        return 0
    if not args.out:
        parser.error("--out or --report is required")
    from .arms import Bench
    done = {(r["seed"], r["size"], r["arm"]) for r in load_rows(args.out) if not r.get("error")}
    todo = [item for item in plan([int(s) for s in args.sizes.split(",")], args.memories, args.arms.split(","))
            if item not in done]
    bench = Bench(warm=False)
    counters = bench.counters()
    docs, questions, _ = make_memory("warm", 1, counters)
    for arm in dict.fromkeys(arm for _, _, arm in todo):   # the first call of an arm is slower; not timed
        bench.run(arm, docs, questions[:1])
    print(f"[{time.monotonic() - started:.0f}s] loaded; {len(todo)} rows to run", flush=True)
    for seed, size, arm in todo:
        if time.monotonic() - started > args.minutes * 60:
            print(f"budget of {args.minutes} minutes spent", flush=True)
            break
        docs, questions, values = make_memory(seed, size, counters)
        row = {"seed": seed, "size": size, "arm": arm, "checkpoint": bench.pair.checkpoint_id, "chunks": len(docs)}
        try:
            out = bench.run(arm, docs, questions)
            row["verdicts"] = {q["id"]: judge(out["replies"][q["id"]], q["answer"], values) for q in questions}
            row["answers"] = {q["id"]: q["answer"] for q in questions}
            row.update({k: v for k, v in out.items() if k != "agents"})
        except Exception as error:  # recorded and run again on resume
            row["error"] = f"{type(error).__name__}: {error}"
        append_row(args.out, row)
    print(f"[{time.monotonic() - started:.0f}s] done", flush=True)
    print(report(load_rows(args.out)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
