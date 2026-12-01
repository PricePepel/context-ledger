"""T4 layer streaming: the analysis (standard library) and the streamer's name split (torch).

The streamer itself runs only in the WSL venv; its checks skip without torch.
"""
import unittest
import unittest.mock

from layer_stream import analysis

try:
    import torch  # noqa: F401
    HAVE_TORCH = True
except ImportError:
    HAVE_TORCH = False


def receive(rows):
    return {"results": {item: {arm: {"f1": value} for arm, value in arms.items()} for item, arms in rows.items()}}


class QualityTest(unittest.TestCase):
    def setUp(self):
        small = {f"main-{i:03}": {"text": 0.5, "t2t:qwen7": 0.2, "t2t:llama8": 0.3, "t2t:mistral7": 0.4}
                 for i in range(40)}
        small["long-000"] = {"text": 0.0}
        self.receives = {"qwen1.5": {"results": {
            item: {arm: (value if isinstance(value, dict) else {"f1": value}) for arm, value in arms.items()}
            for item, arms in small.items()}},
            "qwen7": receive({f"main-{i:03}": {"text": 0.9} for i in range(40)})}

    def test_q1_passes_when_a_bigger_reader_reads_better_and_q2_fails_on_worse_summaries(self):
        result = analysis.quality(self.receives)
        self.assertEqual(result["items"], 40)       # edge-group items are left out
        self.assertTrue(result["q1Pass"])
        self.assertAlmostEqual(result["q1"]["qwen7"]["diff"], 0.4)
        self.assertFalse(result["q2Pass"])
        self.assertEqual(result["q2"]["qwen7"]["n"], 40)

    def test_an_errored_summary_is_not_scored_as_zero_and_leaves_coverage_partial(self):
        self.receives["qwen1.5"]["results"]["main-000"]["t2t:qwen7"] = {"error": "boom"}
        result = analysis.quality(self.receives)
        self.assertEqual(result["partial"]["q2:qwen7"]["n"], 39)
        self.assertIsNone(result["q2Pass"])

    def test_q2_is_incomplete_when_a_planned_reader_has_no_summaries(self):
        # Codex round 1, finding 4: missing summary data read as a Q2 failure.
        for record in self.receives["qwen1.5"]["results"].values():
            record.pop("t2t:llama8", None)
        result = analysis.quality(self.receives)
        self.assertIsNone(result["q2Pass"])
        self.assertEqual(result["q2Missing"], ["llama8"])
        self.assertTrue(analysis.verdict(True, True, True, True, result["q2Pass"]).startswith("incomplete"))

    def test_qwen14_has_no_q2_row_because_it_ran_text_only(self):
        self.receives["qwen14"] = receive({f"main-{i:03}": {"text": 0.8} for i in range(40)})
        result = analysis.quality(self.receives)
        self.assertIn("qwen14", result["q1"])
        self.assertNotIn("qwen14", result["q2"])
        self.assertFalse(result["q2Pass"])

    def test_comparisons_with_no_items_in_common_are_missing_not_failed(self):
        # Codex round 2, finding 1: paired() gave None and Q2 still read as a failure.
        small = self.receives["qwen1.5"]["results"]
        for item in list(small):
            record = small.pop(item)
            small[item.replace("main-", "main-9")] = {"text": record["text"]}
            small[item] = {key: value for key, value in record.items() if key != "text"}
        self.receives["qwen7"] = receive({f"main-{i:03}": {"text": 0.9} for i in range(40)})
        result = analysis.quality(self.receives)
        self.assertEqual(result["q2"], {})
        self.assertIsNone(result["q2Pass"])
        self.assertIsNone(result["q1Pass"])         # no bigger reader shares an item either

    def test_one_surviving_item_cannot_decide_a_check(self):
        # Codex round 3, finding 1: a single paired item with a positive delta passed Q2.
        small = self.receives["qwen1.5"]["results"]
        for i, record in enumerate(small.values()):
            if i:
                record.pop("t2t:qwen7", None)
        small["main-001"]["t2t:qwen7"] = {"f1": 0.99}
        result = analysis.quality(self.receives)
        self.assertNotIn("qwen7", result["q2"])
        self.assertIn("q2:qwen7", result["partial"])
        self.assertIsNone(result["q2Pass"])

    def test_a_losing_reader_beside_missing_readers_leaves_q1_incomplete(self):
        self.receives["qwen7"] = receive({f"main-{i:03}": {"text": 0.1} for i in range(40)})
        result = analysis.quality(self.receives)
        self.assertIsNone(result["q1Pass"])
        self.assertEqual(result["q1Lacking"], ["llama8", "mistral7", "qwen14"])

    def test_a_missing_or_errored_baseline_answer_leaves_the_checks_incomplete(self):
        # Codex round 4, finding 1: the planned set shrank to the usable baseline answers.
        planned = sorted(self.receives["qwen1.5"]["results"])
        planned = [item for item in planned if item.startswith("main-")]
        self.receives["qwen1.5"]["results"]["main-000"]["text"] = {"error": "boom"}
        result = analysis.quality(self.receives, planned)
        self.assertEqual(result["baselineMissing"], 1)
        self.assertIsNone(result["q1Pass"])
        self.assertIsNone(result["q2Pass"])
        del self.receives["qwen1.5"]["results"]["main-001"]
        self.assertEqual(analysis.quality(self.receives, planned)["baselineMissing"], 2)

    def test_an_extra_id_cannot_stand_in_for_a_missing_planned_item(self):
        # Codex round 5, finding 1: the count stayed right while a planned item was swapped out.
        planned = [f"main-{i:03}" for i in range(40)]
        for record in (self.receives["qwen1.5"]["results"], self.receives["qwen7"]["results"]):
            record["main-999"] = record.pop("main-000")
        result = analysis.quality(self.receives, planned)
        self.assertEqual(result["baselineMissing"], 1)
        self.assertIsNone(result["q1Pass"])
        self.assertIsNone(result["q2Pass"])

    def test_the_planned_set_must_be_the_full_unique_main_set(self):
        good = {"main": [{"id": f"main-{i:03}"} for i in range(analysis.PLANNED_ITEMS)]}
        self.assertEqual(len(analysis.planned_ids(good)), analysis.PLANNED_ITEMS)
        with self.assertRaises(ValueError):
            analysis.planned_ids({"main": good["main"][:-1]})
        with self.assertRaises(ValueError):
            analysis.planned_ids({"main": good["main"][:-1] + [good["main"][0]]})

    def test_q1_without_any_bigger_reader_is_incomplete(self):
        del self.receives["qwen7"]
        self.assertIsNone(analysis.quality(self.receives)["q1Pass"])

    def test_a_tie_does_not_pass(self):
        self.receives["qwen7"] = receive({f"main-{i:03}": {"text": 0.5} for i in range(40)})
        self.assertFalse(analysis.quality(self.receives)["q1Pass"])


class ExactnessTest(unittest.TestCase):
    def rows(self, count=analysis.EXACT_ITEMS, **change):
        base = {"argmax": [1, 2, 3], "whole": [5], "split": [5], "moved": [5], "kvSerializedBytes": 10,
                "prefixTokens": 4}
        items = [{**base, "id": f"main-{i:03}"} for i in range(count)]
        items[0].update(change)
        return {"items": items}

    def test_identical_runs_pass_s1_and_s3(self):
        result = analysis.exactness(self.rows(), self.rows())
        self.assertTrue(result["s1Pass"])
        self.assertTrue(result["s3Pass"])

    def test_one_different_position_fails_s1(self):
        self.assertFalse(analysis.exactness(self.rows(), self.rows(argmax=[1, 2, 4]))["s1Pass"])

    def test_a_cache_that_changes_when_moved_fails_s3(self):
        self.assertFalse(analysis.exactness(self.rows(), self.rows(moved=[6]))["s3Pass"])

    def test_exact_files_from_another_item_set_are_refused(self):
        # Codex round 5, finding 2: two matching files from another L2 run passed S1 and S3.
        expected = [f"main-{i:03}" for i in range(analysis.EXACT_ITEMS)]
        self.assertTrue(analysis.exactness(self.rows(), self.rows(), expected)["s1Pass"])
        other = [f"main-{i:03}" for i in range(100, 100 + analysis.EXACT_ITEMS)]
        with self.assertRaises(ValueError):
            analysis.exactness(self.rows(), self.rows(), other)

    def test_different_items_are_refused(self):
        with self.assertRaises(ValueError):
            analysis.exactness(self.rows(), self.rows(id="main-900"))

    def test_partial_or_repeated_runs_are_refused(self):
        # Codex round 1, finding 1: zip() dropped the longer file's extra rows.
        with self.assertRaises(ValueError):
            analysis.exactness(self.rows(), self.rows(count=analysis.EXACT_ITEMS + 1))
        with self.assertRaises(ValueError):
            analysis.exactness(self.rows(count=3), self.rows(count=3))
        with self.assertRaises(ValueError):
            analysis.exactness(self.rows(id="main-001"), self.rows(id="main-001"))

    def test_a_moved_cache_that_agrees_with_a_wrong_split_fails_s3(self):
        # Codex round 1, finding 2: moved == split != whole used to pass.
        result = analysis.exactness(self.rows(), self.rows(split=[7], moved=[7]))
        self.assertFalse(result["s3Pass"])


class ProvenanceTest(unittest.TestCase):
    def run_of(self, streamed, mode="cpu", checkpoint="c170", model="m"):
        run = {"model": model, "mode": mode, "layers": 32, "streamedLayers": streamed}
        if checkpoint is not None:
            run["checkpoint"] = checkpoint
        return run

    def test_matching_runs_combine_and_record_the_checkpoint(self):
        result = analysis.check_runs({"timing-resident.json": self.run_of(0, "resident"),
                                      "timing-cpu-50.json": self.run_of(16), "exact-cpu-50.json": self.run_of(16)})
        self.assertEqual(result["checkpoint"], "c170")
        self.assertTrue(result["checkpointRecorded"])

    def test_mixed_checkpoints_models_or_misnamed_files_are_refused(self):
        # Codex round 1, finding 3: the report trusted file names.
        with self.assertRaises(ValueError):
            analysis.check_runs({"timing-cpu-50.json": self.run_of(16), "timing-cpu-75.json": self.run_of(24, checkpoint="other")})
        with self.assertRaises(ValueError):
            analysis.check_runs({"timing-cpu-50.json": self.run_of(16), "timing-cpu-75.json": self.run_of(24, model="n")})
        with self.assertRaises(ValueError):
            analysis.check_runs({"timing-cpu-50.json": self.run_of(24)})
        with self.assertRaises(ValueError):
            analysis.check_runs({"timing-cpu-50.json": self.run_of(16), "exact-resident.json": self.run_of(0, "resident", None)})

    def test_the_written_file_name_round_trips_for_a_share_that_is_not_exact(self):
        # Codex round 2, finding 2: --stream-share 0.6 wrote cpu-60, while 19 of 32 layers is cpu-59.
        layers = 32
        resident = layers - round(layers * 0.6)
        run = self.run_of(layers - resident)
        name = analysis.run_file("timing", run)
        self.assertEqual(name, "timing-cpu-19of32.json")
        self.assertTrue(analysis.check_runs({name: run})["checkpointRecorded"])

    def test_two_odd_layer_configurations_never_share_a_name(self):
        # Codex round 4, finding 2: 50 and 51 of 101 layers both rounded to cpu-50.
        names = {analysis.run_file("timing", {"mode": "cpu", "layers": 101, "streamedLayers": n}) for n in (50, 51)}
        self.assertEqual(names, {"timing-cpu-50of101.json", "timing-cpu-51of101.json"})
        self.assertEqual(analysis.run_label({"mode": "cpu", "layers": 32, "streamedLayers": 16}), "cpu-50")

    def test_runs_written_before_the_checkpoint_was_recorded_say_so(self):
        result = analysis.check_runs({"timing-cpu-50.json": self.run_of(16, checkpoint=None)})
        self.assertFalse(result["checkpointRecorded"])


class VerdictTest(unittest.TestCase):
    def test_the_rule_table(self):
        self.assertTrue(analysis.verdict(False, True, True, True, True).startswith("do not build: the read-once"))
        self.assertTrue(analysis.verdict(True, True, True, False, True).startswith("do not build: no bigger reader showed an improvement"))
        self.assertTrue(analysis.verdict(True, True, True, True, True, summary_from_streamed=True).startswith("build"))
        # Codex round 4, finding 4: without provenance the build row is unverified, not a build.
        self.assertTrue(analysis.verdict(True, True, True, True, True).startswith("rule table row 3 (build), unverified"))
        self.assertEqual(analysis.verdict(True, True, True, True, False),
                         "do not build yet: a bigger reader read better under the preset rule, but no tested "
                         "40-word summary showed an improvement over the small model reading the passage; whether "
                         "a trained mapper would carry the gain is unmeasured")

    def test_a_positive_estimate_whose_interval_crosses_zero_fails_without_claiming_a_loss(self):
        # Codex round 3, finding 3.
        self.assertFalse(analysis.above_zero({"diff": 0.05, "low": -0.01, "high": 0.11}))
        self.assertNotIn("less", analysis.verdict(True, True, True, True, False))
        self.assertNotIn("adds nothing", analysis.verdict(True, True, True, False, False))

    def test_build_needs_the_passing_summary_to_come_from_the_streamed_model(self):
        # Codex round 2, finding 3.
        self.assertTrue(analysis.verdict(True, True, True, True, True, summary_from_streamed=False)
                        .startswith("rule table row 3 (build), but the passing summary was not written by the streamed reader"))
        self.assertTrue(analysis.verdict(True, True, True, True, True, summary_from_streamed=None)
                        .startswith("rule table row 3 (build), unverified"))


class SummarySourceTest(unittest.TestCase):
    # Codex round 3, finding 2: the build gate matched a model name, not the checkpoint.
    streamed = {"model": "mistralai/Mistral-7B-Instruct-v0.3", "checkpoint": "c170"}

    def test_the_same_checkpoint_counts_as_the_streamed_reader(self):
        small = {"summarySources": {"mistral7": {"checkpoint": "c170", "streamed": True}}}
        self.assertTrue(analysis.summary_source(small, ["mistral7"], self.streamed))

    def test_another_revision_of_the_same_model_does_not(self):
        small = {"summarySources": {"mistral7": {"checkpoint": "other", "streamed": True}}}
        self.assertFalse(analysis.summary_source(small, ["mistral7"], self.streamed))

    def test_another_model_does_not(self):
        self.assertFalse(analysis.summary_source({}, ["qwen7"], self.streamed))

    def test_legacy_files_without_checkpoints_are_unverified(self):
        self.assertIsNone(analysis.summary_source({}, ["mistral7"], self.streamed))
        source = {"summarySources": {"mistral7": {"checkpoint": "c170", "streamed": True}}}
        self.assertIsNone(analysis.summary_source(source, ["mistral7"], {**self.streamed, "checkpoint": None}))

    def test_the_same_checkpoint_run_resident_is_not_the_streamed_reader(self):
        # Codex round 6, finding 2.
        small = {"summarySources": {"mistral7": {"checkpoint": "c170", "streamed": False}}}
        self.assertFalse(analysis.summary_source(small, ["mistral7"], self.streamed))
        unknown = {"summarySources": {"mistral7": {"checkpoint": "c170"}}}
        self.assertIsNone(analysis.summary_source(unknown, ["mistral7"], self.streamed))
        self.assertIn("generated resident", analysis.verdict(True, True, True, True, True, summary_from_streamed=False))
        # Codex round 7, finding 4 (low): a known checkpoint with unknown mode says what is missing.
        self.assertIn("checkpoint or streaming mode", analysis.verdict(True, True, True, True, True))

    def test_a_measured_failure_decides_its_row_even_with_a_later_check_missing(self):
        # Codex round 8, finding 1.
        self.assertTrue(analysis.verdict(False, True, True, True, None).startswith("do not build: the read-once"))
        self.assertTrue(analysis.verdict(True, False, None, None, None).startswith("do not build: the read-once"))
        self.assertTrue(analysis.verdict(True, True, None, False, None).startswith("do not build: no bigger reader"))
        self.assertTrue(analysis.verdict(True, None, True, True, False).startswith("incomplete"))

    def test_decisions_use_full_precision(self):
        # Codex round 8, finding 3: a positive lower end rounded to 0.0, and a rate just over 5 s rounded to 5.0.
        self.assertTrue(analysis.above_zero({"low": 0.0, "lowExact": 0.00001}))
        self.assertFalse(analysis.above_zero({"low": 0.0, "lowExact": 0.0}))
        # Codex round 9, finding 4: the rounded value sits on the limit, so only the exact one fails it.
        over = {"lengths": {"2048": {"prefillSeconds": 10.24, "prefillSecondsExact": 10.24001}}}
        self.assertFalse(analysis.s2(over)["pass"])
        self.assertTrue(analysis.s2({"lengths": {"2048": {"prefillSeconds": 10.24}}})["pass"])

    def test_a_run_whose_pinning_failed_decides_nothing(self):
        # Codex round 9, finding 2.
        timing = {"mode": "cpu", "pinned": False, "lengths": {"2048": {"prefillSeconds": 20.0}}}
        result = analysis.s2(timing)
        self.assertIsNone(result["pass"])
        self.assertIn("pinning failed", result["warning"])
        self.assertFalse(analysis.s2({**timing, "pinned": True})["pass"])
        self.assertFalse(analysis.s2({**timing, "mode": "disk"})["pass"])    # disk is never pinned

    def test_a_failed_move_is_outside_the_table_and_missing_files_are_incomplete(self):
        # Review finding 2: S3 failing used to read as "only a mapper could carry it", and a
        # missing exact file as "not affordable or not exact".
        self.assertTrue(analysis.verdict(True, True, False, True, True).startswith("outside the rule table"))
        self.assertTrue(analysis.verdict(True, True, False, True, False).startswith("outside the rule table"))
        self.assertTrue(analysis.verdict(None, True, None, True, False).startswith("incomplete"))

    def test_a_small_model_without_text_answers_is_refused(self):
        with self.assertRaises(ValueError):
            analysis.quality({"qwen1.5": {"results": {"long-000": {"text": {"f1": 1.0}}}}})

    def test_s2_uses_the_2048_token_row(self):
        timing = {"lengths": {"2048": {"prefillSeconds": 10.24}}}            # 5.0 s per 1,000 tokens
        self.assertTrue(analysis.s2(timing)["pass"])
        timing["lengths"]["2048"]["prefillSeconds"] = 10.27
        self.assertFalse(analysis.s2(timing)["pass"])


class MapperCostTest(unittest.TestCase):
    def test_each_step_adds_the_streamed_prefill_of_its_batch(self):
        streamed = {"streamedGiBPerPass": 7.0,
                    "lengths": {"512": {"prefillSeconds": 1.0}, "1024": {"prefillSeconds": 2.0}}}
        cost = analysis.mapper_cost({}, streamed)
        stage1, stage2 = cost["stages"]
        self.assertEqual(stage1["measuredAt"], 1024)    # batch 4 x 256 tokens
        self.assertEqual(stage2["measuredAt"], 512)     # batch 2 x 256 tokens
        self.assertAlmostEqual(stage1["hours"], round(15000 * 2.567 / 3600, 2))
        self.assertAlmostEqual(cost["m2bsHours"], round((15000 * 0.567 + 20000 * 0.539) / 3600, 2))


class ItemSetTest(unittest.TestCase):
    # Codex round 6, finding 1: a question could change under the same IDs.
    def test_a_report_refuses_answers_from_a_changed_item_set(self):
        import json
        import os
        import tempfile

        from latent_compare.run import fingerprint
        main = [{"id": f"main-{i:03}", "question": f"q{i}"} for i in range(analysis.PLANNED_ITEMS)]
        old = {"main": main}
        new = {"main": [dict(item) for item in main]}
        new["main"][5]["question"] = "changed"            # same IDs, same order
        scores = {item["id"]: {"text": {"f1": 0.5}} for item in main}
        model = {"key": "qwen1.5", "id": "Qwen/Qwen2.5-1.5B-Instruct"}
        with tempfile.TemporaryDirectory() as l2, tempfile.TemporaryDirectory() as out:
            os.makedirs(os.path.join(l2, "receive"))
            with open(os.path.join(l2, "items.json"), "w", encoding="utf-8") as handle:
                json.dump(new, handle)
            with open(os.path.join(l2, "receive", "qwen1.5.json"), "w", encoding="utf-8") as handle:
                json.dump({"model": model, "itemsId": fingerprint(old), "results": scores}, handle)
            with self.assertRaises(ValueError):
                analysis.report(out, l2)
            with open(os.path.join(l2, "receive", "qwen1.5.json"), "w", encoding="utf-8") as handle:
                json.dump({"model": model, "itemsId": fingerprint(new), "results": scores}, handle)
            self.assertEqual(analysis.report(out, l2)["items"]["unverified"], [])
            # Codex round 8, finding 4: the report itself sends timing files and reader slots
            # through the checks, with the valid case above as the control.
            run = {"model": "m", "checkpoint": "c170", "mode": "resident", "layers": 32, "streamedLayers": 0,
                   "itemsId": fingerprint(old), "lengths": {}}
            with open(os.path.join(out, "timing-resident.json"), "w", encoding="utf-8") as handle:
                json.dump(run, handle)
            with self.assertRaises(ValueError):
                analysis.report(out, l2)
            os.remove(os.path.join(out, "timing-resident.json"))
            wrong = {"model": {"key": "qwen7", "id": "Qwen/Qwen2.5-7B-Instruct-AWQ"}, "itemsId": fingerprint(new),
                     "results": scores}
            with open(os.path.join(l2, "receive", "mistral7.json"), "w", encoding="utf-8") as handle:
                json.dump(wrong, handle)
            with self.assertRaises(ValueError):
                analysis.report(out, l2)

    def test_a_missing_baseline_does_not_hide_a_measured_s2_failure(self):
        # Codex round 9, finding 1: report() raised before it reached the verdict.
        import json
        import os
        import tempfile

        from latent_compare.run import fingerprint
        manifest = {"main": [{"id": f"main-{i:03}"} for i in range(analysis.PLANNED_ITEMS)]}
        slow = {"model": "m", "checkpoint": "c170", "mode": "cpu", "layers": 32, "streamedLayers": 16,
                "pinned": True, "itemsId": fingerprint(manifest),
                "lengths": {"2048": {"prefillSeconds": 20.0}}}
        with tempfile.TemporaryDirectory() as l2, tempfile.TemporaryDirectory() as out:
            os.makedirs(os.path.join(l2, "receive"))
            with open(os.path.join(l2, "items.json"), "w", encoding="utf-8") as handle:
                json.dump(manifest, handle)
            with open(os.path.join(out, "timing-cpu-50.json"), "w", encoding="utf-8") as handle:
                json.dump(slow, handle)
            result = analysis.report(out, l2)
        self.assertIn("no qwen1.5 answer file", result["quality"]["incomplete"])
        self.assertTrue(result["verdict"].startswith("do not build: the read-once"))

    def test_files_without_a_fingerprint_are_listed_as_unverified(self):
        result = analysis.check_items({"qwen14": {"model": "qwen14", "results": {}}}, {"main": []},
                                      [("exact-cpu-50.json", {})])
        self.assertEqual(result["unverified"], ["receive:qwen14", "exact-cpu-50.json"])

    def test_timing_files_from_another_item_set_are_refused(self):
        # Codex round 7, finding 1: a timing rerun from another manifest mixed in silently.
        from latent_compare.run import fingerprint
        manifest = {"main": [{"id": "main-000", "passage": "a"}]}
        other = {"main": [{"id": "main-000", "passage": "b"}]}
        ok = [("timing-cpu-50.json", {"itemsId": fingerprint(manifest)})]
        self.assertEqual(analysis.check_items({}, manifest, ok)["unverified"], [])
        with self.assertRaises(ValueError):
            analysis.check_items({}, manifest, ok + [("timing-resident.json", {"itemsId": fingerprint(other)})])

    def test_a_receive_file_under_another_readers_name_is_refused(self):
        # Codex round 7, finding 2: a Qwen2.5-7B file copied into the Mistral slot.
        qwen7 = {"model": {"key": "qwen7", "id": "Qwen/Qwen2.5-7B-Instruct-AWQ"}, "results": {}}
        analysis.check_reader("qwen7", qwen7)
        with self.assertRaises(ValueError):
            analysis.check_reader("mistral7", qwen7)
        with self.assertRaises(ValueError):
            analysis.check_reader("mistral7", {"model": {"key": "mistral7", "id": "someone/else"}})
        with self.assertRaises(ValueError):
            analysis.check_reader("mistral7", {"model": "qwen14"})
        analysis.check_reader("qwen14", {"model": "qwen14"})
        analysis.check_reader("qwen14", {"model": {"key": "qwen14", "id": analysis.QWEN14_ID}})

    def test_the_saved_fingerprint_is_of_the_manifest_the_phase_read(self):
        # Codex round 7, finding 5 (low): no second read of items.json.
        import argparse
        import sys
        import tempfile
        import types

        from latent_compare.run import fingerprint
        from layer_stream import measure
        manifest = {"main": [{"id": "main-000", "passage": "p", "question": "q", "answers": ["a"]}]}

        class Engine:
            def __init__(self, key):
                pass

            def prepare(self, passage, question):
                return {"ids": [1]}

            def timed(self, ids, tokens=24):
                return {"answer": "a", "ms": 1.0, "newTokens": 1}

            def close(self):
                pass

        with tempfile.TemporaryDirectory() as out, \
                unittest.mock.patch.dict(sys.modules, {"latent_compare.vllm_engine": types.SimpleNamespace(VllmEngine=Engine)}), \
                unittest.mock.patch.object(measure, "load_manifest", return_value=manifest) as read, \
                unittest.mock.patch.dict("latent_compare.models.MODELS"):
            measure.phase_qwen14(argparse.Namespace(l2="unused", out=out))
            saved = measure.load(f"{out}/receive-qwen14.json")
        read.assert_called_once()
        self.assertEqual(saved["itemsId"], fingerprint(manifest))
        self.assertEqual(saved["model"], {"key": "qwen14", "id": analysis.QWEN14_ID})


class ModelSourceTest(unittest.TestCase):
    # Codex round 4, finding 3: config and tokenizer could resolve another revision than the weights.
    def test_a_run_file_is_never_replaced_by_another_run(self):
        # Codex round 5, finding 3.
        import tempfile

        from layer_stream import measure
        run = {"model": "m", "checkpoint": "c170", "mode": "cpu", "layers": 32, "streamedLayers": 16}
        with tempfile.TemporaryDirectory() as out:
            measure.save(out, "timing-cpu-50.json", run)
            measure.save(out, "timing-cpu-50.json", {**run, "loadSeconds": 1})     # a rerun of the same run
            with self.assertRaises(FileExistsError):
                measure.save(out, "timing-cpu-50.json", {**run, "layers": 40, "streamedLayers": 20})
            with self.assertRaises(FileExistsError):
                measure.save(out, "timing-cpu-50.json", {**run, "checkpoint": "other"})

    def test_the_loaders_receive_the_resolved_snapshot(self):
        # Codex round 5, finding 4: assert what each loader receives, not how the call is spelled.
        import argparse
        import sys
        import types

        from layer_stream import measure
        seen = []

        class Loader:
            @staticmethod
            def from_pretrained(source, *rest, **options):
                seen.append(source)
                return types.SimpleNamespace(num_hidden_layers=4, eos_token_id=2)

        class Reader:
            def __init__(self, checkpoint, **options):
                seen.append(checkpoint)
                self.directory, self.pinned = checkpoint, False

            def resident_bytes(self):
                return 0

            streamed_bytes = resident_bytes

        cuda = types.SimpleNamespace(reset_peak_memory_stats=lambda: None, synchronize=lambda: None,
                                     memory_allocated=lambda: 0)
        fakes = {"transformers": types.SimpleNamespace(AutoConfig=Loader, AutoTokenizer=Loader),
                 "torch": types.SimpleNamespace(cuda=cuda),
                 "layer_stream.stream": types.SimpleNamespace(StreamedModel=Reader)}
        args = argparse.Namespace(phase="timing", model="org/model", mode="cpu", stream_share=0.5)
        with unittest.mock.patch.dict(sys.modules, fakes), \
                unittest.mock.patch.object(measure, "reader_dir", return_value="/snap/c170"):
            measure.resolve_model(args)
            _, info = measure.open_reader(args)
            with unittest.mock.patch("latent_compare.prompting.Prompter.setup_prompts", lambda self: None):
                measure.reader_prompter(args.model_dir)
            # Codex round 6, finding 4: the timing tokenizer and the generation config too.
            fakes["transformers"].GenerationConfig = Loader
            tok = measure.load_tokenizer(args)
            tok.eos_token_id = 3
            self.assertEqual(measure.load_eos(args, tok), {2, 3})
        self.assertEqual(seen, ["/snap/c170"] * 5)
        self.assertEqual(info["checkpoint"], "c170")

    def test_every_loader_reads_the_one_resolved_snapshot(self):
        import argparse
        import pathlib

        from layer_stream import measure
        with unittest.mock.patch.object(measure, "reader_dir", return_value="/snap/c170") as resolve:
            args = measure.resolve_model(argparse.Namespace(phase="timing", model="org/model"))
        resolve.assert_called_once_with("org/model")
        self.assertEqual(args.model_dir, "/snap/c170")
        self.assertIsNone(measure.resolve_model(argparse.Namespace(phase="report", model="org/model")).model_dir)
        source = pathlib.Path(measure.__file__).read_text(encoding="utf-8")
        self.assertNotIn("from_pretrained(args.model)", source)
        self.assertNotIn("StreamedModel(args.model,", source)
        self.assertNotIn("reader_prompter(args.model)", source)


@unittest.skipUnless(HAVE_TORCH, "torch is not installed")
class SplitTest(unittest.TestCase):
    def test_layers_below_the_resident_count_stay_and_the_rest_stream(self):
        from layer_stream import stream
        names = ["model.embed_tokens.weight", "model.layers.0.mlp.up_proj.weight", "model.layers.1.mlp.up_proj.weight",
                 "model.layers.10.self_attn.q_proj.weight", "model.norm.weight", "lm_head.weight"]
        resident, streamed = stream.split_names(names, 11, 1)
        self.assertEqual(sorted(streamed), [1, 10])
        self.assertIn("model.layers.0.mlp.up_proj.weight", resident)
        self.assertIn("lm_head.weight", resident)
        self.assertEqual(stream.layer_of("model.layers.10.self_attn.q_proj.weight"), 10)
        self.assertIsNone(stream.layer_of("model.layers_extra.weight"))
        with self.assertRaises(ValueError):
            stream.split_names(names, 11, 12)


@unittest.skipUnless(HAVE_TORCH, "torch is not installed")
class KvThenDecodeTest(unittest.TestCase):
    def test_the_cache_is_measured_before_the_decode_step_grows_it(self):
        # Review finding 1: the serialized cache held the decode token too (2,049 of 2,048).
        import types

        from transformers import DynamicCache

        from layer_stream import measure
        layers, heads, dim, length = 2, 1, 4, 5
        cache = DynamicCache(ddp_cache_data=[(torch.zeros(1, heads, length, dim), torch.zeros(1, heads, length, dim))
                                             for _ in range(layers)])

        class Reader:
            config, device = None, torch.device("cpu")

            def sync(self):
                pass

            def forward(self, ids, cache):
                for index in range(layers):   # what a real decode step does: append in place
                    cache.update(torch.ones(1, heads, 1, dim), torch.ones(1, heads, 1, dim), index)

        out = types.SimpleNamespace(past_key_values=cache, logits=torch.zeros(1, 1, 3))
        with unittest.mock.patch.object(measure, "kv_from_blob", lambda blob, config, device: None):
            kv = measure.kv_then_decode(Reader(), out)
        self.assertEqual(kv["kvTokens"], length)
        self.assertEqual(kv["kvBytes"], layers * 2 * heads * dim * length * 4)
        self.assertEqual(cache.layers[0].keys.shape[-2], length + 1)   # the decode step did run


if __name__ == "__main__":
    unittest.main()
