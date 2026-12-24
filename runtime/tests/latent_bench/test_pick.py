"""O1b: which records are picked. Standard library only; the attention itself is in test_arms_tiny."""
import unittest

from latent_bench.pick import bm25, choose, record_scores, record_spans
from latent_transfer.data import DOC_PREFIX, doc_text

RECORDS = ["M1 ingest | port | 4588", "M2 gateway | port | 5368", "M3 ingest | vendor | Kuorand"]
DOCS = [doc_text("\n".join(RECORDS[:2])), doc_text(RECORDS[2])]


class PickTest(unittest.TestCase):
    def test_spans_find_every_record_in_the_joined_text(self):
        text = "".join(DOCS)
        spans = record_spans(DOCS)
        self.assertEqual([r for r, _, _ in spans], RECORDS)
        self.assertEqual([text[a:b] for _, a, b in spans], RECORDS)
        with self.assertRaises(ValueError):
            record_spans(["M1 no header"])

    def test_scores_are_the_mean_over_a_records_own_tokens(self):
        spans = record_spans(DOCS)
        text = "".join(DOCS)
        offsets = [(i, i + 1) for i in range(len(text))]
        a, b = spans[1][1:]
        weights = [100.0 if i < len(DOC_PREFIX) or text[i] == "\n" else 1.0 if a <= i < b else 0.0 for i in range(len(text))]
        self.assertEqual(record_scores(spans, offsets, weights), [0.0, 1.0, 0.0], "headers and line ends never count")

    def test_bm25_ranks_the_record_that_shares_the_rare_words(self):
        scores = bm25(RECORDS, "What is the vendor of ingest?")
        self.assertEqual(max(range(3), key=scores.__getitem__), 2)
        self.assertEqual(bm25(RECORDS, "nothing shared here"), [0.0, 0.0, 0.0])

    def test_choose_fills_the_budget_best_first_and_keeps_the_memory_order(self):
        two = len(doc_text("\n".join([RECORDS[0], RECORDS[2]])))
        self.assertEqual(choose(RECORDS, [0.2, 0.1, 0.9], len, cap=two), doc_text("\n".join([RECORDS[0], RECORDS[2]])))
        self.assertEqual(choose(RECORDS, [0.2, 0.1, 0.9], len, cap=10_000), doc_text("\n".join(RECORDS)))
        with self.assertRaises(ValueError):
            choose(RECORDS, [1, 1, 1], len, cap=5)


if __name__ == "__main__":
    unittest.main()
