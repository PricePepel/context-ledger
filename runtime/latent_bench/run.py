"""O1 command line: run arms over exported contexts, one JSON line per (context, arm).

    python -m latent_bench.run --input inputs.json --out rows.jsonl [--contexts KEY,...] [--arms A,...]
                               [--minutes 90] [--dev]

The input comes from evals/openbench/export.mjs. Rows already in --out are skipped, so a
stopped run resumes. --minutes stops at a context boundary once the budget is spent. The
caller holds the GPU lock (CLAUDE.local.md). Replies stay in the Git-ignored output.
"""
import argparse
import json
import os
import sys
import time

from .prompts import documents, wrong_context

BACKENDS = ("torch", "vllm")


def load_rows(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def pending(contexts, arms, rows):
    """(context index, arm) pairs not yet in rows, in context order."""
    done = {(r["key"], r["arm"]) for r in rows if not r.get("error")}
    return [(i, arm) for i, c in enumerate(contexts) for arm in arms if (c["key"], arm) not in done]


def select(contexts, keys, dev):
    """The contexts to run: the named ones, else the dev context alone (--dev), else every test context."""
    if keys:
        wanted = set(keys)
        chosen = [c for c in contexts if c["key"] in wanted]
        missing = wanted - {c["key"] for c in chosen}
        if missing:
            raise SystemExit(f"no such context: {', '.join(sorted(missing))}")
        return chosen
    return [c for c in contexts if bool(c.get("dev")) == dev]


def parse(argv):
    parser = argparse.ArgumentParser(prog="latent_bench.run")
    parser.add_argument("--input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--contexts", default="")
    parser.add_argument("--arms", default="")
    parser.add_argument("--backend", choices=BACKENDS, default="torch")
    parser.add_argument("--minutes", type=float, default=90.0)
    parser.add_argument("--dev", action="store_true", help="run the dev context instead of the test contexts")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse(argv)
    with open(args.input, encoding="utf-8") as handle:
        everything = json.load(handle)["contexts"]
    contexts = select(everything, [k for k in args.contexts.split(",") if k], args.dev)
    if args.backend == "torch":
        from .arms import ARMS, Bench
        bench = Bench()
    else:
        from .keeper_vllm import ARMS, Keeper
        bench = Keeper()
    arms = [a for a in args.arms.split(",") if a] or list(ARMS)
    unknown = [a for a in arms if a not in ARMS]
    if unknown:
        raise SystemExit(f"unknown arm for {args.backend}: {', '.join(unknown)}")
    todo = pending(contexts, arms, load_rows(args.out))
    counters = bench.counters()
    docs_of = {}

    def docs(context):
        if context["key"] not in docs_of:
            docs_of[context["key"]] = documents(context["records"], counters)
        return docs_of[context["key"]]

    deadline = time.monotonic() + args.minutes * 60
    current = None
    for index, arm in todo:
        context = contexts[index]
        if context["key"] != current:
            if time.monotonic() > deadline:
                print(f"budget of {args.minutes} minutes spent; stopped before {context['key']}", flush=True)
                break
            current = context["key"]
        wrong = None
        if arm == "bridge_wrong":
            # Test contexts rotate among test contexts; the lone dev context borrows a test one.
            pool = everything if context.get("dev") else [c for c in everything if not c.get("dev")]
            at = wrong_context(pool, pool.index(context))
            wrong = pool[at] if at is not None else None
        try:
            row = bench.run(arm, docs(context), context["questions"], wrong_docs=docs(wrong) if wrong else None)
        except Exception as error:  # recorded and re-run on resume; the run goes on with the next arm
            row = {"error": f"{type(error).__name__}: {error}"}
        row = {"key": context["key"], "context": context["context"], "writer": context["writer"], "arm": arm,
               "chunks": len(docs(context)), "weightsGiB": bench.weights_gib, **row}
        if wrong is not None:
            row["wrongKey"] = wrong["key"]
        with open(args.out, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(row) + "\n")
        print(context["key"], arm, json.dumps({k: v for k, v in row.items() if k not in ("replies", "agents")}),
              flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
