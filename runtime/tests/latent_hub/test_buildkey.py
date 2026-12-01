"""T1d E5: build keys are computed from the files the runtime loads."""
import json
import os
import shutil
import tempfile
import unittest

from latent_hub import buildkey
from latent_hub.library import build_key
from tests.latent_hub.fixtures import MODEL_A, make_model, sha


class BuildKeys(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.cache = os.path.join(self.root, "hf")
        self.env = {"HF_HUB_CACHE": self.cache}

    def key(self, **change):
        shutil.rmtree(self.cache, ignore_errors=True)
        make_model(self.cache, MODEL_A, **change)
        return buildkey.key_of(MODEL_A, self.env)

    def test_the_key_is_build_key_of_the_cached_files(self):
        make_model(self.cache, MODEL_A, weights=b"W", tokenizer=b"T")
        expected = build_key(MODEL_A, "a" * 40, {"model.safetensors": sha(b"W")}, "bf16", "bf16",
                             {"tokenizer.json": sha(b"T")}, [4, 2, 8])
        self.assertEqual(buildkey.key_of(MODEL_A, self.env), expected)

    def test_each_input_changes_the_key(self):
        base = self.key()
        self.assertEqual(self.key(), base, "the same files give the same key")
        quantised = {"num_hidden_layers": 4, "num_attention_heads": 4, "num_key_value_heads": 2, "hidden_size": 32,
                     "quantization_config": {"quant_method": "awq"}}
        changes = {"weights": self.key(weights=b"weightz"), "tokenizer": self.key(tokenizer=b"{ }"),
                   "revision": self.key(revision="f" * 40), "quantisation": self.key(config=quantised),
                   "shape": self.key(config={"num_hidden_layers": 6, "num_attention_heads": 4, "hidden_size": 32})}
        for label, key in changes.items():
            with self.subTest(label):
                self.assertIsNotNone(key)
                self.assertNotEqual(key, base)

    def test_the_cache_type_is_part_of_the_key(self):
        make_model(self.cache, MODEL_A)
        self.assertNotEqual(buildkey.key_of(MODEL_A, self.env), buildkey.key_of(MODEL_A, self.env, kv_dtype="fp8"))

    def test_a_missing_or_unusable_model_has_no_key(self):
        self.assertIsNone(buildkey.key_of(MODEL_A, self.env))
        for name in ("../escape", "no-slash", "a/b/c", "org/" + "x" * 200, 7):
            self.assertIsNone(buildkey.key_of(name, self.env))
        files = make_model(self.cache, MODEL_A)
        os.remove(os.path.join(files, "tokenizer.json"))
        self.assertIsNone(buildkey.key_of(MODEL_A, self.env), "no tokenizer file")
        files = make_model(self.cache, MODEL_A)
        with open(os.path.join(self.cache, "models--" + MODEL_A.replace("/", "--"), "refs", "main"), "w") as handle:
            handle.write("not-a-commit")
        self.assertIsNone(buildkey.key_of(MODEL_A, self.env), "refs/main is not a commit")

    def test_the_cache_folder_follows_the_hugging_face_variables(self):
        self.assertEqual(buildkey.cache_root({"HF_HUB_CACHE": "x", "HF_HOME": "y"}), "x")
        self.assertEqual(buildkey.cache_root({"HF_HOME": "y"}), os.path.join("y", "hub"))
        self.assertTrue(buildkey.cache_root({}).endswith(os.path.join(".cache", "huggingface", "hub")))

    def test_head_dim_and_kv_heads_come_from_the_config(self):
        self.assertEqual(buildkey.shape_of({"num_hidden_layers": 2, "num_attention_heads": 8, "hidden_size": 64}),
                         [2, 8, 8])
        self.assertEqual(buildkey.shape_of({"num_hidden_layers": 2, "num_attention_heads": 8, "num_key_value_heads": 2,
                                            "head_dim": 128, "hidden_size": 64}), [2, 2, 128])
        self.assertEqual(json.loads(json.dumps(buildkey.quantisation_of({}))), "bf16")


if __name__ == "__main__":
    unittest.main()
