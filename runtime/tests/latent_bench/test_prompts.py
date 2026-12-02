"""O1 layout and suffix (latent_bench.prompts): standard library only."""
import unittest

from latent_bench import prompts
from latent_bench.keeper_vllm import kv_bytes_per_token
from latent_transfer.data import DOC_PREFIX, END


def words(text):
    """A fake tokenizer count: one token per space-separated word."""
    return len(text.split())


class ChunkTest(unittest.TestCase):
    def test_records_stay_whole_and_documents_stay_under_the_cap(self):
        records = [f"M{i} svc | port | {i}" for i in range(1, 40)]   # 5 words each
        cap = 30
        docs = prompts.documents(records, [words], cap=cap)
        self.assertTrue(all(d.startswith(DOC_PREFIX) for d in docs))
        self.assertTrue(all(words(d) <= cap for d in docs))
        back = "\n".join(d[len(DOC_PREFIX):] for d in docs).split("\n")
        self.assertEqual(back, records, "every record once, in order, none split")
        self.assertGreater(len(docs), 1)

    def test_every_counter_must_agree(self):
        records = ["a b", "c d", "e f"]
        loose, strict = (lambda t: 1), (lambda t: words(t))
        one = prompts.chunks(records, [loose], cap=8)
        both = prompts.chunks(records, [loose, strict], cap=8)
        self.assertEqual(len(one), 1)
        self.assertGreater(len(both), 1, "the stricter tokenizer decides")

    def test_a_record_longer_than_one_document_is_refused(self):
        with self.assertRaises(ValueError):
            prompts.chunks(["x " * 50], [words], cap=20)

    def test_empty_memory_gives_no_documents(self):
        self.assertEqual(prompts.chunks([], [words]), [])


class SuffixTest(unittest.TestCase):
    def test_suffix_continues_the_user_turn_with_key_question_and_format(self):
        text = prompts.suffix("  What port?  ", "integer")
        self.assertTrue(text.startswith("\n\n" + prompts.KEY))
        self.assertIn("Question: What port?\n", text)
        self.assertIn(prompts.HINTS["integer"], text)
        self.assertTrue(text.endswith(f"{END}\n<|im_start|>assistant\n"))

    def test_question_body_has_no_chat_tokens(self):
        body = prompts.question_body("Q?", "list")
        self.assertNotIn("<|im_", body)
        self.assertTrue(body.endswith(prompts.HINTS["list"]))

    def test_every_x1_format_has_a_hint_and_others_are_refused(self):
        for fmt in ("value", "boolean", "integer", "list", "value or null"):
            self.assertTrue(prompts.hint(fmt))
        with self.assertRaises(ValueError):
            prompts.hint("number")


class TeamTest(unittest.TestCase):
    def test_answerers_round_robin(self):
        qs = [{"id": f"q{i}"} for i in range(1, 8)]
        self.assertEqual(list(prompts.answerers(qs, 3).values()), [0, 1, 2, 0, 1, 2, 0])
        with self.assertRaises(ValueError):
            prompts.answerers(qs, 0)

    def test_sealed_columns_hide_memory_and_header_only(self):
        row = prompts.sealed_columns(memory_tokens=5, header_tokens=2, thought_tokens=3, close_tokens=1)
        self.assertEqual(row, [1] * 7 + [0] * 4)

    def test_wrong_context_is_the_next_by_the_same_writer(self):
        contexts = [{"writer": w} for w in ("astra", "astra", "fable", "astra", "fable", "solo")]
        self.assertEqual(prompts.wrong_context(contexts, 0), 1)
        self.assertEqual(prompts.wrong_context(contexts, 3), 0, "cyclic")
        self.assertEqual(prompts.wrong_context(contexts, 2), 4)
        self.assertEqual(prompts.wrong_context(contexts, 4), 2)
        self.assertIsNone(prompts.wrong_context(contexts, 5), "a lone writer has no other memory")


class KeeperTest(unittest.TestCase):
    def test_kv_bytes_per_token_of_qwen25_7b(self):
        config = {"num_attention_heads": 28, "num_key_value_heads": 4, "hidden_size": 3584, "num_hidden_layers": 28}
        self.assertEqual(kv_bytes_per_token(config), 2 * 28 * 4 * 128 * 2)

    def test_kv_bytes_without_gqa_or_explicit_head_dim(self):
        config = {"num_attention_heads": 8, "hidden_size": 512, "num_hidden_layers": 2, "head_dim": 32}
        self.assertEqual(kv_bytes_per_token(config, dtype_bytes=4), 2 * 2 * 8 * 32 * 4)


if __name__ == "__main__":
    unittest.main()
