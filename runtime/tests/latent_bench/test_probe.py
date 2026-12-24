"""O1b copy probe: the data, the verdicts and the report. Standard library only."""
import unittest

from latent_bench.probe import ARMS, KINDS, interval, judge, make_memory, plan, report

COUNTERS = [lambda text: len(text) // 3]


class ProbeDataTest(unittest.TestCase):
    def test_a_memory_has_the_asked_size_and_each_answer_in_exactly_one_record(self):
        for size in (1, 4, 16):
            docs, questions, values = make_memory(3, size, COUNTERS)
            text = "\n".join(docs)
            self.assertEqual(len(docs), size)
            self.assertEqual([q["kind"] for q in questions], [k for k in KINDS for _ in range(2)])
            self.assertEqual(len({v.lower() for v in values}), len(values))
            for q in questions:
                attribute, entity = q["question"][len("What is the "):-1].split(" of ")
                self.assertEqual(text.count(f" {entity} | {attribute} | {q['answer']} | "), 1)

    def test_the_same_seed_gives_the_same_memory_and_another_seed_a_different_one(self):
        self.assertEqual(make_memory(1, 2, COUNTERS), make_memory(1, 2, COUNTERS))
        self.assertNotEqual(make_memory(1, 2, COUNTERS)[0], make_memory(2, 2, COUNTERS)[0])

    def test_asked_records_are_spread_over_a_large_memory(self):
        places = set()
        for seed in range(6):
            docs, questions, _ = make_memory(seed, 8, COUNTERS)
            places |= {i for q in questions for i, d in enumerate(docs) if f" | {q['answer']} | " in d}
        self.assertGreaterEqual(len(places), 6)


class ProbeVerdictTest(unittest.TestCase):
    def test_verdicts(self):
        values = ["DUB-68579", "KTR-11111", "Kuorand", "4588"]
        self.assertEqual(judge(' "dub-68579". ', "DUB-68579", values), "exact")
        self.assertEqual(judge("DUB-685", "DUB-68579", values), "damaged")
        self.assertEqual(judge("Kuorar", "Kuorand", values), "damaged")
        self.assertEqual(judge("KTR-11111", "DUB-68579", values), "other")
        self.assertEqual(judge("true", "DUB-68579", values), "wrong")
        self.assertEqual(judge("", "4588", values), "wrong")

    def test_interval(self):
        self.assertEqual(interval([0.5, 0.5, 0.5]), (0.5, 0.5, 0.5))
        mean, low, high = interval([0.0, 1.0])
        self.assertEqual(mean, 0.5)
        self.assertAlmostEqual(high - mean, 12.706 * 0.5, places=3)
        self.assertAlmostEqual(mean - low, high - mean)

    def test_the_plan_runs_the_zeroed_control_at_the_ends_only(self):
        items = plan([1, 2, 16], 2, ARMS)
        self.assertEqual({size for _, size, arm in items if arm == "bridge_zero"}, {1, 16})
        self.assertEqual(len(items), 2 * (3 * 5 + 2))

    def test_the_report_pairs_memories_and_leaves_failed_rows_out(self):
        def row(seed, arm, hits, **more):
            return {"seed": seed, "size": 1, "arm": arm, "buildMs": 10, "answerMs": 5,
                    "verdicts": {"number1": hits[0], "code1": hits[1], "name1": hits[2]}, **more}
        rows = [row(0, "chunk15", ("exact",) * 3), row(1, "chunk15", ("exact",) * 3),
                row(0, "bridge", ("exact", "damaged", "other")), row(1, "bridge", ("exact", "damaged", "wrong")),
                row(2, "bridge", ("exact",) * 3, error="boom")]
        text = report(rows)
        self.assertIn("| 1 | `bridge` | 2 | 0.33 | 0.33 | 0.17 | 1.00 / 0.00 / 0.00 | 10 | 5 |", text)
        self.assertIn("| 1 | `bridge` − `chunk15` | 2 | -0.67 | -0.67 to -0.67 |", text)


if __name__ == "__main__":
    unittest.main()
