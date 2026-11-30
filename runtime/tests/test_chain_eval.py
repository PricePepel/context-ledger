"""T1b: the chain runner (runtime/latent_hub/chain_eval.py).

The verdict logic runs on the standard library. The route wiring needs torch and
transformers and skips without them; it uses tiny random models and mappers, so the facts
tested are about the wiring, not about quality.
"""
import unittest

from latent_hub import chain_eval

try:
    import torch
    from transformers import LlamaConfig, LlamaForCausalLM, Qwen2Config, Qwen2ForCausalLM
    HAVE_TORCH = True
except ImportError:  # the runtime's own tests run without torch
    HAVE_TORCH = False


def rows_from(columns):
    """{arm: [f1 per item]} -> {item: {arm: {"f1", "hit"}}}, hit = f1 rounded."""
    n = len(next(iter(columns.values())))
    return {f"i{k:03d}": {arm: {"f1": values[k], "hit": float(values[k] >= 0.5)} for arm, values in columns.items()}
            for k in range(n)}


class PureTest(unittest.TestCase):
    def test_legs_and_rules(self):
        self.assertEqual(chain_eval.legs_of(["a", "b", "c"]), [("a", "b"), ("b", "c")])
        with self.assertRaises(ValueError):
            chain_eval.legs_of(["a"])
        self.assertEqual(chain_eval.one_rule([2, 2]), 2)
        with self.assertRaises(ValueError) as caught:
            chain_eval.one_rule([1, 2])
        self.assertIn("different alignment rules", str(caught.exception))

    def test_every_route_is_made_of_hops(self):
        for key, spec in chain_eval.ROUTES.items():
            self.assertGreaterEqual(len(spec["models"]), 3, key)

    def test_mismatch_skips_items_that_share_the_passage(self):
        rows = [{"passage": "a"}, {"passage": "a "}, {"passage": "b"}]
        self.assertEqual(chain_eval.mismatch_index(rows, 0), 2)
        self.assertEqual(chain_eval.mismatch_index(rows, 2), 0)
        with self.assertRaises(ValueError):
            chain_eval.mismatch_index([{"passage": "x"}, {"passage": "x"}], 0)

    def base(self, n=60, hub=0.8, oracle=0.82, direct=None):
        cols = {"hub": [hub] * n, "mismatched": [0.1] * n, "zeroed": [0.0] * n, "t2t": [0.45] * n,
                "text": [0.8] * n, "oracle": [oracle] * n}
        if direct is not None:
            cols["direct"] = [direct] * n
        # a little spread so the intervals are not points
        for arm in cols:
            cols[arm] = [min(1.0, v + (0.1 if k % 7 == 0 else 0.0)) for k, v in enumerate(cols[arm])]
        return rows_from(cols)

    def test_a_route_close_to_its_oracle_keeps_quality(self):
        out = chain_eval.verdict(self.base(), has_oracle=True, has_direct=False, rounds=500)
        self.assertTrue(out["carries the passage"])
        self.assertTrue(out["beats the text summary"])
        self.assertEqual(out["primary"], {"against": "oracle", "word": "keeps quality"})
        self.assertEqual(out["n"], 60)

    def test_a_route_well_below_its_comparator_loses_quality(self):
        out = chain_eval.verdict(self.base(hub=0.6, oracle=0.82), True, False, rounds=500)
        self.assertEqual(out["primary"]["word"], "loses quality")

    def test_the_direct_mapper_is_the_primary_comparator_when_there_is_one(self):
        out = chain_eval.verdict(self.base(direct=0.8), True, True, rounds=500)
        self.assertEqual(out["primary"]["against"], "direct")

    def test_a_route_that_does_not_beat_its_controls_fails(self):
        rows = self.base(hub=0.1)
        out = chain_eval.verdict(rows, True, False, rounds=500)
        self.assertFalse(out["carries the passage"])
        self.assertTrue(out["verdict"].startswith("fails"))

    def test_items_missing_an_arm_are_not_counted(self):
        rows = self.base()
        del rows["i000"]["t2t"]
        out = chain_eval.verdict(rows, True, False, rounds=200)
        self.assertEqual(out["n"], 59)


def tiny_qwen(seed):
    torch.manual_seed(seed)
    config = Qwen2Config(vocab_size=89, hidden_size=48, intermediate_size=96, num_hidden_layers=3,
                         num_attention_heads=4, num_key_value_heads=2, rope_theta=1000000.0,
                         max_position_embeddings=256, tie_word_embeddings=True)
    return Qwen2ForCausalLM(config).eval()


def tiny_llama(seed):
    torch.manual_seed(seed)
    config = LlamaConfig(vocab_size=89, hidden_size=64, intermediate_size=128, num_hidden_layers=4,
                         num_attention_heads=4, num_key_value_heads=2, rope_theta=100000.0,
                         max_position_embeddings=256, tie_word_embeddings=True)
    return LlamaForCausalLM(config).eval()


@unittest.skipUnless(HAVE_TORCH, "torch and transformers are needed for the route wiring")
class RouteWiringTest(unittest.TestCase):
    def setUp(self):
        from types import SimpleNamespace

        from latent_transfer.align import causal_mask, sender_positions
        from latent_transfer.kv import model_shape
        from latent_transfer.mapper import Mapper
        self.models = [tiny_qwen(0), tiny_llama(1), tiny_qwen(2)]

        def mapper(a, b, seed):
            torch.manual_seed(seed)
            m = Mapper(model_shape(a), model_shape(b), receiver_embed_dim=b.get_input_embeddings().embedding_dim,
                       dim=32, heads=4, ffn=64, blocks=3).eval()
            with torch.no_grad():
                m.sigma.copy_(torch.rand_like(m.sigma) + 0.5)
                for block in m.blocks:
                    block.sink.normal_()
            return m
        self.mappers = [mapper(self.models[0], self.models[1], 3), mapper(self.models[1], self.models[2], 4)]
        # 18 characters: model 0 splits them in 9 tokens, model 1 in 6, model 2 in 7.
        spans = [[(2 * i, 2 * i + 2) for i in range(9)],
                 [(0, 3), (3, 6), (6, 9), (9, 12), (12, 15), (15, 18)],
                 [(0, 3), (3, 5), (5, 8), (8, 11), (11, 13), (13, 16), (16, 18)]]
        ids = [torch.arange(1, 1 + len(s))[None] for s in spans]
        ones = [torch.ones(1, len(s), dtype=torch.long) for s in spans]

        def batch(i):
            return SimpleNamespace(sender_ids=ids[i], sender_mask=ones[i], receiver_ids=ids[i + 1],
                                   receiver_mask=ones[i + 1],
                                   sender_pos=torch.tensor([sender_positions(spans[i], spans[i + 1])]),
                                   cross_allowed=torch.tensor([causal_mask(spans[i], spans[i + 1])]))
        self.batches = [batch(0), batch(1)]

    def test_two_hops_equal_the_hub_prototype_chain(self):
        from latent_hub.hub import chain
        from latent_transfer.kv import prefill
        with torch.no_grad():
            keys, values = chain_eval.run_route(self.models, self.mappers, self.batches)
            sender = prefill(self.models[0], self.batches[0].sender_ids, self.batches[0].sender_mask)
            embeds = [m.get_input_embeddings()(b.receiver_ids) for m, b in zip(self.models[1:], self.batches)]
            want = chain(self.mappers[0], self.mappers[1], embeds[0], embeds[1], sender.keys, sender.values,
                         self.batches[0], self.batches[1], ({"pivot": "p", "alignment": 2}, {"pivot": "p", "alignment": 2}))
        for a, b in zip(want[2] + want[3], keys + values):
            self.assertTrue(torch.allclose(a, b, atol=1e-6))

    def test_the_oracle_arm_feeds_the_last_hop_the_true_cache(self):
        from latent_transfer.kv import prefill
        with torch.no_grad():
            keys, _ = chain_eval.run_route(self.models, self.mappers, self.batches, start=1)
            b = self.batches[1]
            true = prefill(self.models[1], b.sender_ids, b.sender_mask)
            embeds = self.models[2].get_input_embeddings()(b.receiver_ids)
            want, _ = self.mappers[1].scaled(*self.mappers[1](embeds, b.receiver_mask, true.keys, true.values,
                                                                b.sender_pos, b.cross_allowed))
            hub, _ = chain_eval.run_route(self.models, self.mappers, self.batches)
        for a, b2 in zip(want, keys):
            self.assertTrue(torch.allclose(a, b2, atol=1e-6))
        self.assertFalse(all(torch.allclose(a, h) for a, h in zip(keys, hub)), "the oracle must differ from the chain")

    def test_zeroing_the_sender_changes_only_what_came_from_it(self):
        with torch.no_grad():
            hub, _ = chain_eval.run_route(self.models, self.mappers, self.batches)
            zero, _ = chain_eval.run_route(self.models, self.mappers, self.batches, zero_sender=True)
            again, _ = chain_eval.run_route(self.models, self.mappers, self.batches, zero_sender=True)
        self.assertFalse(all(torch.allclose(a, b) for a, b in zip(hub, zero)))
        for a, b in zip(zero, again):
            self.assertTrue(torch.equal(a, b), "the zeroed arm is deterministic")

    def test_different_pivot_tokens_are_refused(self):
        chain_eval.check_pivots(self.batches)
        self.batches[1].sender_ids = self.batches[1].sender_ids.clone()
        self.batches[1].sender_ids[0, -1] += 1
        with self.assertRaises(ValueError) as caught:
            chain_eval.check_pivots(self.batches)
        self.assertIn("different tokens", str(caught.exception))
        self.batches[1].sender_ids = self.batches[1].sender_ids[:, :5]
        with self.assertRaises(ValueError):
            chain_eval.check_pivots(self.batches)


if __name__ == "__main__":
    unittest.main()
