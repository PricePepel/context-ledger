"""O1 command line: run arms over exported contexts, one JSON line per (context, arm).

    python -m latent_bench.run --input inputs.json --out rows.jsonl [--contexts KEY,...] [--arms A,...]
                               [--backend torch|vllm] [--minutes 120] [--dev]

The input comes from evals/openbench/export.mjs. Rows already in --out for the same input
(by its SHA-256) are skipped, so a stopped run resumes; rows from another input never count.
--minutes stops at a context boundary once the budget is spent, counted from the start of the
process (model loading and warm-up included). The caller holds the GPU lock (CLAUDE.local.md).
Replies stay in the Git-ignored output.
"""
import argparse
import hashlib
import json
import os
import sys
import time
import unicodedata

from .prompts import documents, wrong_context

BACKENDS = ("torch", "vllm")


def visible(text):
    """Text safe for a terminal: control, format and bidi characters escaped (src/text.mjs's rule)."""
    return "".join(f"\\u{ord(c):04x}" if unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp") else c for c in str(text))


def fingerprint(path):
    with open(path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()[:16]


def load_rows(path):
    """Rows of a JSONL file; a torn last line (a run killed mid-write) is dropped, not fatal."""
    if not os.path.exists(path):
        return []
    rows = []
    with open(path, encoding="utf-8") as handle:
        lines = [line for line in handle if line.strip()]
    for index, line in enumerate(lines):
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            if index != len(lines) - 1:
                raise
    return rows


def append_row(path, row):
    """Append one row as one line. A last line without its newline is finished if it is a whole row
    (load_rows already counted it as done) and cut off if it is torn (a run killed mid-write), so the
    new row never joins it and load_rows only ever has to forgive the last line."""
    if os.path.exists(path):
        with open(path, "rb+") as handle:
            data = handle.read()
            if data and not data.endswith(b"\n"):
                start = data.rfind(b"\n") + 1
                try:
                    json.loads(data[start:])
                    handle.write(b"\n")
                except ValueError:
                    handle.truncate(start)
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(row) + "\n")


def pending(contexts, arms, rows, inputs=None):
    """(context index, arm) pairs with no successful row for this input, in context order."""
    done = {(r["key"], r["arm"]) for r in rows if not r.get("error") and (inputs is None or r.get("inputs") == inputs)}
    return [(i, arm) for i, c in enumerate(contexts) for arm in arms if (c["key"], arm) not in done]


def select(contexts, keys, dev):
    """The contexts to run: the named ones, else the dev context alone (--dev), else every test context."""
    if keys:
        wanted = set(keys)
        chosen = [c for c in contexts if c["key"] in wanted]
        missing = wanted - {c["key"] for c in chosen}
        if missing:
            raise SystemExit(f"no such context: {visible(', '.join(sorted(missing)))}")
        return chosen
    return [c for c in contexts if bool(c.get("dev")) == dev]


def wrong_for(everything, context):
    """The wrong-memory control's context: test contexts rotate among test contexts; the lone dev
    context borrows a test one. None when the writer has no other memory."""
    pool = everything if context.get("dev") else [c for c in everything if not c.get("dev")]
    at = wrong_context(pool, pool.index(context))
    return pool[at] if at is not None else None


def parse(argv):
    parser = argparse.ArgumentParser(prog="latent_bench.run")
    parser.add_argument("--input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--contexts", default="")
    parser.add_argument("--arms", default="")
    parser.add_argument("--backend", choices=BACKENDS, default="torch")
    parser.add_argument("--minutes", type=float, default=120.0)
    parser.add_argument("--dev", action="store_true", help="run the dev context instead of the test contexts")
    return parser.parse_args(argv)


def main(argv=None):
    started = time.monotonic()
    args = parse(argv)
    with open(args.input, encoding="utf-8") as handle:
        everything = json.load(handle)["contexts"]
    inputs = fingerprint(args.input)
    contexts = select(everything, [k for k in args.contexts.split(",") if k], args.dev)
    if args.backend == "torch":
        from .arms import ARMS, Bench
    else:
        from .keeper_vllm import ARMS, Keeper as Bench
    arms = [a for a in args.arms.split(",") if a] or list(ARMS)
    unknown = [a for a in arms if a not in ARMS]
    if unknown:
        raise SystemExit(f"unknown arm for {args.backend}: {visible(', '.join(unknown))}")
    todo = pending(contexts, arms, load_rows(args.out), inputs)
    bench = Bench()
    print(f"[{time.monotonic() - started:.0f}s] loaded and warmed up; {len(todo)} rows to run", flush=True)
    counters = bench.counters()
    docs_of = {}

    def docs(context):
        if context["key"] not in docs_of:
            docs_of[context["key"]] = documents(context["records"], counters)
        return docs_of[context["key"]]

    deadline = started + args.minutes * 60
    current = None
    for index, arm in todo:
        context = contexts[index]
        if context["key"] != current:
            if time.monotonic() > deadline:
                print(f"budget of {args.minutes} minutes spent; stopped before {visible(context['key'])}", flush=True)
                break
            current = context["key"]
        row = {"key": context["key"], "context": context["context"], "writer": context["writer"], "arm": arm,
               "inputs": inputs, "weightsGiB": bench.weights_gib}
        try:
            wrong = wrong_for(everything, context) if arm == "bridge_wrong" else None
            if wrong is not None:
                row["wrongKey"] = wrong["key"]
                row["wrongChunks"] = len(docs(wrong))
            row["chunks"] = len(docs(context))
            row.update(bench.run(arm, docs(context), context["questions"], wrong_docs=docs(wrong) if wrong else None))
        except Exception as error:  # recorded and re-run on resume; the run goes on with the next arm
            row["error"] = f"{type(error).__name__}: {error}"
        append_row(args.out, row)
        shown = {k: v for k, v in row.items() if k not in ("replies", "agents")}
        print(f"[{time.monotonic() - started:.0f}s]", visible(json.dumps(shown)), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
