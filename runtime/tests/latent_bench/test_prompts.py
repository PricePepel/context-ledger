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

    def test_keeper_reads_the_memory_once_then_asks_on_top_of_it(self):
        from types import SimpleNamespace
        from unittest import mock
        from latent_bench.keeper_vllm import Keeper

        prompts = []

        class Engine:
            def generate(self, batch, params, use_tqdm=False):
                prompts.append((batch[0], params))
                reply = SimpleNamespace(text=" 4305 ")
                return [SimpleNamespace(outputs=[reply], num_cached_tokens=len(prompts[0][0]) if len(prompts) > 1 else 0)]

        keeper = object.__new__(Keeper)
        keeper.llm, keeper.params, keeper.warm, keeper.utilization = Engine(), "answer", "warm", 0.8
        keeper.tokenizer = lambda text, add_special_tokens=False: {"input_ids": text.split()}
        keeper.per_token = 2**20
        questions = [{"id": "q1", "format": "value", "question": "What port?"}]
        with mock.patch("latent_bench.keeper_vllm.gpu_used_mib", return_value=12000):
            row = keeper.run("text7", ["<|im_start|>user\nRead this passage.\n\nM1 a b", "<|im_start|>user\nM2 c"], questions)
        self.assertEqual(prompts[0][1], "warm", "a memory-only request first")
        self.assertTrue(prompts[1][0].startswith(prompts[0][0]) and prompts[1][1] == "answer")
        self.assertEqual(row["replies"], {"q1": "4305"})
        self.assertGreater(row["cachedTokensMin"], 0)
        self.assertEqual(row["kvMiB"], row["memoryTokens"])
        self.assertEqual(row["gpuUsedMiB"], 12000)
        with mock.patch("latent_bench.keeper_vllm.gpu_used_mib", return_value=None):
            none = keeper.run("none7", ["ignored"], questions)
        self.assertEqual((none["memoryTokens"], none["buildMs"]), (0, 0))
        with self.assertRaises(ValueError):
            keeper.run("bridge", [], questions)

    def test_keeper_turns_off_the_flashinfer_sampler_before_vllm_starts(self):
        import os
        import sys
        from types import SimpleNamespace
        from unittest import mock
        from latent_bench.keeper_vllm import Keeper

        seen = {}

        def engine(**kwargs):
            seen["sampler"] = os.environ.get("VLLM_USE_FLASHINFER_SAMPLER")
            return object()

        config = {"num_attention_heads": 28, "num_key_value_heads": 4, "hidden_size": 3584, "num_hidden_layers": 28}
        auto = SimpleNamespace(from_pretrained=lambda name: SimpleNamespace(to_dict=lambda: config))
        fakes = {"vllm": SimpleNamespace(LLM=engine, SamplingParams=lambda **kw: kw),
                 "transformers": SimpleNamespace(AutoConfig=auto, AutoTokenizer=SimpleNamespace(from_pretrained=lambda n: n))}
        env = {**os.environ, "VLLM_USE_FLASHINFER_SAMPLER": "1"}   # even an inherited 1 is overridden
        with mock.patch.dict(sys.modules, fakes), mock.patch.dict(os.environ, env, clear=True):
            Keeper()
        self.assertEqual(seen["sampler"], "0", "the JIT sampler needs nvcc, which the venv lacks")

    def test_kv_bytes_without_gqa_or_explicit_head_dim(self):
        config = {"num_attention_heads": 8, "hidden_size": 512, "num_hidden_layers": 2, "head_dim": 32}
        self.assertEqual(kv_bytes_per_token(config, dtype_bytes=4), 2 * 2 * 8 * 32 * 4)


if __name__ == "__main__":
    unittest.main()
