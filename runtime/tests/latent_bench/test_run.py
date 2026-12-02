"""O1 command line (latent_bench.run) with a fake backend: no torch, no GPU."""
import json
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

from latent_bench import run


def context(key, writer, dev=False, records=3):
    return {"key": key, "context": key.split("-", 1)[1], "writer": writer, "dev": dev,
            "records": [f"M{i} {key} | port | {i}" for i in range(1, records + 1)],
            "questions": [{"id": "q1", "kind": "latest", "format": "value", "question": "What port?"}]}


CONTEXTS = [context("astra-v2-1", "astra"), context("astra-v2-2", "astra"), context("fable-v2-3", "fable"),
            context("astra-v2-9", "astra", dev=True)]


class FakeBench:
    """Records what it was asked; 'boom' fails, to test that a failure is kept and re-run."""
    calls = []
    weights_gib = 1.5

    def __init__(self):
        FakeBench.calls = []

    def counters(self):
        return [lambda text: len(text.split())]

    def run(self, arm, docs, questions, wrong_docs=None):
        FakeBench.calls.append((arm, docs, wrong_docs))
        if arm == "boom":
            raise RuntimeError("out of memory")
        return {"replies": {q["id"]: "4305" for q in questions}, "buildMs": 1, "answerMs": 2}


def fake_arms():
    module = types.ModuleType("latent_bench.arms")
    module.ARMS = ("text3", "bridge_wrong", "boom")
    module.Bench = FakeBench
    return module


class RunTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = temp.name
        self.inputs = os.path.join(self.folder, "inputs.json")
        self.out = os.path.join(self.folder, "rows.jsonl")
        with open(self.inputs, "w", encoding="utf-8") as handle:
            json.dump({"contexts": CONTEXTS}, handle)
        patcher = mock.patch.dict(sys.modules, {"latent_bench.arms": fake_arms()})
        patcher.start()
        self.addCleanup(patcher.stop)

    def main(self, *extra):
        with mock.patch("builtins.print"):
            return run.main(["--input", self.inputs, "--out", self.out, *extra])

    def test_test_contexts_by_default_and_rows_carry_their_context(self):
        self.main("--arms", "text3")
        rows = run.load_rows(self.out)
        self.assertEqual([r["key"] for r in rows], ["astra-v2-1", "astra-v2-2", "fable-v2-3"])
        self.assertTrue(all(r["arm"] == "text3" and r["weightsGiB"] == 1.5 and r["chunks"] == 1 for r in rows))

    def test_dev_runs_the_dev_context_alone(self):
        self.main("--arms", "text3", "--dev")
        self.assertEqual([r["key"] for r in run.load_rows(self.out)], ["astra-v2-9"])

    def test_resume_skips_done_rows_and_reruns_failures(self):
        self.main("--arms", "text3,boom", "--contexts", "astra-v2-1")
        rows = run.load_rows(self.out)
        self.assertEqual(rows[1]["error"], "RuntimeError: out of memory")
        self.main("--arms", "text3,boom", "--contexts", "astra-v2-1")
        self.assertEqual([arm for arm, _, _ in FakeBench.calls], ["boom"], "only the failed arm runs again")

    def test_wrong_memory_comes_from_the_next_test_context_of_the_writer(self):
        self.main("--arms", "bridge_wrong", "--contexts", "astra-v2-2")
        row = run.load_rows(self.out)[0]
        self.assertEqual(row["wrongKey"], "astra-v2-1", "cyclic, and never the dev context")
        _, docs, wrong = FakeBench.calls[0]
        self.assertIn("astra-v2-1", wrong[0])
        self.assertNotIn("astra-v2-1", docs[0])

    def test_rows_from_another_input_do_not_count_as_done(self):
        self.main("--arms", "text3", "--contexts", "astra-v2-1")
        with open(self.inputs, "a", encoding="utf-8") as handle:
            handle.write(chr(10))   # a different input file, so a different fingerprint
        self.main("--arms", "text3", "--contexts", "astra-v2-1")
        rows = run.load_rows(self.out)
        self.assertEqual(len(rows), 2)
        self.assertNotEqual(rows[0]["inputs"], rows[1]["inputs"])

    def test_a_torn_last_line_is_dropped_and_the_run_resumes(self):
        self.main("--arms", "text3", "--contexts", "astra-v2-1")
        with open(self.out, "a", encoding="utf-8") as handle:
            handle.write('{"key": "astra-v2-2", "arm": "te')
        self.assertEqual(len(run.load_rows(self.out)), 1)
        with open(self.out, "a", encoding="utf-8") as handle:
            handle.write(chr(10).join(["", "{broken}", json.dumps({"key": "x", "arm": "y"}), ""]))
        with self.assertRaises(json.JSONDecodeError):
            run.load_rows(self.out)

    def test_resuming_twice_after_a_torn_line_keeps_every_row(self):
        self.main("--arms", "text3", "--contexts", "astra-v2-1")
        with open(self.out, "a", encoding="utf-8") as handle:
            handle.write('{"key": "astra-v2-2", "arm": "te')
        self.main("--arms", "text3", "--contexts", "astra-v2-1,astra-v2-2")
        self.main("--arms", "text3,bridge_wrong", "--contexts", "astra-v2-1,astra-v2-2")
        rows = run.load_rows(self.out)
        self.assertEqual([(r["key"], r["arm"]) for r in rows],
                         [("astra-v2-1", "text3"), ("astra-v2-2", "text3"), ("astra-v2-1", "bridge_wrong"), ("astra-v2-2", "bridge_wrong")])
        with open(self.out, encoding="utf-8") as handle:
            self.assertTrue(all(json.loads(line) for line in handle), "no line is torn or glued")

    def test_a_whole_last_row_without_its_newline_is_kept(self):
        self.main("--arms", "text3", "--contexts", "astra-v2-1")
        with open(self.out, "rb+") as handle:
            handle.truncate(len(handle.read()) - 1)   # killed between the row and its newline
        self.main("--arms", "text3", "--contexts", "astra-v2-1,astra-v2-2")
        rows = run.load_rows(self.out)
        self.assertEqual([r["key"] for r in rows], ["astra-v2-1", "astra-v2-2"], "the counted row is not deleted")

    def test_a_context_that_cannot_be_chunked_is_an_error_row_and_the_run_goes_on(self):
        bad = context("astra-v2-7", "astra")
        bad["records"] = ["word " * 400]
        with open(self.inputs, "w", encoding="utf-8") as handle:
            json.dump({"contexts": [bad, CONTEXTS[0]]}, handle)
        self.main("--arms", "text3")
        rows = run.load_rows(self.out)
        self.assertIn("longer than one", rows[0]["error"])
        self.assertNotIn("error", rows[1])

    def test_terminal_output_escapes_control_and_bidi_characters(self):
        self.assertEqual(run.visible("a" + chr(27) + "[2J" + chr(0x202E) + "b"), "a" + "\\" + "u001b[2J" + "\\" + "u202eb")

    def test_a_lone_writer_gets_no_wrong_memory(self):
        self.main("--arms", "bridge_wrong", "--contexts", "fable-v2-3")
        row = run.load_rows(self.out)[0]
        self.assertNotIn("wrongKey", row)
        self.assertIsNone(FakeBench.calls[0][2])

    def test_budget_stops_at_a_context_boundary(self):
        self.main("--arms", "text3", "--minutes", "-1")
        self.assertEqual(run.load_rows(self.out), [], "a spent budget starts no context")

    def test_unknown_arm_and_context_are_refused(self):
        with self.assertRaises(SystemExit):
            self.main("--arms", "telepathy")
        with self.assertRaises(SystemExit):
            self.main("--contexts", "astra-v2-404")


class PendingTest(unittest.TestCase):
    def test_pending_keeps_order_and_ignores_error_rows(self):
        rows = [{"key": "a", "arm": "x"}, {"key": "a", "arm": "y", "error": "boom"}]
        self.assertEqual(run.pending([{"key": "a"}, {"key": "b"}], ["x", "y"], rows), [(0, "y"), (1, "x"), (1, "y")])


if __name__ == "__main__":
    unittest.main()
