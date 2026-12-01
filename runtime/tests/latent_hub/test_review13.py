"""T1d: regression tests for the findings of the Codex review, round 13 (docs/evals.md).
All three mediums need only a static layout, so they block under the refined stop rule."""
import json
import os
import unittest

from latent_hub import buildkey
from latent_pool import transfer
from tests.latent_hub.fixtures import MODEL_C, make_model
from tests.latent_hub.test_review10 import Direct


class TokenizerOverrides(Direct):
    def write_tokenizer_config(self, files, body, name="tokenizer_config.json"):
        with open(os.path.join(files, name), "w", encoding="utf-8") as handle:
            json.dump(body, handle)

    def test_any_explicit_file_setting_gives_no_key(self):
        """Medium 1 and 3: a relative name is opened relative to the process, and
        fast_tokenizer_files can select a nested file; neither is bound to the hashed bytes."""
        cache = self.env["HF_HUB_CACHE"]
        for body in ({"tokenizer_file": "tokenizer.json"}, {"fast_tokenizer_files": ["nested/tokenizer.4.0.0.json"]},
                     {"fast_tokenizer_files": []}, {"vocab_file": "vocab.json"}):
            with self.subTest(body=body):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env))
                self.write_tokenizer_config(files, body)
                self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
                os.remove(os.path.join(files, "tokenizer_config.json"))

    def test_null_settings_keep_the_key(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        self.write_tokenizer_config(files, {"tokenizer_file": None, "fast_tokenizer_files": None, "model_max_length": 8})
        self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env))

    def test_a_case_alias_of_a_loader_file_gives_no_key(self):
        """Medium 2: TOKENIZER_CONFIG.JSON is opened as tokenizer_config.json on Windows."""
        cache = self.env["HF_HUB_CACHE"]
        for alias in ("TOKENIZER_CONFIG.JSON", "Generation_Config.json", "Chat_Template.jinja"):
            with self.subTest(alias):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                self.write_tokenizer_config(files, {"tokenizer_file": "/elsewhere/tokenizer.json"}, name=alias)
                self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
                os.remove(os.path.join(files, alias))


class RootPath(Direct):
    """Low 4: LATENT_MAPPER=/ is a clean refusal, not a traceback."""

    @unittest.skipUnless(transfer.ANCHORED, "POSIX anchored open")
    def test_the_root_folder_is_refused_cleanly(self):
        loads, _, message = self.run_direct(os.sep)
        self.assertEqual(loads, [])
        self.assertIn("not a usable mapper checkpoint", message)


if __name__ == "__main__":
    unittest.main()
