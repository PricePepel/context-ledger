"""C17 (training the sealed latent team on synthetic split facts). The generator and the
statistics run with the standard library; the rest uses the tiny model of
test_latent_training on the CPU and skips without torch."""
import contextlib
import io
import json
import os
import re
import tempfile
import unittest
from unittest import mock

from tests.latent_team.test_latent_training import HAVE_TORCH, QUESTION, tiny_team

if HAVE_TORCH:
    import torch

NUMBER = re.compile(r"\d+")


def expected_answer(item):
    numbers = [[int(n) for n in NUMBER.findall(fact)] for fact in item["facts"]]
    if item["family"] == "sum":
        return numbers[0][0] + numbers[1][0] + numbers[2][0]
    if item["family"] == "price":
        return numbers[2][0] * numbers[0][0] + numbers[1][0]
    return numbers[0][0] - numbers[1][0] + numbers[2][0]


def rows(correct, questions=None):
    questions = questions or [f"q{i}" for i in range(len(correct))]
    return [{"question": q, "correct": c, "family": "sum"} for q, c in zip(questions, correct)]


class GeneratorTest(unittest.TestCase):
    def test_a_set_is_reproducible_by_seed_and_changes_with_it(self):
        from latent_team.split_facts import question_set
        self.assertEqual(question_set("test", 30, seed=0), question_set("test", 30, seed=0))
        self.assertNotEqual(question_set("test", 30, seed=0), question_set("test", 30, seed=1))
        self.assertNotEqual([q["question"] for q in question_set("train", 30)],
                            [q["question"] for q in question_set("dev", 30)])

    def test_every_question_has_three_facts_an_ask_and_the_right_answer(self):
        from latent_team.split_facts import FAMILIES, question_set
        for split in ("train", "dev", "test"):
            items = question_set(split, 90, seed=3)
            self.assertEqual([item["family"] for item in items[:3]], list(FAMILIES))
            for item in items:
                self.assertEqual(len(item["facts"]), 3)
                self.assertTrue(item["ask"].endswith("?"))
                self.assertEqual(item["question"], " ".join(item["facts"] + [item["ask"]]))
                self.assertEqual(item["answer"], expected_answer(item))
                self.assertGreater(item["answer"], 0)
                self.assertEqual(item["gold"], float(item["answer"]))
                self.assertTrue(item["target"].endswith(f"The answer is {item['answer']}."))
                # The ask holds no number: the numbers are in the facts only.
                self.assertIsNone(NUMBER.search(item["ask"]))

    def test_the_test_split_shares_no_name_or_object_with_training(self):
        from latent_team import split_facts as sf
        self.assertFalse(set(sf.TRAIN_NAMES) & set(sf.TEST_NAMES))
        self.assertFalse(set(sf.TRAIN_OBJECTS) & set(sf.TEST_OBJECTS))
        train_words = set(sf.TRAIN_NAMES) | set(sf.TRAIN_OBJECTS) | {w for pair in sf.TRAIN_ITEMS for w in pair}
        test_words = set(sf.TEST_NAMES) | set(sf.TEST_OBJECTS) | {w for pair in sf.TEST_ITEMS for w in pair}
        self.assertFalse(train_words & test_words)
        for item in sf.question_set("test", 300):
            words = set(re.findall(r"[A-Za-z]+", item["question"]))
            self.assertFalse(words & train_words, item["question"])

    def test_each_agent_gets_its_own_fact_and_the_ask(self):
        from latent_team.split_facts import hands, question_set
        items = question_set("test", 4)
        views = hands(items)
        self.assertEqual(len(views), 3)
        for k in range(3):
            for item, hand in zip(items, views[k]):
                self.assertEqual(hand, f"{item['facts'][k]} {item['ask']}")

    def test_bad_arguments_are_refused(self):
        from latent_team.split_facts import question_set
        with self.assertRaises(ValueError):
            question_set("validation", 3)
        with self.assertRaises(ValueError):
            question_set("test", 0)


class StatisticsTest(unittest.TestCase):
    def test_the_gate_needs_both_the_margin_and_the_p_value(self):
        from latent_team.split_facts import gate
        # 40 / 0 of 100: a 40-point margin, p far below 0.001.
        self.assertTrue(gate(rows([True] * 40 + [False] * 60), rows([False] * 100))["passed"])
        # 9 / 0: p = 0.0039 and a 9-point margin, both short.
        result = gate(rows([True] * 9 + [False] * 91), rows([False] * 100))
        self.assertFalse(result["passed"])
        self.assertAlmostEqual(result["p"], 2 / 2 ** 9)
        # 60 / 48 of 1000: significant enough? no, and the margin is 1.2 points.
        a = rows([True] * 60 + [False] * 940)
        b = rows([False] * 60 + [True] * 48 + [False] * 892)
        self.assertFalse(gate(a, b)["passed"])
        # Each condition on its own (Codex review round 2): 12 / 2 of 100 has the 10-point
        # margin but p = 0.013; 120 / 60 of 1000 has p < 0.001 but a 6-point margin.
        result = gate(rows([True] * 12 + [False] * 88), rows([False] * 10 + [True] * 2 + [False] * 88))
        self.assertAlmostEqual(result["difference"], 0.10)
        self.assertGreater(result["p"], 0.001)
        self.assertFalse(result["passed"])
        result = gate(rows([True] * 120 + [False] * 880), rows([False] * 120 + [True] * 60 + [False] * 820))
        self.assertLess(result["p"], 0.001)
        self.assertFalse(result["passed"])

    def test_p_is_not_rounded(self):
        from latent_team.split_facts import exact_mcnemar
        result = exact_mcnemar(rows([True] * 20 + [False] * 5), rows([False] * 25))
        self.assertAlmostEqual(result["p"], 2 / 2 ** 20)
        self.assertNotEqual(result["p"], 0.0)

    def test_mismatched_questions_are_refused(self):
        from latent_team.split_facts import combine, exact_mcnemar
        with self.assertRaises(ValueError):
            exact_mcnemar(rows([True]), rows([True], ["other"]))
        summary = {"accuracy": 1}
        one = {"systems": {"alone": {"summary": summary, "results": rows([True, False])}}}
        two = {"systems": {"text_notes": {"summary": summary, "results": rows([True, False], ["q1", "q0"])}}}
        with self.assertRaises(ValueError):
            combine([one, two])
        with self.assertRaises(ValueError):
            combine([one, one])

    def test_combine_refuses_a_gate_from_two_runs_or_two_protocols(self):
        """Codex review of C17 run 1: two reports could pair checkpoints or step counts."""
        from latent_team.split_facts import combine
        summary = {"accuracy": 0}
        latent = {"steps": 8, "split": "test", "count": 2,
                  "systems": {"trained_latent": {"summary": summary, "results": rows([True, False])}}}
        random = {"steps": 8, "split": "test", "count": 2,
                  "systems": {"trained_random": {"summary": summary, "results": rows([False, False])}}}
        with self.assertRaises(ValueError):
            combine([latent, random])
        both = {"steps": 8, "split": "test", "count": 2, "checkpoints": {"lora": {"task": "c17-split-facts", "runId": "r1", "scope": "reader"}},
                "provenance": {"runId": "r1", "legacy": False, "scope": "reader", "trainedMode": "soft", "adapter": True},
                "systems": {**latent["systems"], **random["systems"]}}
        with self.assertRaises(ValueError):  # no checkpoint: the names alone prove no training
            combine([dict(both, checkpoints={})])
        other = {"steps": 1, "split": "test", "count": 2,
                 "systems": {"alone": {"summary": summary, "results": rows([False, False])}}}
        with self.assertRaises(ValueError):
            combine([both, other])
        report = combine([both, dict(other, steps=8)])
        self.assertEqual(report["protocol"]["steps"], 8)
        self.assertFalse(report["gate"]["heldOut"])  # 2 questions, not the 300 of the protocol
        self.assertEqual(report["gate"]["checkpoint"], {"runId": "r1", "legacy": False, "scope": "reader"})
        # Codex review round 3: a random-reader checkpoint, or one without a run id, is not
        # the trained pair.
        for made in ({"trainedMode": "random", "adapter": False, "runId": "r1"},
                     {"trainedMode": "soft", "adapter": True, "runId": None, "legacy": False},
                     {"trainedMode": "soft", "adapter": False, "runId": "r1"}, None):
            with self.assertRaises(ValueError):
                combine([dict(both, provenance=made), dict(other, steps=8)])
        legacy = {"trainedMode": "soft", "adapter": True, "runId": None, "legacy": True, "scope": "reader"}
        self.assertTrue(combine([dict(both, provenance=legacy), dict(other, steps=8)])["gate"]["checkpoint"]["legacy"])

    def test_held_out_means_the_whole_protocol(self):
        from latent_team.split_facts import combine
        summary = {"accuracy": 0}
        names = [f"q{i}" for i in range(300)]

        def report(**change):
            base = {"split": "test", "count": 300, "steps": 8, "maxNewTokens": 256,
                    "checkpoints": {"lora": {"task": "c17-split-facts", "runId": "r1"}}, "provenance": {"runId": "r1", "legacy": False, "scope": "reader", "trainedMode": "soft", "adapter": True},
                    "systems": {"trained_latent": {"summary": summary, "results": rows([True] * 300, names)},
                                "trained_random": {"summary": summary, "results": rows([False] * 300, names)}}}
            return {**base, **change}
        self.assertTrue(combine([report()])["gate"]["heldOut"])
        for change in ({"split": "dev"}, {"steps": 1}, {"maxNewTokens": 1}, {"count": 299}):
            self.assertFalse(combine([report(**change)])["gate"]["heldOut"], change)
        # Declared 300, answered 299 (round 3: the row count was not tested on its own).
        short = report()
        short["systems"] = {k: dict(v, results=v["results"][:299]) for k, v in short["systems"].items()}
        self.assertFalse(combine([short])["gate"]["heldOut"])

    def test_combine_reports_the_gate_families_and_comparisons(self):
        from latent_team.split_facts import combine
        summary = {"accuracy": 0}
        trained = rows([True] * 30 + [False] * 70)
        for row in trained[:50]:
            row["family"] = "price"
        report = combine([{"checkpoints": {"lora": {"task": "c17-split-facts", "runId": "r1", "scope": "reader"}}, "provenance": {"runId": "r1", "legacy": False, "scope": "reader", "trainedMode": "soft", "adapter": True}, "systems": {"trained_latent": {"summary": summary, "results": trained},
                                       "trained_random": {"summary": summary, "results": rows([False] * 100)}}},
                          {"systems": {"alone": {"summary": summary, "results": rows([False] * 100)}}}])
        self.assertTrue(report["gate"]["passed"])
        self.assertFalse(report["gate"]["heldOut"])  # no split or count recorded: not the held-out protocol
        self.assertEqual(report["byFamily"]["trained_latent"], {"price": 0.6, "sum": 0.0})
        self.assertEqual(report["comparisons"]["trained_latent vs alone"]["aOnly"], 30)
        self.assertNotIn("trained_latent vs text_notes", report["comparisons"])


class FakeTeam:
    """generate() records its prompts; enough for the text hand-off."""

    def __init__(self):
        self.calls = []
        self.grad = []

    def generate(self, prompts, max_new_tokens):
        self.calls.append((list(prompts), max_new_tokens))
        self.grad.append(torch.is_grad_enabled())
        if len(self.calls) <= 3:
            return [f"note {len(self.calls)} of row {row}" for row in range(len(prompts))], [5] * len(prompts)
        return ["The answer is 1."] * len(prompts), [4] * len(prompts)

    def _sync(self):
        pass


@unittest.skipUnless(HAVE_TORCH, "torch is not installed")
class TextNotesTest(unittest.TestCase):
    def test_each_note_reaches_the_solver_and_is_capped_at_the_budget(self):
        from latent_team.split_facts import hands, question_set, text_notes
        items = question_set("test", 2)
        team = FakeTeam()
        answers, receipt, notes = text_notes(team, hands(items), [item["ask"] for item in items], budget=8)
        self.assertEqual([budget for _, budget in team.calls[:3]], [8, 8, 8])
        for k in range(3):
            self.assertIn(items[0]["facts"][k], team.calls[k][0][0])
        solver_prompts = team.calls[3][0]
        self.assertEqual(notes[1], ["note 1 of row 1", "note 2 of row 1", "note 3 of row 1"])
        for row, prompt in enumerate(solver_prompts):
            for k in range(1, 4):
                self.assertIn(f"{k}. note {k} of row {row}", prompt)
            self.assertIn(items[row]["ask"], prompt)
            for fact in items[row]["facts"]:
                self.assertNotIn(fact, prompt)  # only the notes carry the facts
        self.assertEqual(receipt.generated_tokens, [19, 19])
        # team.generate is not decorated: with autograd on, every decode step's graph stays
        # in memory (a 3B run grew past 30 GiB in 200 steps). The hand-off turns it off.
        self.assertEqual(team.grad, [False] * 4)


def reader_team(seed=0):
    """A tiny team with a LoRA whose B is not zero, so it changes what the model computes."""
    from latent_team.lora import inject_lora, lora_modules
    team = tiny_team(seed)
    inject_lora(team.model, rank=2)
    generator = torch.Generator().manual_seed(5)
    with torch.no_grad():
        for _, module in lora_modules(team.model):
            module.lora_B.copy_(torch.randn(module.lora_B.shape, generator=generator) * 0.5)
    return team


def memory_keys(memory):
    return [layer.keys.clone() for layer in memory.layers]


@unittest.skipUnless(HAVE_TORCH, "torch is not installed")
class ReaderLoraTest(unittest.TestCase):
    def test_switched_off_a_lora_model_computes_the_base_model(self):
        from latent_team.lora import lora_modules, lora_switched
        base = tiny_team()
        team = reader_team()
        ids, mask = base.render([QUESTION])
        with torch.no_grad():
            plain = base.forward(None, None, ids=ids, mask=mask)[0].logits
            on = team.forward(None, None, ids=ids, mask=mask)[0].logits
            with lora_switched(team.model, False):
                off = team.forward(None, None, ids=ids, mask=mask)[0].logits
        self.assertFalse(torch.allclose(plain, on))
        self.assertTrue(torch.equal(plain, off))
        self.assertTrue(all(module.enabled for _, module in lora_modules(team.model)))  # restored

    def test_the_thinking_agents_write_on_the_base_weights_and_the_solver_reads_with_the_lora(self):
        from latent_team.split_facts import hands, question_set
        from tests.latent_team.test_agent_scale import solver_logits
        items = question_set("test", 1)
        views = hands(items)
        base, team = tiny_team(), reader_team()
        torch.manual_seed(0)
        with torch.no_grad():
            base_memory, base_mask, base_hide = base.chain([i["question"] for i in items], 2, "soft",
                                                           roles=("planner", "critic", "refiner"), views=views,
                                                           sealed=True)
            team.reader_lora = True
            memory, mask, hide = team.chain([i["question"] for i in items], 2, "soft",
                                            roles=("planner", "critic", "refiner"), views=views, sealed=True)
            for a, b in zip(memory_keys(base_memory), memory_keys(memory)):
                self.assertTrue(torch.equal(a, b))
            self.assertTrue(torch.equal(base_hide, hide))
            read_base = solver_logits(base, base_memory, base_mask, base_hide)
            read_lora = solver_logits(team, memory, mask, hide)
            self.assertFalse(torch.allclose(read_base, read_lora))
            # Without the reader scope the LoRA also changes what the agents write.
            team.reader_lora = False
            memory, _, _ = team.chain([i["question"] for i in items], 2, "soft",
                                      roles=("planner", "critic", "refiner"), views=views, sealed=True)
            self.assertFalse(all(torch.equal(a, b) for a, b in zip(memory_keys(base_memory), memory_keys(memory))))

    def test_an_unknown_scope_is_refused_on_load(self):
        from latent_team.lora import save_lora
        team = reader_team()
        with tempfile.TemporaryDirectory() as folder:
            save_lora(team.model, folder, {"scope": "writer"})
            with self.assertRaises(ValueError):
                tiny_team().load_checkpoints(lora=folder)
            save_lora(team.model, folder, {"scope": "reader"})
            fresh = tiny_team()
            fresh.load_checkpoints(lora=folder)
            self.assertTrue(fresh.reader_lora)
            save_lora(team.model, folder)  # cycles 13 and 14: no scope, the LoRA is everywhere
            fresh = tiny_team()
            fresh.load_checkpoints(lora=folder)
            self.assertFalse(fresh.reader_lora)


@unittest.skipUnless(HAVE_TORCH, "torch is not installed")
class SplitLossTest(unittest.TestCase):
    def test_the_sealed_split_loss_trains_the_adapter_and_the_reader_and_nothing_else(self):
        from latent_team.split_facts import _setup_args, split_loss, question_set, train_parser
        from latent_team.train import setup
        import argparse
        sub = argparse.ArgumentParser().add_subparsers()
        args = train_parser(sub).parse_args(["--out", "unused", "--rank", "4", "--lora-rank", "2"])
        team = tiny_team()
        groups = setup(team, _setup_args(args))
        team.reader_lora = True
        with torch.no_grad():  # B starts at zero: make the reader and the adapter live
            for p in groups["lora"][1::2]:
                p.normal_(0, 0.1)
            team.adapter.B.weight.normal_(0, 0.1)
        loss = split_loss(team, question_set("train", 2), 2, "soft")
        loss.backward()
        self.assertTrue(torch.isfinite(loss))
        self.assertGreater(float(team.adapter.A.weight.grad.abs().sum()), 0)
        self.assertGreater(sum(float(p.grad.abs().sum()) for p in groups["lora"] if p.grad is not None), 0)
        base = [p for name, p in team.model.named_parameters() if "lora_" not in name]
        self.assertTrue(base)
        self.assertTrue(all(p.grad is None for p in base))

    def test_the_sealed_loss_hides_the_prompts_from_the_solver_forward(self):
        from latent_team.split_facts import split_loss, question_set
        team = tiny_team()
        calls = []
        real = team.forward

        def spy(*args, **kwargs):
            calls.append(kwargs.get("hide"))
            return real(*args, **kwargs)
        team.forward = spy
        with torch.no_grad():
            split_loss(team, question_set("train", 1), 1, "soft")
        solver = calls[-1]
        self.assertIsNotNone(solver)
        self.assertGreater(int(solver.sum()), 0)

    def test_the_default_latent_loss_is_the_three_agent_loss(self):
        from latent_team.team import LATENT_PROMPTS, target_loss
        from tests.latent_team.test_latent_training import target
        team = tiny_team()
        torch.manual_seed(0)
        new = team.latent_loss([QUESTION], [target(team)], 2)
        # The cycle 13 body, written out: working memory, the solver turn, the target.
        torch.manual_seed(0)
        memory, mask = team.working_memory([QUESTION], 2, "soft")
        ids, new_mask, labels = team.target_batch([LATENT_PROMPTS["solver"].format(question=QUESTION)],
                                                  [target(team)])
        out, _ = team.forward(memory, mask, ids=ids, mask=new_mask, hidden_only=True)
        old = target_loss(out.last_hidden_state, labels, team.model.get_output_embeddings())
        self.assertTrue(torch.equal(new, old))


@unittest.skipUnless(HAVE_TORCH, "torch is not installed")
class RunnerTest(unittest.TestCase):
    def test_training_lowers_the_loss_and_the_checkpoint_loads_back_as_a_reader(self):
        from latent_team.split_facts import main, question_set, split_loss
        team = tiny_team()
        probe = question_set("train", 4, seed=9)
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "soft")
            lines = []
            with torch.no_grad():
                torch.manual_seed(0)
                before = float(split_loss(team, probe, 2, "soft"))
            record = main(["train", "--count", "48", "--dev-count", "3", "--steps", "2", "--batch", "4",
                           "--grad-accum", "1", "--lr", "0.01", "--rank", "4", "--lora-rank", "4", "--log-every",
                           "4", "--device", "cpu", "--out", out], team=team, log=lines.append)
            with torch.no_grad():
                torch.manual_seed(0)
                after = float(split_loss(team, probe, 2, "soft"))
            self.assertLess(after, before)
            self.assertEqual(record["optimizerSteps"], 12)
            self.assertIn("devAccuracy", record)
            self.assertTrue(team.reader_lora)
            with open(os.path.join(out, "lora", "lora.json")) as handle:
                self.assertEqual(json.load(handle)["scope"], "reader")
            fresh = tiny_team()
            loaded = fresh.load_checkpoints(adapter=os.path.join(out, "adapter"), lora=os.path.join(out, "lora"))
            self.assertTrue(fresh.reader_lora)
            self.assertEqual(loaded["lora"]["scope"], "reader")
            with torch.no_grad():
                torch.manual_seed(0)
                self.assertAlmostEqual(float(split_loss(fresh, probe, 2, "soft")), after, places=4)

    def test_the_random_control_trains_only_the_reader(self):
        from latent_team.split_facts import main
        team = tiny_team()
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "random")
            record = main(["train", "--mode", "random", "--count", "8", "--dev-count", "0", "--steps", "2",
                           "--batch", "4", "--lora-rank", "2", "--device", "cpu", "--out", out], team=team,
                          log=lambda line: None)
            self.assertEqual(set(record["trainable"]), {"lora"})
            self.assertFalse(os.path.exists(os.path.join(out, "adapter")))

    def test_a_used_output_folder_is_refused(self):
        """Codex review of C17 run 1: a random run into a soft run's folder left the soft
        adapter beside the new reader, and eval loaded both."""
        from latent_team.split_facts import main
        with tempfile.TemporaryDirectory() as folder:
            with open(os.path.join(folder, "train-log.json"), "w") as handle:
                handle.write("{}")
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                main(["train", "--count", "4", "--device", "cpu", "--out", folder], team=tiny_team(),
                     log=lambda line: None)

    def test_the_last_window_is_applied_when_its_last_batch_is_skipped(self):
        """Codex review of C17 run 1: a non-finite last batch skipped the only flush, so the
        window's finite gradients never reached the optimizer."""
        from latent_team import split_facts
        real = split_facts.split_loss
        calls = []

        def loss(team, chunk, steps, mode):
            calls.append(1)
            value = real(team, chunk, steps, mode)
            return value * float("nan") if len(calls) == 3 else value
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(split_facts, "split_loss", loss):
            record = split_facts.main(["train", "--count", "12", "--dev-count", "0", "--steps", "1", "--batch",
                                       "4", "--grad-accum", "4", "--rank", "2", "--lora-rank", "2", "--device",
                                       "cpu", "--out", os.path.join(folder, "run")], team=tiny_team(),
                                      log=lambda line: None)
        self.assertEqual(record["skipped"], 1)
        self.assertEqual(record["optimizerSteps"], 1)

    def test_an_update_with_a_non_finite_gradient_is_skipped(self):
        from latent_team import split_facts
        from latent_team.lora import lora_parameters
        real = split_facts.split_loss
        calls = []

        def loss(team, chunk, steps, mode):
            calls.append(1)
            value = real(team, chunk, steps, mode)
            if len(calls) > 1:
                return value
            first = lora_parameters(team.model)[0]
            # A finite value whose gradient is not: d sqrt(x) / dx at 0 is infinite.
            return value + 0 * torch.sqrt(first.sum() * 0)
        team = tiny_team()
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(split_facts, "split_loss", loss):
            record = split_facts.main(["train", "--count", "12", "--dev-count", "0", "--steps", "1", "--batch", "4",
                                       "--rank", "2", "--lora-rank", "2", "--device", "cpu", "--out",
                                       os.path.join(folder, "run")], team=team, log=lambda line: None)
        self.assertEqual((record["optimizerSteps"], record["skippedUpdates"]), (2, 1))
        self.assertTrue(all(torch.isfinite(p).all() for p in lora_parameters(team.model)))

    def test_the_writer_scope_trains_a_lora_the_thinking_agents_use(self):
        from latent_team.split_facts import main
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "all")
            team = tiny_team()
            main(["train", "--lora-scope", "all", "--count", "4", "--dev-count", "0", "--steps", "1", "--batch",
                  "4", "--rank", "2", "--lora-rank", "2", "--device", "cpu", "--out", out], team=team,
                 log=lambda line: None)
            self.assertFalse(team.reader_lora)
            with open(os.path.join(out, "lora", "lora.json")) as handle:
                self.assertEqual(json.load(handle)["scope"], "all")
            fresh = tiny_team()
            fresh.load_checkpoints(lora=os.path.join(out, "lora"))
            self.assertFalse(fresh.reader_lora)

    def test_a_mixed_or_partial_checkpoint_is_refused(self):
        """Codex review round 2: an adapter from one run beside a LoRA from another, or a soft
        run without its adapter, loaded as one trained system."""
        import shutil
        from latent_team.split_facts import main
        quiet = dict(log=lambda line: None)
        args = ["--count", "4", "--dev-count", "0", "--steps", "1", "--batch", "4", "--rank", "2", "--lora-rank",
                "2", "--device", "cpu"]
        evaluate = ["--systems", "latent", "--count", "3", "--steps", "1", "--max-new-tokens", "2", "--device", "cpu"]
        with tempfile.TemporaryDirectory() as folder:
            soft, other = os.path.join(folder, "soft"), os.path.join(folder, "other")
            main(["train", *args, "--out", soft], team=tiny_team(), **quiet)
            main(["train", "--mode", "random", *args, "--out", other], team=tiny_team(), **quiet)
            main(["eval", "--checkpoint", soft, *evaluate, "--out", os.path.join(folder, "ok.json")],
                 team=tiny_team(), **quiet)
            shutil.rmtree(os.path.join(soft, "lora"))
            shutil.copytree(os.path.join(other, "lora"), os.path.join(soft, "lora"))
            with self.assertRaises(SystemExit):
                main(["eval", "--checkpoint", soft, *evaluate, "--out", os.path.join(folder, "mixed.json")],
                     team=tiny_team(), **quiet)
            again = os.path.join(folder, "again")
            main(["train", *args, "--out", again], team=tiny_team(), **quiet)
            shutil.rmtree(os.path.join(again, "adapter"))
            with self.assertRaises(SystemExit):
                main(["eval", "--checkpoint", again, *evaluate, "--out", os.path.join(folder, "partial.json")],
                     team=tiny_team(), **quiet)

    def test_a_random_reader_checkpoint_cannot_run_the_trained_latent_system(self):
        from latent_team.split_facts import main
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "random")
            main(["train", "--mode", "random", "--count", "4", "--dev-count", "0", "--steps", "1", "--batch", "4",
                  "--lora-rank", "2", "--device", "cpu", "--out", out], team=tiny_team(), log=lambda line: None)
            with self.assertRaises(SystemExit):
                main(["eval", "--checkpoint", out, "--systems", "latent,random", "--count", "3", "--steps", "1",
                      "--device", "cpu", "--out", os.path.join(folder, "r.json")], team=tiny_team(),
                     log=lambda line: None)

    def test_a_run_1_checkpoint_without_run_ids_loads_as_legacy(self):
        """Round 3: run 1 was written before run ids; it loads only when neither part has one."""
        from latent_team.split_facts import main
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "soft")
            main(["train", "--count", "4", "--dev-count", "0", "--steps", "1", "--batch", "4", "--rank", "2",
                  "--lora-rank", "2", "--device", "cpu", "--out", out], team=tiny_team(), log=lambda line: None)

            def strip(part, name):
                path = os.path.join(out, part, name)
                with open(path) as handle:
                    config = json.load(handle)
                config.pop("runId")
                with open(path, "w") as handle:
                    json.dump(config, handle)
            strip("lora", "lora.json")
            evaluate = ["--systems", "latent,random", "--count", "3", "--steps", "1", "--max-new-tokens", "2",
                        "--device", "cpu"]
            with self.assertRaises(SystemExit):  # one part still has a run id: not a run 1 checkpoint
                main(["eval", "--checkpoint", out, *evaluate, "--out", os.path.join(folder, "a.json")],
                     team=tiny_team(), log=lambda line: None)
            strip("adapter", "adapter.json")
            report = main(["eval", "--checkpoint", out, *evaluate, "--out", os.path.join(folder, "b.json")],
                          team=tiny_team(), log=lambda line: None)
            self.assertTrue(report["provenance"]["legacy"])

    def test_the_last_applied_update_is_logged_when_later_batches_are_skipped(self):
        from latent_team import split_facts
        real = split_facts.split_loss
        calls = []

        def loss(team, chunk, steps, mode):
            calls.append(1)
            value = real(team, chunk, steps, mode)
            return value if len(calls) == 1 else value * float("nan")
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(split_facts, "split_loss", loss):
            record = split_facts.main(["train", "--count", "8", "--dev-count", "0", "--steps", "1", "--batch", "4",
                                       "--log-every", "25", "--rank", "2", "--lora-rank", "2", "--device", "cpu",
                                       "--out", os.path.join(folder, "run")], team=tiny_team(), log=lambda line: None)
        self.assertEqual(record["optimizerSteps"], 1)
        self.assertEqual([entry["step"] for entry in record["history"]], [1])

    def test_two_runs_cannot_claim_one_folder(self):
        from latent_team.split_facts import claim_folder
        with tempfile.TemporaryDirectory() as folder:
            claim_folder(folder)
            with self.assertRaises(FileExistsError):
                claim_folder(folder)

    def test_a_checkpoint_runs_only_the_latent_systems(self):
        from latent_team.split_facts import main
        with tempfile.TemporaryDirectory() as folder:
            ckpt = os.path.join(folder, "soft")
            main(["train", "--count", "4", "--dev-count", "0", "--steps", "1", "--batch", "4", "--rank", "2",
                  "--lora-rank", "2", "--device", "cpu", "--out", ckpt], team=tiny_team(), log=lambda line: None)
            with self.assertRaises(SystemExit):
                main(["eval", "--checkpoint", ckpt, "--systems", "alone,latent", "--count", "3", "--device", "cpu",
                      "--out", os.path.join(folder, "r.json")], team=tiny_team(), log=lambda line: None)

    def test_a_run_with_no_applied_update_saves_nothing(self):
        from latent_team import split_facts
        real = split_facts.split_loss
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(
                split_facts, "split_loss", lambda *a: real(*a) * float("nan")):
            out = os.path.join(folder, "run")
            with self.assertRaises(RuntimeError):
                split_facts.main(["train", "--count", "8", "--dev-count", "0", "--steps", "1", "--batch", "4",
                                  "--lora-rank", "2", "--device", "cpu", "--out", out], team=tiny_team(),
                                 log=lambda line: None)
            self.assertFalse(os.path.exists(os.path.join(out, "lora")))

    def test_the_log_has_each_applied_step_once_and_the_last_one(self):
        from latent_team.split_facts import main
        lines = []
        with tempfile.TemporaryDirectory() as folder:
            record = main(["train", "--count", "20", "--dev-count", "0", "--steps", "1", "--batch", "4",
                           "--grad-accum", "2", "--log-every", "2", "--rank", "2", "--lora-rank", "2", "--device",
                           "cpu", "--out", os.path.join(folder, "run")], team=tiny_team(), log=lines.append)
        steps = [entry["step"] for entry in record["history"]]
        self.assertEqual(record["optimizerSteps"], 3)  # 5 batches, two per step, the last alone
        self.assertEqual(steps, [2, 3])

    def test_printed_lines_escape_what_a_tag_contains(self):
        from latent_team.split_facts import main
        lines = []
        with tempfile.TemporaryDirectory() as folder:
            main(["eval", "--systems", "random", "--tag", "x\nFAKE " + chr(0x202E), "--count", "3", "--steps", "1",
                  "--max-new-tokens", "2", "--device", "cpu", "--out", os.path.join(folder, "r.json")],
                 team=tiny_team(), log=lines.append)
        self.assertTrue(lines)
        for line in lines:
            self.assertNotIn("\n", line)
            self.assertNotIn(chr(0x202E), line)

    def test_the_split_loss_is_the_sealed_team_with_the_ask_only(self):
        from latent_team.split_facts import hands, question_set, split_loss
        team = tiny_team()
        seen = {}
        team.latent_loss = lambda *args, **kwargs: seen.update(kwargs, args=args)
        items = question_set("train", 2)
        split_loss(team, items, 3, "random")
        self.assertTrue(seen["sealed"])
        self.assertEqual(seen["solver_questions"], [item["ask"] for item in items])
        self.assertEqual(seen["views"], hands(items))
        self.assertEqual((seen["mode"], seen["agents"], seen["args"][2]), ("random", 3, 3))
        self.assertTrue(all(t.endswith(team.close_turn()) for t in seen["args"][1]))

    def test_each_kind_runs_its_own_thought_mode_and_random_draws_do_not_depend_on_the_tag(self):
        from latent_team import split_facts
        modes = []
        real = split_facts.run_latent

        def spy(team, items, steps, mode, batch, max_new_tokens=64):
            modes.append(mode)
            return real(team, items, steps, mode, batch, max_new_tokens)
        common = ["--count", "3", "--steps", "2", "--batch", "3", "--max-new-tokens", "6", "--device", "cpu"]
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(split_facts, "run_latent", spy):
            a = split_facts.main(["eval", "--systems", "latent,random", "--tag", "a", "--out",
                                  os.path.join(folder, "a.json"), *common], team=tiny_team(), log=lambda line: None)
            b = split_facts.main(["eval", "--systems", "random", "--tag", "b", "--out", os.path.join(folder, "b.json"),
                                  *common], team=tiny_team(), log=lambda line: None)
        self.assertEqual(modes, ["soft", "random", "random"])
        seeds = []
        real_seed = torch.manual_seed
        teams = {"a": tiny_team(), "b": tiny_team()}
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(torch, "manual_seed",
                                                                         lambda n: seeds.append(n) or real_seed(n)):
            for tag in ("a", "b"):
                split_facts.main(["eval", "--systems", "random", "--tag", tag, "--out",
                                  os.path.join(folder, f"{tag}.json"), *common], team=teams[tag],
                                 log=lambda line: None)
        self.assertEqual(len(seeds), 2)
        self.assertEqual(seeds[0], seeds[1])

    def test_eval_writes_every_system_and_combine_gates_them(self):
        from latent_team.split_facts import main
        with tempfile.TemporaryDirectory() as folder:
            ckpt = os.path.join(folder, "soft")
            main(["train", "--count", "4", "--dev-count", "0", "--steps", "2", "--batch", "4", "--rank", "2",
                  "--lora-rank", "2", "--device", "cpu", "--out", ckpt], team=tiny_team(), log=lambda line: None)
            common = ["--count", "6", "--steps", "2", "--batch", "3", "--max-new-tokens", "4", "--device", "cpu"]
            base = os.path.join(folder, "base.json")
            report = main(["eval", "--systems", "single_full,alone,text_notes,latent,random", "--out", base, *common],
                          team=tiny_team(), log=lambda line: None)
            self.assertEqual(set(report["systems"]),
                             {"single_full", "alone", "text_notes", "base_latent", "base_random"})
            self.assertEqual(len(report["systems"]["text_notes"]["results"][0]["notes"]), 3)
            trained = os.path.join(folder, "trained.json")
            report = main(["eval", "--checkpoint", ckpt, "--systems", "latent,random", "--out", trained, *common],
                          team=tiny_team(), log=lambda line: None)
            self.assertEqual(set(report["systems"]), {"trained_latent", "trained_random"})
            self.assertIn("adapter", report["checkpoints"])
            combined = main(["combine", base, trained, "--out", os.path.join(folder, "c17.json")],
                            log=lambda line: None)
            self.assertIn("passed", combined["gate"])
            self.assertTrue(combined["gate"]["checkpoint"]["runId"])
            self.assertIn("trained_latent vs text_notes", combined["comparisons"])
            self.assertEqual(set(combined["byFamily"]["alone"]), {"sum", "price", "chain"})

    def test_eval_refuses_a_lora_that_split_facts_did_not_train(self):
        from latent_team.lora import save_lora
        from latent_team.split_facts import main
        team = reader_team()
        with tempfile.TemporaryDirectory() as folder:
            save_lora(team.model, os.path.join(folder, "lora"))
            with self.assertRaises(SystemExit):
                main(["eval", "--checkpoint", folder, "--systems", "latent", "--count", "3", "--steps", "1",
                      "--device", "cpu", "--out", os.path.join(folder, "r.json")], team=tiny_team(),
                     log=lambda line: None)


if __name__ == "__main__":
    unittest.main()
