"""C17: train the sealed latent team on synthetic split facts, and measure it.

    python -m latent_team.split_facts train --mode soft --out runs/c17-soft
    python -m latent_team.split_facts train --mode random --out runs/c17-random
    python -m latent_team.split_facts eval --systems single_full,alone,text_notes,latent,random --out base.json
    python -m latent_team.split_facts eval --checkpoint runs/c17-soft --tag trained --systems latent,random --out t.json
    python -m latent_team.split_facts eval --checkpoint runs/c17-random --tag rreader --systems random --out r.json
    python -m latent_team.split_facts combine base.json t.json r.json --out c17.json

Every question is synthetic (make_question): three fact sentences and an ask, and the
answer needs all three facts. Thinking agent k sees fact k and the ask (scale.deal); the
solver sees only the ask; the team is sealed (team.chain), so the facts can reach the solver
only through what each thinking agent leaves visible: its latent steps and its turn-closing
tokens, both computed while it read its fact. Training and test use disjoint names and objects.

What trains (the base weights stay frozen): the thought adapter of C13 (soft thoughts only)
and a LoRA that is on only while the solver reads and answers (scope "reader",
team._writing), so the thinking agents write on the base weights; --lora-scope all puts the
LoRA in their turns too (run 2). --mode random trains
the same reader on random thoughts and no adapter: a control for what a reader can learn from
the agents' keys and values without trained thoughts. Random thoughts take their norm from the
agent's own state, so they are not free of the fact either.

The generator, the hands and the statistics need only the standard library; torch is
imported where a model runs.
"""
import argparse
import json
import math
import os
import random
import time

# Disjoint vocabularies: a test question never shares a name or an object with training.
TRAIN_NAMES = ("Ann", "Ben", "Cal", "Dee", "Eve", "Fay", "Gus", "Hal", "Ivy", "Jon", "Kim", "Lee", "Max", "Ned",
               "Oli", "Pam", "Ray", "Sue", "Tom", "Uma", "Val", "Wes", "Zoe", "Amy")
TEST_NAMES = ("Bob", "Cora", "Dan", "Elsa", "Finn", "Gail", "Hugo", "Iris", "Jack", "Kate", "Liam", "Mia",
              "Nora", "Omar", "Pia", "Rosa")
TRAIN_OBJECTS = ("shells", "cards", "marbles", "stamps", "coins", "beads", "stickers", "pencils", "buttons",
                 "rocks", "ribbons", "badges")
TEST_OBJECTS = ("apples", "books", "keys", "tickets", "candles", "feathers", "cups", "leaves")
# (singular, plural) of what can be bought.
TRAIN_ITEMS = (("pen", "pens"), ("cap", "caps"), ("mug", "mugs"), ("kite", "kites"), ("lamp", "lamps"),
               ("sock", "socks"), ("bowl", "bowls"), ("brush", "brushes"), ("towel", "towels"), ("plate", "plates"))
TEST_ITEMS = (("hat", "hats"), ("notebook", "notebooks"), ("ball", "balls"), ("scarf", "scarves"),
              ("candle", "candles"), ("umbrella", "umbrellas"))
FAMILIES = ("sum", "price", "chain")
SPLITS = {"train": (TRAIN_NAMES, TRAIN_OBJECTS, TRAIN_ITEMS, 1),
          "dev": (TRAIN_NAMES, TRAIN_OBJECTS, TRAIN_ITEMS, 2),
          "test": (TEST_NAMES, TEST_OBJECTS, TEST_ITEMS, 3)}
TASK = "c17-split-facts"
# The protocol docs/evals/C17.md fixes for the gate: 300 held-out questions, m = 8, 256 tokens.
HELD_OUT = {"count": 300, "steps": 8, "maxNewTokens": 256}
GATE_MARGIN = 0.10
GATE_P = 0.001


def _article(word):
    return "An" if word[0] in "aeiou" else "A"


def make_question(rng, family, names, objects, items):
    """One question: {family, facts (3), ask, answer (int), question, target}."""
    if family == "sum":
        a, b, c = rng.sample(names, 3)
        thing = rng.choice(objects)
        x, y, z = (rng.randint(2, 60) for _ in range(3))
        facts = [f"{a} has {x} {thing}.", f"{b} has {y} {thing}.", f"{c} has {z} {thing}."]
        ask = f"How many {thing} do {a}, {b} and {c} have together?"
        answer, work = x + y + z, f"{x} + {y} + {z} = {x + y + z}."
    elif family == "price":
        (one, ones), (two, _) = rng.sample(items, 2)
        buyer = rng.choice(names)
        x, y, k = rng.randint(2, 30), rng.randint(2, 30), rng.randint(2, 9)
        facts = [f"{_article(one)} {one} costs ${x}.", f"{_article(two)} {two} costs ${y}.",
                 f"{buyer} buys {k} {ones} and one {two}."]
        ask = f"How many dollars does {buyer} pay?"
        answer, work = k * x + y, f"{k} * {x} + {y} = {k * x + y}."
    elif family == "chain":
        a, b, c = rng.sample(names, 3)
        thing = rng.choice(objects)
        x = rng.randint(20, 60)
        y, z = rng.randint(2, min(30, x - 2)), rng.randint(2, 30)
        facts = [f"{a} has {x} {thing}.", f"{b} has {y} fewer {thing} than {a}.",
                 f"{c} has {z} more {thing} than {b}."]
        ask = f"How many {thing} does {c} have?"
        answer, work = x - y + z, f"{x} - {y} + {z} = {x - y + z}."
    else:
        raise ValueError(f"unknown family {family!r}")
    return {"family": family, "facts": facts, "ask": ask, "answer": answer,
            "question": " ".join(facts + [ask]), "target": f"{work}\nThe answer is {answer}."}


def question_set(split, count, seed=0):
    """count questions of one split, the families in turn. Items carry gold (a float) so
    evaluate.correct scores them, as GSM8K items."""
    if split not in SPLITS:
        raise ValueError(f"split must be one of {sorted(SPLITS)}")
    if count < 1:
        raise ValueError("count must be at least 1")
    names, objects, items, salt = SPLITS[split]
    rng = random.Random(seed * 1_000_003 + salt)
    out = []
    for index in range(count):
        question = make_question(rng, FAMILIES[index % len(FAMILIES)], names, objects, items)
        question["gold"] = float(question["answer"])
        out.append(question)
    return out


def hands(items, agents=3):
    """views[k][b]: what thinking agent k sees of item b (scale.deal: fact k and the ask)."""
    from .scale import deal
    dealt = [deal(item["facts"], item["ask"], agents) for item in items]
    return [[hand[k] for hand in dealt] for k in range(agents)]


# ---------------------------------------------------------------- the text hand-off
NOTE_PROMPT = ("You are agent {index} of a team. You were given one fact that the team needs. Write that fact as "
               "one short sentence with its numbers. Do not answer the question.\n\n{hand}")
NOTES_SOLVER_PROMPT = ("You are the Solver. Your team's notes give the facts. Solve the question step by step and end "
                       "with: The answer is <number>.\n\nNotes:\n{notes}\n\nQuestion: {question}")


def notes_prompt(asks_and_notes):
    ask, notes = asks_and_notes
    lines = "\n".join(f"{index}. {note}" for index, note in enumerate(notes, 1))
    return NOTES_SOLVER_PROMPT.format(notes=lines, question=ask)


def text_notes(team, views, asks, budget, max_new_tokens=64):
    """The text hand-off with the latent team's budget: each agent writes a note of at most
    `budget` tokens from its own hand; the solver reads the ask and every note, nothing else.
    Returns (answers, receipt, notes per question). Runs without autograd: team.generate is
    not decorated, and with gradients on every decode step's graph would be kept."""
    import torch
    with torch.no_grad():
        return _text_notes(team, views, asks, budget, max_new_tokens)


def _text_notes(team, views, asks, budget, max_new_tokens):
    from .team import Receipt
    start = time.perf_counter()
    notes = [[] for _ in asks]
    totals = [0] * len(asks)
    for index, view in enumerate(views, 1):
        texts, counts = team.generate([NOTE_PROMPT.format(index=index, hand=hand) for hand in view], budget)
        for row, (text, count) in enumerate(zip(texts, counts)):
            notes[row].append(text)
            totals[row] += count
    answers, counts = team.generate([notes_prompt(pair) for pair in zip(asks, notes)], max_new_tokens)
    team._sync()
    totals = [a + b for a, b in zip(totals, counts)]
    return answers, Receipt("text_notes", 0, totals, 0, time.perf_counter() - start), notes


# ---------------------------------------------------------------- statistics (no torch)
def exact_mcnemar(a, b):
    """Exact two-sided McNemar of result lists a against b, p unrounded."""
    if len(a) != len(b):
        raise ValueError("mcnemar needs the same questions on both sides")
    if any(x["question"] != y["question"] for x, y in zip(a, b)):
        raise ValueError("the two systems answered different questions or a different order")
    a_only = sum(1 for x, y in zip(a, b) if x["correct"] and not y["correct"])
    b_only = sum(1 for x, y in zip(a, b) if y["correct"] and not x["correct"])
    n, k = a_only + b_only, min(a_only, b_only)
    p = min(1.0, 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n) if n else 1.0
    return {"aOnly": a_only, "bOnly": b_only, "p": p,
            "difference": (sum(x["correct"] for x in a) - sum(y["correct"] for y in b)) / len(a)}


def gate(trained, control):
    """C17's primary test: trained thoughts against random thoughts read by the same reader."""
    test = exact_mcnemar(trained, control)
    test["passed"] = test["difference"] >= GATE_MARGIN and test["p"] < GATE_P
    return test


SECONDARY = (("trained_latent", "rreader_random"), ("trained_latent", "text_notes"),
             ("trained_latent", "base_latent"), ("trained_latent", "alone"), ("base_latent", "base_random"),
             ("rreader_random", "alone"), ("trained_random", "alone"))


def accuracy(results):
    return round(sum(r["correct"] for r in results) / len(results), 4) if results else None


def combine(reports):
    """One report from several eval runs on the same questions: the systems, per-family
    accuracy, the gate and the secondary comparisons."""
    systems, origin = {}, {}
    first = None
    fields = ("model", "split", "count", "seed", "steps", "maxNewTokens")
    protocol = {tuple(r.get(f) for f in fields) for r in reports}
    if len(protocol) != 1:
        raise ValueError("the reports were run with different models, splits, counts, seeds, steps or token budgets")
    for index, report in enumerate(reports):
        for key, value in report["systems"].items():
            origin[key] = index
            if key in systems:
                raise ValueError(f"system {key} appears in two reports")
            questions = [r["question"] for r in value["results"]]
            if first is None:
                first = questions
            elif questions != first:
                raise ValueError(f"system {key} answered different questions or a different order")
            systems[key] = value
    families = {}
    for key, value in systems.items():
        by = {}
        for row in value["results"]:
            by.setdefault(row["family"], []).append(row)
        families[key] = {family: accuracy(rows) for family, rows in sorted(by.items())}
    out = {"systems": {k: v["summary"] for k, v in systems.items()}, "byFamily": families, "comparisons": {}}
    out["protocol"] = dict(zip(fields, protocol.pop()))
    if "trained_latent" in systems and "trained_random" in systems:
        # The gate's two arms must come from one eval run: one checkpoint, loaded once (Codex
        # review of C17 run 1: two reports could pair checkpoints or step counts).
        if origin["trained_latent"] != origin["trained_random"]:
            raise ValueError("trained_latent and trained_random come from different eval runs")
        source = reports[origin["trained_latent"]]
        lora = (source.get("checkpoints") or {}).get("lora") or {}
        made = source.get("provenance") or {}
        if lora.get("task") != TASK:
            raise ValueError("trained_latent and trained_random were not run on a checkpoint split_facts trained")
        # Codex review round 3: a random-reader checkpoint, or one with no run id, could stand
        # in for the trained pair. The gate's checkpoint is a soft run with its adapter.
        if made.get("trainedMode") != "soft" or not made.get("adapter") or not (made.get("runId") or made.get("legacy")):
            raise ValueError("the gate needs a soft run's checkpoint, with its adapter and a run id")
        out["gate"] = gate(systems["trained_latent"]["results"], systems["trained_random"]["results"])
        out["gate"]["checkpoint"] = {k: made.get(k) for k in ("runId", "legacy", "scope")}
        rows = len(systems["trained_latent"]["results"])
        protocol = out["protocol"]
        out["gate"]["heldOut"] = (protocol["split"] == "test" and protocol["count"] == rows == HELD_OUT["count"]
                                  and protocol["steps"] == HELD_OUT["steps"]
                                  and protocol["maxNewTokens"] == HELD_OUT["maxNewTokens"])
    for a, b in SECONDARY:
        if a in systems and b in systems:
            out["comparisons"][f"{a} vs {b}"] = exact_mcnemar(systems[a]["results"], systems[b]["results"])
    return out


# ---------------------------------------------------------------- training
def train_parser(sub):
    p = sub.add_parser("train", help="train the thought adapter and the reader LoRA")
    p.add_argument("--model", default="Qwen/Qwen2.5-3B-Instruct")
    p.add_argument("--mode", choices=("soft", "random"), default="soft",
                   help="soft trains the adapter and the reader; random trains only the reader (the control)")
    p.add_argument("--steps", type=int, default=8, help="latent steps per thinking agent")
    p.add_argument("--count", type=int, default=3000, help="training questions")
    p.add_argument("--dev-count", type=int, default=150, help="dev questions scored after training")
    p.add_argument("--lora-scope", choices=("reader", "all"), default="reader",
                   help="reader: the LoRA is on only while the solver reads (run 1); all: the thinking agents "
                        "write with it too (run 2)")
    p.add_argument("--max-new-tokens", type=int, default=256, help="decoding budget of the dev eval")
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--batch", type=int, default=4, help="questions per forward pass")
    p.add_argument("--grad-accum", type=int, default=1, help="batches per optimizer step")
    p.add_argument("--lr", type=float, default=2e-4)
    p.add_argument("--rank", type=int, default=64, help="adapter rank")
    p.add_argument("--lora-rank", type=int, default=16)
    p.add_argument("--lora-alpha", type=float, default=32.0)
    p.add_argument("--max-grad-norm", type=float, default=1.0, help="0 turns clipping off")
    p.add_argument("--log-every", type=int, default=25, help="optimizer steps between log lines")
    p.add_argument("--device", default="cuda")
    p.add_argument("--out", required=True)
    return p


def check_train(args):
    problems = []
    for name in ("steps", "count", "batch", "grad_accum", "rank", "lora_rank", "log_every"):
        if getattr(args, name) < 1:
            problems.append(f"--{name.replace('_', '-')} must be at least 1")
    if args.dev_count < 0:
        problems.append("--dev-count must be 0 or more")
    if not args.lr > 0:
        problems.append("--lr must be above 0")
    return problems


def _setup_args(args):
    """The namespace train.setup and train.save_checkpoint read."""
    return argparse.Namespace(level="both" if args.mode == "soft" else "lora", rank=args.rank,
                              lora_rank=args.lora_rank, lora_alpha=args.lora_alpha, lora_dropout=0.0,
                              lora_targets=None, seed=args.seed, mode=args.mode, steps=args.steps)


CLAIM = "c17-run.json"


def claim_folder(out):
    """Claim an empty output folder for one training run and return the run's id.

    The claim file is created exclusively, so two runs started into one folder cannot both
    write there (Codex review round 2 of C17: a soft and a random run could mix their
    adapter and LoRA). The id goes into every saved part, and eval checks they match."""
    import uuid
    os.makedirs(out, exist_ok=True)
    if any(name != CLAIM for name in os.listdir(out)):
        raise FileExistsError("the output folder is not empty; train into a new folder")
    run_id = uuid.uuid4().hex
    with open(os.path.join(out, CLAIM), "x") as handle:
        json.dump({"task": TASK, "runId": run_id}, handle)
    return run_id


def split_loss(team, chunk, steps, mode):
    """The training loss of one batch of items: the sealed split team, then the target."""
    close = team.close_turn()
    return team.latent_loss([item["question"] for item in chunk], [item["target"] + close for item in chunk], steps,
                            mode=mode, agents=3, views=hands(chunk), solver_questions=[item["ask"] for item in chunk],
                            sealed=True)


def run_latent(team, items, steps, mode, batch, max_new_tokens=64):
    """The sealed split team over items. Returns per-question results."""
    from .evaluate import correct
    results = []
    for start in range(0, len(items), batch):
        chunk = items[start:start + batch]
        answers, receipt = team.latent_mas([item["question"] for item in chunk], steps=steps,
                                           max_new_tokens=max_new_tokens, mode=mode, agents=3, views=hands(chunk),
                                           solver_questions=[item["ask"] for item in chunk], sealed=True)
        for item, answer, tokens in zip(chunk, answers, receipt.generated_tokens):
            results.append(_row(item, answer, correct(answer, item["gold"]), tokens, receipt.latent_vectors,
                                receipt.seconds / len(chunk)))
    return results


def _row(item, answer, right, tokens, vectors, seconds, **extra):
    return {"question": item["question"], "family": item["family"], "gold": item["gold"], "answer": answer,
            "correct": right, "tokens": tokens, "latentVectors": vectors, "cappedAgents": 0, "seconds": seconds,
            **extra}


def train(team, items, args, dev=(), log=print):
    """The C17 training loop. Returns the log (also written to <out>/train-log.json)."""
    import torch
    from .lora import set_lora_training
    from .train import rescale_remainder, save_checkpoint, setup

    shim = _setup_args(args)
    groups = setup(team, shim)
    # reader: the thinking agents write on the base weights; all: they write with the LoRA too.
    team.reader_lora = args.lora_scope == "reader"
    params = [p for group in groups.values() for p in group]
    optimizer = torch.optim.AdamW(params, lr=args.lr)
    cuda = str(team.device).startswith("cuda")
    if cuda:
        torch.cuda.reset_peak_memory_stats()
    record = {"task": TASK, "runId": claim_folder(args.out), "model": team.model_name, "config": dict(vars(args)),
              "trainable": {name: sum(p.numel() for p in group) for name, group in groups.items()},
              "examples": len(items), "history": [], "skipped": 0}
    log(json.dumps({"event": "start", "trainable": record["trainable"], "examples": len(items)}))
    rng = random.Random(args.seed)
    order = list(range(len(items)))
    rng.shuffle(order)
    batches = [[items[i] for i in order[s:s + args.batch]] for s in range(0, len(order), args.batch)]
    torch.manual_seed(args.seed)
    if team.adapter is not None:
        team.adapter.train()
    set_lora_training(team.model, True)
    step, pending, window, losses, start = 0, 0, [], [], time.perf_counter()
    record["skippedUpdates"] = 0

    def optimizer_step(pending, final=False):
        """One update from the `pending` batches whose gradients are summed in params
        (Codex review of C17 run 1: the last window was lost when its last batch was skipped,
        and a finite loss with a non-finite gradient reached AdamW)."""
        nonlocal step
        if pending < args.grad_accum:
            rescale_remainder(params, args.grad_accum, pending)
        norm = torch.nn.utils.clip_grad_norm_(params, args.max_grad_norm if args.max_grad_norm > 0 else math.inf)
        applied = math.isfinite(float(norm))
        if applied:
            optimizer.step()
            step += 1
        else:
            record["skippedUpdates"] += 1
        optimizer.zero_grad(set_to_none=True)
        # Logged after an applied update only, so a step number is never repeated or 0, and
        # the last (partial) window is logged too (Codex review round 2 of C17).
        if applied and window and (step % args.log_every == 0 or final):
            log_entry()

    def log_entry():
        entry = {"step": step, "loss": round(sum(window) / len(window), 5),
                 "seconds": round(time.perf_counter() - start, 1)}
        if cuda:
            entry["peakMemoryGB"] = round(torch.cuda.max_memory_allocated() / 2 ** 30, 2)
        record["history"].append(entry)
        log(json.dumps(entry))
        window.clear()

    for chunk in batches:
        loss = split_loss(team, chunk, args.steps, args.mode)
        value = float(loss.detach())
        if not math.isfinite(value):
            record["skipped"] += 1
            del loss
            continue
        (loss / args.grad_accum).backward()
        del loss
        window.append(value)
        losses.append(value)
        pending += 1
        if pending == args.grad_accum:
            optimizer_step(pending, final=chunk is batches[-1])
            pending = 0
    if pending:
        optimizer_step(pending, final=True)
    if step and window and (not record["history"] or record["history"][-1]["step"] != step):
        # The last applied update was not logged: the batches after it were skipped (round 3).
        log_entry()
    if step == 0:
        # Nothing trained: no checkpoint, so eval cannot load untrained weights as "trained".
        raise RuntimeError("no update was applied: every loss or gradient was non-finite")
    if team.adapter is not None:
        team.adapter.eval()
    set_lora_training(team.model, False)
    record["optimizerSteps"] = step
    record["firstLoss"] = round(sum(losses[:20]) / max(1, len(losses[:20])), 5)
    record["lastLoss"] = round(sum(losses[-20:]) / max(1, len(losses[-20:])), 5)
    record["seconds"] = round(time.perf_counter() - start, 1)
    if cuda:
        record["peakMemoryGB"] = round(torch.cuda.max_memory_allocated() / 2 ** 30, 2)
    save_checkpoint(team, shim, args.out, {"scope": args.lora_scope, "task": TASK, "runId": record["runId"]})
    if dev:
        with torch.no_grad():
            results = run_latent(team, list(dev), args.steps, args.mode, args.batch, args.max_new_tokens)
        record["devAccuracy"] = accuracy(results)
    path = os.path.join(args.out, "train-log.json")
    os.makedirs(args.out, exist_ok=True)
    with open(path + ".tmp", "w") as handle:
        json.dump(record, handle, indent=1)
    os.replace(path + ".tmp", path)
    log(json.dumps({"event": "done", "out": args.out, "seconds": record["seconds"], "lastLoss": record["lastLoss"],
                    "devAccuracy": record.get("devAccuracy")}))
    return record


# ---------------------------------------------------------------- eval
KINDS = ("single_full", "alone", "text_notes", "latent", "random")


def eval_parser(sub):
    p = sub.add_parser("eval", help="run systems on the held-out questions")
    p.add_argument("--model", default="Qwen/Qwen2.5-3B-Instruct")
    p.add_argument("--systems", required=True, help=f"comma list of {', '.join(KINDS)}")
    p.add_argument("--checkpoint", default=None, help="a directory written by train (adapter/ and lora/)")
    p.add_argument("--tag", default=None, help="key prefix of latent and random (default: base, or trained "
                                               "with a checkpoint)")
    p.add_argument("--split", choices=sorted(SPLITS), default="test")
    p.add_argument("--count", type=int, default=300)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--steps", type=int, default=8)
    p.add_argument("--batch", type=int, default=8)
    p.add_argument("--max-new-tokens", type=int, default=256)
    p.add_argument("--device", default="cuda")
    p.add_argument("--out", required=True)
    return p


def load_trained(team, folder):
    """Load a checkpoint that split_facts train wrote, refusing a mixed or partial one: the
    LoRA and (for a soft run) the adapter must carry this task and the same run id."""
    def config(part):
        path = os.path.join(folder, part, "lora.json" if part == "lora" else "adapter.json")
        if not os.path.isfile(path):
            return None
        with open(path) as handle:
            return json.load(handle)
    lora, adapter = config("lora"), config("adapter")
    if lora is None or lora.get("task") != TASK:
        raise SystemExit("the checkpoint was not written by latent_team.split_facts train")
    # Run 1 (2026-11-29) was written before run ids. Such a checkpoint loads only when neither
    # part has one, and the report marks it legacy (Codex review round 3).
    legacy = not lora.get("runId") and (adapter is None or not adapter.get("runId"))
    if not legacy and not lora.get("runId"):
        raise SystemExit("the adapter and the LoRA come from different training runs")
    if lora.get("trainedMode") == "soft" and adapter is None:
        raise SystemExit("a soft run's checkpoint has no adapter")
    if adapter is not None and (adapter.get("runId") != lora.get("runId") or adapter.get("task") != TASK):
        raise SystemExit("the adapter and the LoRA come from different training runs")
    loaded = team.load_checkpoints(adapter=os.path.join(folder, "adapter") if adapter is not None else None,
                                   lora=os.path.join(folder, "lora"))
    provenance = {"runId": lora.get("runId"), "legacy": legacy, "scope": lora.get("scope", "all"),
                  "trainedMode": lora.get("trainedMode"), "adapter": adapter is not None}
    return loaded, provenance


def system_key(kind, tag):
    return f"{tag}_{kind}" if kind in ("latent", "random") else kind


def run_system(team, kind, items, args):
    from .evaluate import correct
    if kind in ("latent", "random"):
        return run_latent(team, items, args.steps, "soft" if kind == "latent" else "random", args.batch,
                          args.max_new_tokens)
    results = []
    for start in range(0, len(items), args.batch):
        chunk = items[start:start + args.batch]
        notes = [None] * len(chunk)
        if kind == "text_notes":
            answers, receipt, notes = text_notes(team, hands(chunk), [item["ask"] for item in chunk], args.steps,
                                                 args.max_new_tokens)
        else:
            text = [item["question"] if kind == "single_full" else item["ask"] for item in chunk]
            answers, receipt = team.single(text, max_new_tokens=args.max_new_tokens)
        for item, answer, tokens, note in zip(chunk, answers, receipt.generated_tokens, notes):
            extra = {"notes": note} if note is not None else {}
            results.append(_row(item, answer, correct(answer, item["gold"]), tokens, 0,
                                receipt.seconds / len(chunk), **extra))
    return results


def evaluate(team, items, args, log=print):
    import torch
    from .evaluate import summarize
    kinds = args.systems.split(",")
    unknown = set(kinds) - set(KINDS)
    if unknown:
        raise SystemExit(f"unknown systems: {sorted(unknown)}")
    checkpoints, provenance = {}, None
    if args.checkpoint:
        if set(kinds) - {"latent", "random"}:
            # They would keep the base systems' names while running on trained weights.
            raise SystemExit("with --checkpoint only the latent and random systems run")
        checkpoints, provenance = load_trained(team, args.checkpoint)
        if "latent" in kinds and provenance["trainedMode"] != "soft":
            # Soft thoughts with a reader trained on random ones are not "trained thoughts".
            raise SystemExit("the latent system needs a checkpoint trained with --mode soft")
    tag = args.tag or ("trained" if args.checkpoint else "base")
    report = {"model": args.model, "split": args.split, "count": args.count, "seed": args.seed, "steps": args.steps,
              "maxNewTokens": args.max_new_tokens, "checkpoint": args.checkpoint, "checkpoints": checkpoints,
              "provenance": provenance,
              "systems": {}}
    for kind in kinds:
        key = system_key(kind, tag)
        # Seeded by the system's kind, not its key: the random arms of every checkpoint draw
        # the same noise whatever --tag says (Codex review of C17 run 1).
        torch.manual_seed(_seed(args.seed, kind))
        with torch.no_grad():
            results = run_system(team, kind, items, args)
        report["systems"][key] = {"summary": summarize(results), "results": results}
        log(json.dumps({"system": key, **report["systems"][key]["summary"]}))
        _write(args.out, report)
    return report


def _seed(seed, key):
    import zlib
    return (seed * 1_000_003 + zlib.crc32(key.encode())) % 2 ** 31


def _write(path, value):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path + ".tmp", "w") as handle:
        json.dump(value, handle, indent=1)
    os.replace(path + ".tmp", path)


def main(argv=None, team=None, log=print):
    parser = argparse.ArgumentParser(prog="python -m latent_team.split_facts", description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    train_parser(sub)
    eval_parser(sub)
    c = sub.add_parser("combine", help="merge eval reports and compute the gate")
    c.add_argument("reports", nargs="+")
    c.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    if args.command == "combine":
        reports = []
        for path in args.reports:
            with open(path) as handle:
                reports.append(json.load(handle))
        out = combine(reports)
        _write(args.out, out)
        log(json.dumps({k: out[k] for k in ("systems", "gate", "comparisons") if k in out}, indent=1))
        return out
    if args.command == "train":
        problems = check_train(args)
        if os.path.isdir(args.out) and os.listdir(args.out):
            # A second run into the same folder would leave the first run's adapter beside the
            # new LoRA, and eval would load both (Codex review of C17 run 1). claim_folder
            # closes the race of two runs started at once.
            problems.append("--out is not empty; train into a new folder")
        if problems:
            parser.error("; ".join(problems))
    if team is None:
        import torch
        from .team import LatentTeam
        team = LatentTeam(args.model, device=args.device, dtype=torch.bfloat16)
    if args.command == "train":
        return train(team, question_set("train", args.count, args.seed), args,
                     dev=question_set("dev", args.dev_count, args.seed) if args.dev_count else (), log=log)
    if args.count < 1 or args.batch < 1 or args.steps < 1:
        parser.error("--count, --batch and --steps must be at least 1")
    return evaluate(team, question_set(args.split, args.count, args.seed), args, log=log)


if __name__ == "__main__":
    main()
