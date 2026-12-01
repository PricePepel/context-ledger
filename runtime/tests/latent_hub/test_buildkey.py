"""T1d E5: build keys are computed from the files the runtime loads."""
import json
import os
import shutil
import tempfile
import unittest
from unittest import mock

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
        files = make_model(self.cache, MODEL_A, weights=b"W", tokenizer=b"T")
        with open(os.path.join(files, "config.json"), "rb") as handle:
            config = handle.read()
        expected = build_key(MODEL_A, "a" * 40, {"model.safetensors": sha(b"W")}, "bf16", "bf16",
                             {"config.json": sha(config), "tokenizer.json": sha(b"T")}, [4, 2, 8])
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

    def test_every_file_the_loader_reads_is_part_of_the_key(self):
        files = make_model(self.cache, MODEL_A)
        base = buildkey.key_of(MODEL_A, self.env)
        for name in ("model.safetensors.index.json", "generation_config.json", "chat_template.jinja",
                     "special_tokens_map.json", "pytorch_model.bin", "adapter_model.safetensors"):
            with self.subTest(name):
                path = os.path.join(files, name)
                first, second = ('{"weight_map": {"a": "model.safetensors"}}',
                                 '{"weight_map": {"b": "model.safetensors"}}') if name.endswith("index.json")                     else ("{}", '{"x": 1}')
                try:
                    with open(path, "w", encoding="utf-8") as handle:
                        handle.write(first)
                    changed = buildkey.key_of(MODEL_A, self.env)
                    self.assertIsNotNone(changed)
                    self.assertNotEqual(changed, base)
                    with open(path, "w", encoding="utf-8") as handle:
                        handle.write(second)
                    self.assertNotEqual(buildkey.key_of(MODEL_A, self.env), changed)
                finally:
                    os.remove(path)
        for name in ("README.md", "LICENSE", ".gitattributes", "logo.png"):
            with self.subTest(name):
                path = os.path.join(files, name)
                with open(path, "w", encoding="utf-8") as handle:
                    handle.write("text")
                self.assertEqual(buildkey.key_of(MODEL_A, self.env), base, f"{name} is not loaded")
                os.remove(path)

    def test_the_pin_names_the_snapshot_that_was_hashed(self):
        make_model(self.cache, MODEL_A)
        pin = buildkey.pin_of(MODEL_A, self.env)
        self.assertEqual(pin["revision"], "a" * 40)
        self.assertEqual(os.path.basename(pin["snapshot"]), "a" * 40)
        make_model(self.cache, MODEL_A, revision="f" * 40, weights=b"newer")   # refs/main moves on
        self.assertTrue(os.path.isdir(pin["snapshot"]), "the hashed snapshot is still where the pin says")
        self.assertNotEqual(buildkey.pin_of(MODEL_A, self.env)["key"], pin["key"])

    def test_a_file_that_cannot_be_read_while_hashing_gives_no_key(self):
        make_model(self.cache, MODEL_A)

        def vanished(path):
            raise FileNotFoundError(path)

        with mock.patch.object(buildkey, "file_sha256", vanished):
            self.assertIsNone(buildkey.key_of(MODEL_A, self.env))
        with mock.patch.object(buildkey.os, "listdir", vanished):
            self.assertIsNone(buildkey.key_of(MODEL_A, self.env))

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
