"""O1 torch arms on a tiny random Qwen2 (no download): the cache paths Codex review round 1 asked
to have tested. Skips without torch and transformers (the Windows suite)."""
import types
import unittest

try:
    import torch
    from transformers import Qwen2Config, Qwen2ForCausalLM
except ImportError:  # pragma: no cover - the Windows suite has no torch
    torch = None

from latent_transfer.data import END


class FakeTokenizer:
    """Characters as tokens; the two ChatML markers are single tokens of their own."""
    SPECIAL = {"<|im_start|>": 1, "<|im_end|>": 2}
    eos_token, eos_token_id, unk_token_id, unk_token = END, 2, None, None

    def __call__(self, text, add_special_tokens=False, return_offsets_mapping=False):
        ids, i, offsets = [], 0, []
        while i < len(text):
            offsets.append((i, i + 1))
            mark = next((m for m in self.SPECIAL if text.startswith(m, i)), None)
            if mark:
                ids.append(self.SPECIAL[mark])
                i += len(mark)
            else:
                ids.append(3 + ord(text[i]) % 120)
                i += 1
        return {"input_ids": ids, "offset_mapping": offsets}

    def decode(self, ids, skip_special_tokens=True):
        return "".join(chr(97 + (int(t) % 26)) for t in ids if int(t) > 2)


def tiny_model(seed):
    torch.manual_seed(seed)
    config = Qwen2Config(vocab_size=128, hidden_size=32, intermediate_size=64, num_hidden_layers=2,
                         num_attention_heads=4, num_key_value_heads=2, max_position_embeddings=512)
    return Qwen2ForCausalLM(config).eval()


class FakeTeam:
    """Stands in for LatentTeam: forward() runs the real tiny model, decode() records what it got."""

    def __init__(self, model):
        self.model, self.decoded = model, []

    def close_turn(self):
        return f"{END}\n"

    def forward(self, memory, mask, ids=None, embeds=None, hidden_only=True):
        new = ids if ids is not None else embeds
        full = torch.cat([mask, torch.ones(new.shape[:2], dtype=torch.long)], dim=1)
        positions = (full.cumsum(-1) - 1)[:, -new.shape[1]:]
        out = self.model.model(input_ids=ids, inputs_embeds=embeds, attention_mask=full, past_key_values=memory,
                               position_ids=positions, use_cache=True)
        return out, full

    def thought(self, hidden, mode):
        assert mode == "soft"
        return torch.zeros(hidden.shape[0], self.model.config.hidden_size)

    def decode(self, cache, mask, prompts, max_new_tokens, first=True, hide=None):
        self.decoded.append({"cache": cache, "mask": mask, "hide": hide, "inference": torch.is_inference_mode_enabled(),
                             "intact": bool(cache.layers[0].keys.abs().sum() > 0)})
        cache.layers[0].keys.zero_()   # a decode that spends its cache must not reach the next question
        return ["x"], [1]


def fake_pair(sender, receiver):
    tok = FakeTokenizer()
    pair = types.SimpleNamespace(sender=sender, receiver=receiver, sender_tok=tok, receiver_tok=tok, seen=[])

    def make(texts, max_tokens):
        ids = torch.tensor([tok(texts[0])["input_ids"][:max_tokens]])
        return types.SimpleNamespace(receiver_mask=torch.ones_like(ids), receiver_ids=ids, sender_ids=ids,
                                     sender_mask=torch.ones_like(ids))

    def sender_cache(batch):
        from latent_transfer.kv import prefill
        return prefill(sender, batch.sender_ids, batch.sender_mask)

    def mapped(batch, cache):
        pair.seen.append({"inference": torch.is_inference_mode_enabled(), "grad": torch.is_grad_enabled(),
                          "zero": all(bool((k == 0).all()) for k in cache.keys)})
        return cache.keys, cache.values   # same shapes: the tiny "mapper" is the identity

    pair.pair, pair.sender_cache, pair.mapped = make, sender_cache, mapped
    return pair


QUESTIONS = [{"id": "q1", "format": "value", "question": "What port?"},
             {"id": "q2", "format": "boolean", "question": "Allowed?"}]
DOCS = ["<|im_start|>user\nRead this passage.\n\nM1 svc | port | 4305", "<|im_start|>user\nRead this passage.\n\nM2 db | port | 1"]


@unittest.skipIf(torch is None, "needs torch and transformers")
class TinyArmsTest(unittest.TestCase):
    def setUp(self):
        from latent_bench.arms import Bench
        self.sender, self.receiver = tiny_model(0), tiny_model(1)
        self.pair = fake_pair(self.sender, self.receiver)
        self.team = FakeTeam(self.sender)
        self.bench = Bench(device="cpu", pair=self.pair, team=self.team, warm=False)

    def test_sealed_team_hides_memory_and_header_and_gets_a_fresh_cache_per_question(self):
        row = self.bench.run("team_sealed", DOCS, QUESTIONS)
        memory = len(FakeTokenizer()("".join(DOCS))["input_ids"])
        header = len(FakeTokenizer()(f"{END}\n<|im_start|>assistant\n")["input_ids"])
        close = len(FakeTokenizer()(f"{END}\n")["input_ids"])
        first, second = self.team.decoded
        self.assertEqual(first["hide"].tolist(), [[1] * (memory + header) + [0] * (40 + close)])
        self.assertEqual(first["hide"].shape[1], first["mask"].shape[1], "the hide row covers the whole memory")
        self.assertIsNot(first["cache"], second["cache"])
        self.assertTrue(first["intact"] and second["intact"], "the first decode's damage did not carry over")
        self.assertTrue(first["inference"])
        self.assertEqual(row["visibleTokens"], 40 + close)
        self.assertEqual(row["memoryTokens"], memory + header + 40 + close)

    def test_unsealed_and_zero_thought_teams_hide_nothing(self):
        self.bench.run("team_think", DOCS, QUESTIONS[:1])
        self.assertIsNone(self.team.decoded[-1]["hide"])
        row = self.bench.run("team_sealed0", DOCS, QUESTIONS[:1])
        self.assertEqual(row["thoughts"], 0)
        self.assertEqual(row["visibleTokens"], len(FakeTokenizer()(f"{END}\n")["input_ids"]), "only the closing tokens")
        self.assertEqual(self.bench.run("team_turns", DOCS, QUESTIONS[:1])["visibleTokens"], row["memoryTokens"])

    def test_shared_cache_answers_equal_re_read_answers_and_leave_the_memory_unchanged(self):
        shared = self.bench.run("team", DOCS, QUESTIONS)
        reread = self.bench.run("text3", DOCS, QUESTIONS)
        self.assertEqual(shared["replies"], reread["replies"], "same tokens, same model: reuse changes nothing")
        self.assertEqual(shared["agents"], {"q1": 0, "q2": 1})
        self.assertEqual(reread["buildMs"], 0)

    def test_answer_does_not_mutate_the_memory_it_reuses(self):
        from latent_transfer.kv import prefill
        ids = torch.tensor([FakeTokenizer()("".join(DOCS))["input_ids"]])
        with torch.inference_mode():
            read = prefill(self.sender, ids, torch.ones_like(ids))
            before = [k.clone() for k in read.keys]
            one = self.bench.answer(self.sender, self.pair.sender_tok, read.keys, read.values, QUESTIONS[0])
            two = self.bench.answer(self.sender, self.pair.sender_tok, read.keys, read.values, QUESTIONS[0])
        self.assertEqual(one, two)
        self.assertTrue(all(torch.equal(a, b) for a, b in zip(before, read.keys)))

    def test_bridge_runs_the_mapper_in_inference_mode_and_the_zero_control_zeroes_the_sender(self):
        row = self.bench.run("bridge", DOCS, QUESTIONS[:1])
        self.assertTrue(all(s["inference"] and not s["grad"] and not s["zero"] for s in self.pair.seen))
        self.assertEqual(len(self.pair.seen), len(DOCS), "one mapper call per document")
        self.assertEqual(row["memoryTokens"], sum(len(FakeTokenizer()(d)["input_ids"]) for d in DOCS))
        self.pair.seen.clear()
        self.bench.run("bridge_zero", DOCS, QUESTIONS[:1])
        self.assertTrue(all(s["zero"] for s in self.pair.seen))

    def test_o1b_a_chunk_encoded_alone_matches_the_text_for_the_first_chunk_only(self):
        with torch.inference_mode():
            keys, _ = self.bench.joined(DOCS, self.bench.alone)
            from latent_transfer.kv import prefill
            ids = torch.tensor([FakeTokenizer()("".join(DOCS))["input_ids"]])
            whole = prefill(self.receiver, ids, torch.ones_like(ids)).keys
        first = len(FakeTokenizer()(DOCS[0])["input_ids"])
        self.assertEqual(keys[0].shape, whole[0].shape, "the same tokens as the text arm")
        self.assertTrue(torch.allclose(keys[1][:, :, :first], whole[1][:, :, :first], atol=1e-4))
        self.assertFalse(torch.allclose(keys[1][:, :, first:], whole[1][:, :, first:], atol=1e-3),
                         "a later chunk alone has not read the chunks before it")
        self.assertEqual(self.bench.run("chunk15", DOCS[:1], QUESTIONS)["replies"],
                         self.bench.run("text15", DOCS[:1], QUESTIONS)["replies"], "one chunk: the same arm")

    def test_o1b_one_header_cuts_it_from_every_chunk_but_the_first(self):
        from latent_transfer.data import DOC_PREFIX
        header = len(FakeTokenizer()(DOC_PREFIX)["input_ids"])
        full = sum(len(FakeTokenizer()(d)["input_ids"]) for d in DOCS)
        for arm in ("chunk15", "bridge"):
            self.assertEqual(self.bench.run(arm, DOCS, QUESTIONS[:1])["memoryTokens"], full)
            self.assertEqual(self.bench.run(f"{arm}_one", DOCS, QUESTIONS[:1])["memoryTokens"], full - header)

    def test_o1b_attention_computed_from_the_queries_is_the_models_own_attention(self):
        from latent_bench.pick import attention_to_memory
        from latent_transfer.kv import prefill
        ids = torch.tensor([FakeTokenizer()("".join(DOCS))["input_ids"]])
        asked = torch.tensor([FakeTokenizer()("What port?")["input_ids"]])
        with torch.inference_mode():
            read = prefill(self.sender, ids, torch.ones_like(ids))
            got = torch.tensor(attention_to_memory(self.sender, (read.keys, read.values), asked, 3))
            self.sender.set_attn_implementation("eager")
            whole = self.sender(torch.cat([ids, asked], dim=1), output_attentions=True).attentions
            self.sender.set_attn_implementation("sdpa")
        n = ids.shape[1]
        rows = [a[0, :, n + 3:, :n].float() for a in whole]   # renormalised over the memory, as the arm does
        want = torch.stack([(r / r.sum(-1, keepdim=True)).mean(dim=(0, 1)) for r in rows]).mean(0)
        self.assertTrue(torch.allclose(got, want, atol=1e-4))
        self.assertFalse(any(layer.self_attn.q_proj._forward_hooks for layer in self.sender.model.layers), "hooks removed")

    def test_o1b_picked_arms_read_a_small_document_and_only_bridge_pick_uses_the_mapper(self):
        for arm, mapped in (("pick15", 0), ("lex15", 0), ("bridge_pick", len(DOCS))):
            self.pair.seen.clear()
            row = self.bench.run(arm, DOCS, QUESTIONS)
            self.assertEqual(set(row["replies"]), {"q1", "q2"})
            self.assertEqual(len(self.pair.seen), mapped, arm)
            self.assertLessEqual(row["pickedTokens"], 384)

    def test_wrong_memory_control_reads_the_other_documents(self):
        row = self.bench.run("bridge_wrong", DOCS, QUESTIONS[:1], wrong_docs=DOCS[:1])
        self.assertEqual(row["memoryTokens"], len(FakeTokenizer()(DOCS[0])["input_ids"]))
        with self.assertRaises(ValueError):
            self.bench.run("bridge_wrong", DOCS, QUESTIONS[:1])


if __name__ == "__main__":
    unittest.main()
