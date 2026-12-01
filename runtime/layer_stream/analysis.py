"""T4 analysis: verdicts from the measured files and L2's per-item answers. Standard library only.

Inputs are the JSON files `measure.py` writes and the L2 run folder (`receive/<model>.json`,
whose `results[item][arm]["f1"]` holds token F1). Nothing here reads answers or passages
into the output; it reports means, paired intervals and timings.
"""
import json
import os

from latent_compare.models import MODELS
from latent_compare.run import fingerprint
from latent_compare.stats import compare, mean, paired_interval

SMALL = "qwen1.5"
BIG_READERS = ("qwen7", "llama8", "mistral7", "qwen14")
S2_LIMIT_SECONDS_PER_1K = 5.0
S2_LENGTH = "2048"
EXACT_ITEMS = 10
PLANNED_ITEMS = 200      # L2's main set, the item set the eval names
# Q2 is over the readers whose summaries L2 measured, as the eval planned; Qwen2.5-14B ran
# `text` only, so it has no Q2 row (Codex round 1, finding 4).
Q2_READERS = ("qwen7", "llama8", "mistral7")

# M2b-S training (Phi-3.5-mini to Qwen2.5-1.5B), from its log: steps, batch, passage tokens,
# measured seconds per step with the 3.8B sender resident.
M2BS_STAGES = ({"stage": 1, "steps": 15000, "batch": 4, "tokens": 256, "secPerStep": 0.567},
               {"stage": 2, "steps": 20000, "batch": 2, "tokens": 256, "secPerStep": 0.539})


def load(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def arm_f1(receive, arm):
    """{item id: F1} for one arm of a receive file's main-set items that have it without an error."""
    out = {}
    for item, record in receive["results"].items():
        if not item.startswith("main-"):
            continue
        value = record.get(arm)
        if isinstance(value, dict) and "f1" in value and "error" not in value:
            out[item] = value["f1"]
    return out


def paired(a, b):
    """compare() of a minus b over the items both have, with both means."""
    items = sorted(set(a) & set(b))
    if not items:
        return None
    left, right = [a[i] for i in items], [b[i] for i in items]
    # compare() rounds for display; the decision uses the unrounded lower end (Codex round 8).
    low, _ = paired_interval(left, right)
    return {**compare(left, right), "a": round(mean(left), 4), "b": round(mean(right), 4), "lowExact": low}


class BaselineMissing(ValueError):
    """The small model's own answers are absent or unusable, so Q1 and Q2 cannot be decided."""


def above_zero(result):
    return bool(result) and result.get("lowExact", result["low"]) > 0


def decide(comparisons, planned, items):
    """One check over planned readers: (pass, complete comparisons, readers without full coverage).

    A comparison counts only when it covers every planned item: one surviving item could
    otherwise decide the check (Codex round 3). The check passes when a complete comparison
    clears zero, fails when every planned reader has one and none does, and is otherwise None.
    """
    complete = {key: r for key, r in comparisons.items() if r is not None and r["n"] == items}
    lacking = [key for key in planned if key not in complete]
    if any(above_zero(r) for r in complete.values()):
        return True, complete, lacking
    return (None if lacking else False), complete, lacking


def planned_ids(items_file):
    """The planned main-set item IDs from L2's items.json: PLANNED_ITEMS unique IDs or a refusal."""
    ids = [item["id"] for item in items_file["main"]]
    if len(ids) != PLANNED_ITEMS or len(set(ids)) != PLANNED_ITEMS:
        raise ValueError(f"L2's main set must hold {PLANNED_ITEMS} unique items, not {len(set(ids))} of {len(ids)}.")
    return ids


def quality(receives, planned=None):
    """receives: {model key: receive file data}. Q1: each bigger reader's own text vs the small
    model's own text. Q2: each bigger reader's summary read by the small model vs the small text.

    planned: the item IDs every comparison must cover. Without it, the small model's usable
    answers stand in (unit tests). The report always passes L2's planned set, so a missing or
    errored baseline answer leaves every comparison partial instead of shrinking the set
    (Codex round 4)."""
    if SMALL not in receives:
        raise BaselineMissing(f"There is no {SMALL} answer file.")
    small = receives[SMALL]
    small_text = arm_f1(small, "text")
    if not small_text:
        raise BaselineMissing(f"{SMALL} has no main-set text answers to compare with.")
    planned = set(planned) if planned is not None else set(small_text)
    items = len(planned)

    def within(scores):
        # Every arm is cut to the planned items, so an extra ID cannot stand in for a missing
        # planned one and keep the count (Codex round 5).
        return {item: value for item, value in scores.items() if item in planned}

    small_text = within(small_text)
    if not small_text:
        raise BaselineMissing(f"{SMALL} has no answers to the planned items.")
    baseline_missing = items - len(small_text)
    # No items in common gives None (Codex round 2); partial coverage is reported, not decided on.
    q1_all = {key: paired(within(arm_f1(receives[key], "text")), small_text) for key in BIG_READERS if key in receives}
    q2_all = {key: paired(within(arm_f1(small, f"t2t:{key}")), small_text) for key in Q2_READERS}
    q1_pass, q1, q1_lacking = decide(q1_all, BIG_READERS, items)
    q2_pass, q2, q2_lacking = decide(q2_all, Q2_READERS, items)
    partial = {f"{check}:{key}": r for check, found in (("q1", q1_all), ("q2", q2_all))
               for key, r in found.items() if r is not None and r["n"] != items}
    return {"smallTextF1": round(mean(small_text.values()), 4), "items": items, "baselineMissing": baseline_missing,
            "q1": q1, "q2": q2, "partial": partial, "q1Lacking": q1_lacking, "q2Missing": q2_lacking,
            "q2Passing": sorted(key for key, r in q2.items() if above_zero(r)),
            "q1Pass": q1_pass, "q2Pass": q2_pass}


def exactness(resident, streamed, expected=None):
    """S1 and S3 from the two exact-*.json files: the same EXACT_ITEMS unique items, in the same order.

    zip() alone dropped the rows of the longer file, so a partial run could pass (Codex round 1).
    expected: the IDs measure.py's exact phase takes from the report's L2 manifest (its first
    EXACT_ITEMS main items); two files from another item set are refused (Codex round 5).
    """
    ids_a, ids_b = [a["id"] for a in resident["items"]], [b["id"] for b in streamed["items"]]
    if ids_a != ids_b or len(ids_a) != EXACT_ITEMS or len(set(ids_a)) != EXACT_ITEMS:
        raise ValueError(f"The resident and streamed exact runs must cover the same {EXACT_ITEMS} unique items, "
                         f"in the same order (got {len(ids_a)} and {len(ids_b)}).")
    if expected is not None and ids_a != list(expected):
        raise ValueError(f"The exact runs are not the first {EXACT_ITEMS} items of this L2 run's main set.")
    pairs = list(zip(resident["items"], streamed["items"]))
    argmax = sum(a["argmax"] == b["argmax"] for a, b in pairs)
    answers = sum(a["whole"] == b["whole"] for a, b in pairs)
    # S3: the moved cache must give the uninterrupted answer, not merely agree with the unmoved
    # split, which could share a wrong continuation (Codex round 1, finding 2).
    moved = sum(b["moved"] == b["split"] == b["whole"] for _, b in pairs)
    return {"items": len(pairs), "argmaxSame": argmax, "answerSame": answers, "movedSameAsSplitAndWhole": moved,
            "splitSameAsWhole": sum(b["split"] == b["whole"] for _, b in pairs),
            "residentSplitSameAsWhole": sum(a["split"] == a["whole"] for a, _ in pairs),
            "kvSerializedBytesMean": round(mean(b["kvSerializedBytes"] for _, b in pairs)),
            "prefixTokensMean": round(mean(b["prefixTokens"] for _, b in pairs), 1),
            "s1Pass": argmax == answers == len(pairs), "s3Pass": moved == len(pairs)}


def s2(timing):
    """S2 on the cpu-50 timing file."""
    row = timing["lengths"][S2_LENGTH]
    # Decided at full precision where the file has it (Codex round 8); older files hold the
    # median rounded to 0.1 ms, so their rate is recomputed from that, not from the rounded rate.
    seconds = row.get("prefillSecondsExact", row["prefillSeconds"])
    rate = seconds / int(S2_LENGTH) * 1000
    result = {"secondsPer1kTokens": round(rate, 4), "limit": S2_LIMIT_SECONDS_PER_1K,
              "pass": rate <= S2_LIMIT_SECONDS_PER_1K}
    # S2 is defined on pinned host memory. A run whose pinning failed fell back to pageable
    # copies: kept as a diagnostic, but it decides nothing (Codex round 9).
    if timing.get("mode") == "cpu" and timing.get("pinned") is False:
        result.update({"pass": None, "warning": "pinning failed: pageable copies, not the planned configuration"})
    return result


def stream_rate(resident, streamed, length=S2_LENGTH):
    """Seconds added per GiB streamed, from a resident and a streamed timing at one length."""
    extra = streamed["lengths"][length]["prefillSeconds"] - resident["lengths"][length]["prefillSeconds"]
    return extra / streamed["streamedGiBPerPass"] if streamed["streamedGiBPerPass"] else None


def mapper_cost(resident, streamed):
    """A scenario estimate of GPU hours for M2b-S's schedule with the streamed reader as the sender:
    each step adds one streamed prefill of batch x 256 tokens (measured as one sequence of that
    length) to M2b-S's step time. Not a bound either way: the 3.8B sender's own prefill is not
    subtracted, while the wider sender states and the training memory footprint are not added."""
    rows, total = [], 0.0
    for stage in M2BS_STAGES:
        tokens = stage["batch"] * stage["tokens"]
        key = str(tokens) if str(tokens) in streamed["lengths"] else min(
            streamed["lengths"], key=lambda k: abs(int(k) - tokens))
        added = streamed["lengths"][key]["prefillSeconds"]
        hours = stage["steps"] * (stage["secPerStep"] + added) / 3600
        rows.append({**stage, "streamedPrefillSeconds": added, "measuredAt": int(key), "hours": round(hours, 2)})
        total += hours
    baseline = sum(s["steps"] * s["secPerStep"] for s in M2BS_STAGES) / 3600
    return {"stages": rows, "hours": round(total, 2), "m2bsHours": round(baseline, 2)}


def verdict(s1, s2_pass, s3, q1, q2, summary_from_streamed=None):
    """The rule table fixed before the run. None for a check means it has no measurement.

    summary_from_streamed: whether a passing Q2 summary is known to come from the streamed
    checkpoint (True), known not to (False), or its checkpoint is not recorded (None). The build
    row claims a streamed reader's summary helps, which only the first shows (Codex rounds 2, 3).
    A failed check means no tested arm cleared the preset rule, not that it lost (round 3)."""
    # A measured failure that decides a row decides it even when a later check has no
    # measurement (Codex round 8): rows 1 and 2 need only the checks they name.
    if s1 is False or s2_pass is False:
        return "do not build: the read-once step is not affordable or not exact"
    if s1 and s2_pass and q1 is False:
        return "do not build: no bigger reader showed an improvement over the small reader under the preset rule"
    if None in (s1, s2_pass, s3, q1, q2):
        return "incomplete: a check has no measurement"
    if not s3:
        return "outside the rule table: the cache did not survive the move (S3 fails)"
    if q2 and summary_from_streamed is None:
        return ("rule table row 3 (build), unverified: the passing summary's checkpoint or streaming mode "
                "could not be verified against the streamed reader")
    if q2 and not summary_from_streamed:
        return ("rule table row 3 (build), but the passing summary was not written by the streamed reader "
                "(another checkpoint, or generated resident): run the streamed reader's own summaries before building")
    if q2:
        return "build: a streamed reader writing a summary helps small models"
    return ("do not build yet: a bigger reader read better under the preset rule, but no tested 40-word "
            "summary showed an improvement over the small model reading the passage; whether a trained mapper "
            "would carry the gain is unmeasured")


def run_label(run):
    """The label a measured run's own fields give it: resident, <source>-<percent> when the
    streamed share is a whole percent, else <source>-<streamed>of<layers>. measure.py names its
    files with this same function, so a name and its contents agree, and two shares of one model
    no longer round to one name (50 and 51 of 101 layers did, Codex round 4). Models with other
    layer counts can still share a percent label; measure.save refuses to overwrite such a file
    with a run of another model, checkpoint or layer count (Codex round 5)."""
    streamed, layers = run["streamedLayers"], run["layers"]
    if streamed == 0:
        return "resident"
    if (streamed * 100) % layers == 0:
        return f"{run['mode']}-{streamed * 100 // layers}"
    return f"{run['mode']}-{streamed}of{layers}"


def run_file(kind, run):
    """The file name measure.py writes a run to: timing-<label>.json or exact-<label>.json."""
    return f"{kind}-{run_label(run)}.json"


def check_runs(runs):
    """runs: {file name: data} for the timing and exact files. Every file's name must match the
    run it holds, and all must come from one model and one checkpoint (Codex round 1, finding 3).
    Files written before the checkpoint was recorded have none; that is reported, not guessed."""
    if not runs:
        return None
    for name, run in runs.items():
        label = name.split("-", 1)[1][:-len(".json")]
        if label != run_label(run):
            raise ValueError(f"{name} holds a {run_label(run)} run.")
    models = {run["model"] for run in runs.values()}
    checkpoints = {run.get("checkpoint") for run in runs.values()}
    if len(models) != 1 or len(checkpoints) != 1:
        raise ValueError(f"The runs mix models {sorted(models)} or checkpoints {sorted(map(str, checkpoints))}.")
    checkpoint = checkpoints.pop()
    return {"model": models.pop(), "checkpoint": checkpoint, "checkpointRecorded": checkpoint is not None,
            "files": sorted(runs)}


def summary_source(small, passing, provenance):
    """Whether a passing summary is known to have been written by the streamed reader.

    A receive file may record each sender as `summarySources: {key: {"checkpoint": id,
    "streamed": bool}}`; L2's files do not. True only when a passing sender has the streamed
    checkpoint and wrote its summaries streamed: the same checkpoint run resident shows nothing
    about streaming (Codex round 6). False when every passing sender is known to be another
    model, another checkpoint or resident; None when that cannot be told."""
    if not passing:
        return None
    recorded = small.get("summarySources") or {}
    streamed = provenance.get("checkpoint")
    known = []
    for key in passing:
        same_model = MODELS.get(key, {}).get("id") == provenance.get("model")
        source = recorded.get(key) or {}
        checkpoint, how = source.get("checkpoint"), source.get("streamed")
        if same_model and streamed is not None and checkpoint == streamed and how is True:
            return True
        known.append(not same_model or how is False
                     or (checkpoint is not None and streamed is not None and checkpoint != streamed))
    return False if all(known) else None


QWEN14_ID = "Qwen/Qwen2.5-14B-Instruct-AWQ"   # T4's own direct-answer run, not in L2's registry


def check_reader(key, data):
    """A receive file must hold the reader its slot names: a copy under another reader's name
    passes the item check (Codex round 7). L2 records `model: {key, id}`; T4's first 14B file
    recorded the bare key, which is accepted for that slot only and has no id to check."""
    model = data.get("model")
    expected = QWEN14_ID if key == "qwen14" else MODELS.get(key, {}).get("id")
    if isinstance(model, str):
        if not (key == "qwen14" and model == "qwen14"):
            raise ValueError(f"The {key} slot holds a file for {model}.")
        return
    if not isinstance(model, dict) or model.get("key") != key or model.get("id") != expected:
        got = model.get("key") if isinstance(model, dict) else model
        raise ValueError(f"The {key} slot holds a file for {got}, not {expected}.")


def check_items(receives, items_file, exact_files=()):
    """Every quality and exact file must come from this L2 item set (Codex round 6): IDs alone
    can match while a passage or question changed. L2's receive files record `itemsId`, which
    must equal the manifest's fingerprint. T4's own files written before the field existed are
    listed as unverified rather than refused."""
    items_id = fingerprint(items_file)
    unverified = []
    for key, data in sorted(receives.items()):
        check_reader(key, data)
        if "itemsId" not in data:
            unverified.append(f"receive:{key}")
        elif data["itemsId"] != items_id:
            raise ValueError(f"The {key} answers were made from another item set ({data['itemsId']}, "
                             f"this L2 run is {items_id}).")
    for name, data in sorted(exact_files):
        if "itemsId" not in data:
            unverified.append(name)
        elif data["itemsId"] != items_id:
            raise ValueError(f"{name} was made from another item set.")
    return {"itemsId": items_id, "unverified": unverified}


def report(out, l2):
    receives = {}
    for name in os.listdir(os.path.join(l2, "receive")):
        if name.endswith(".json"):
            receives[name[:-5]] = load(os.path.join(l2, "receive", name))
    if os.path.exists(os.path.join(out, "receive-qwen14.json")):
        receives["qwen14"] = load(os.path.join(out, "receive-qwen14.json"))
    timings = {name[len("timing-"):-5]: load(os.path.join(out, name)) for name in sorted(os.listdir(out))
               if name.startswith("timing-") and name.endswith(".json")}
    runs = {name: load(os.path.join(out, name)) for name in sorted(os.listdir(out))
            if name.endswith(".json") and name.startswith(("timing-", "exact-"))}
    items_file = load(os.path.join(l2, "items.json"))
    planned = planned_ids(items_file)   # in the manifest's order
    # Timing files are checked too: their passages come from the same manifest (Codex round 7).
    result = {"timings": timings, "provenance": check_runs(runs),
              "items": check_items(receives, items_file, sorted(runs.items()))}
    try:
        result["quality"] = quality(receives, planned)
    except BaselineMissing as missing:
        # Q1 and Q2 become incomplete; a measured S1 or S2 failure still decides row 1 (Codex round 9).
        result["quality"] = {"incomplete": str(missing), "q1Pass": None, "q2Pass": None, "q2Passing": []}
    if os.path.exists(os.path.join(out, "exact-resident.json")) and os.path.exists(os.path.join(out, "exact-cpu-50.json")):
        result["exact"] = exactness(load(os.path.join(out, "exact-resident.json")),
                                    load(os.path.join(out, "exact-cpu-50.json")), planned[:EXACT_ITEMS])
    if "cpu-50" in timings:
        result["s2"] = s2(timings["cpu-50"])
        if "disk-50" in timings:
            result["s2Disk"] = s2(timings["disk-50"])
        if "resident" in timings:
            result["mapperCost"] = mapper_cost(timings["resident"], timings["cpu-50"])
            rates = {key: stream_rate(timings["resident"], t) for key, t in timings.items() if key != "resident"}
            result["secondsPerGiBStreamed"] = {key: round(rate, 4) for key, rate in rates.items() if rate is not None}
    exact, provenance = result.get("exact", {}), result["provenance"] or {}
    from_streamed = summary_source(receives.get(SMALL, {}), result["quality"]["q2Passing"], provenance)
    result["summaryFromStreamed"] = from_streamed
    result["verdict"] = verdict(exact.get("s1Pass"), result.get("s2", {}).get("pass"), exact.get("s3Pass"),
                                result["quality"]["q1Pass"], result["quality"]["q2Pass"], from_streamed)
    return result
