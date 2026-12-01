"""T1d: regression tests for the findings of the Codex review, round 12 (docs/evals.md).
All three need only a static layout or a malicious file, so they block under the refined stop rule."""
import json
import os
import unittest

from latent_hub import buildkey, download, store
from latent_hub.library import LibraryError
from latent_hub.safetensors_file import FORMAT, check_header, parse
from latent_pool import transfer
from tests.latent_hub.fixtures import BASE, HUB, MODEL_A, MODEL_B, MODEL_C, library, make_model, part_bytes, serve_parts
from tests.latent_hub.test_review10 import Direct
from tests.latent_hub.test_store import make_symlink

SURROGATE = chr(0xD800)


class LibrarySettingWithALink(Direct):
    """Medium 1: the direct guard reads LATENT_HUB exactly as the store does."""

    @unittest.skipUnless(transfer.ANCHORED, "Windows refuses both settings together (round 11)")
    def test_link_then_parent_in_the_library_setting(self):
        other_sub = os.path.join(self.root, "other", "sub")
        os.makedirs(other_sub)
        os.makedirs(os.path.join(self.root, "other", "lib"))   # where realpath alone would point
        link = os.path.join(self.root, "link")
        if not make_symlink(other_sub, link, True):
            self.skipTest("this OS account cannot make symbolic links")
        checkpoint = os.path.join(self.folder, "mapper.pt")   # a single-link file in the real library
        with open(checkpoint, "wb") as handle:
            handle.write(b"a library file")
        spelled = os.path.join(link, "..", "lib")
        self.assertEqual(store.check_folder(spelled), os.path.abspath(self.folder), "the store uses root/lib")
        self.folder = spelled   # run_direct sets LATENT_HUB to self.folder
        loads, _, message = self.run_direct(checkpoint)
        self.assertEqual(loads, [], "torch.load never saw the library file")
        self.assertIn("points into the LATENT_HUB library folder", message)

    def test_the_guard_uses_the_stores_reading(self):
        spelled = os.path.join(self.root, "x", "..", "lib")
        self.assertTrue(transfer.inside_library(os.path.join(self.folder, "mapper.pt"), spelled))


class TokenizerFilesOutside(Direct):
    """Medium 2: a tokenizer file named outside the snapshot gives no key."""

    def test_tokenizer_config_naming_a_file_outside_gives_no_key(self):
        cache = self.env["HF_HUB_CACHE"]
        outside = os.path.join(self.root, "elsewhere-tokenizer.json")
        with open(outside, "w", encoding="utf-8") as handle:
            handle.write("{}")
        for value, keyed in ((outside, False), ("../tokenizer.json", False), ("missing.json", False), (7, False),
                             (None, True), ("tokenizer.json", False)):   # round 13: even a snapshot name is opened as given
            with self.subTest(value=value):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                with open(os.path.join(files, "tokenizer_config.json"), "w", encoding="utf-8") as handle:
                    json.dump({"tokenizer_file": value, "model_max_length": 8}, handle)
                self.assertEqual(buildkey.key_of(MODEL_C, self.env) is not None, keyed)
                os.remove(os.path.join(files, "tokenizer_config.json"))

    def test_other_file_settings_are_checked_too(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        with open(os.path.join(files, "tokenizer_config.json"), "w", encoding="utf-8") as handle:
            json.dump({"vocab_file": "/somewhere/vocab.json"}, handle)
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))


class LoneSurrogates(Direct):
    """Medium 3: header text that is not valid Unicode is refused, as the reference decoder does."""

    GOOD = {"format": FORMAT, "hub": HUB, "role": "encoder", "build": "c" * 64}

    def test_in_the_config(self):
        part = {"role": "encoder", "build": "c" * 64}
        for text in ('{"a": "\\ud800"}', '{"\\udc00": 1}', '{"a": ["x", {"b": "\\udfff"}]}'):
            with self.subTest(text), self.assertRaises(LibraryError):
                check_header(dict(self.GOOD, config=text), part, HUB)
        check_header(dict(self.GOOD, config='{"a": "\\u00e9\\ud83d\\ude00"}'), part, HUB)   # a valid pair is fine

    def test_anywhere_in_the_header(self):
        for extra in ({"config": "{}", "note": SURROGATE}, {"config": SURROGATE}):
            with self.subTest(extra=ascii(extra)), self.assertRaises(LibraryError):
                parse(part_bytes("encoder", "c" * 64, extra=extra), "x.safetensors")

    def test_a_manifest_matching_part_is_refused_at_load_and_before_publication(self):
        bad = part_bytes("encoder", self.keys[MODEL_A], extra={"config": '{"a": "\\ud800"}'})
        lib, files, _ = library(self.env, {("encoder", MODEL_A): bad})
        part = lib.route(self.keys[MODEL_A], self.keys[MODEL_B])["encoder"]
        with self.assertRaises(LibraryError):
            download.pull_part(part, BASE, self.folder, HUB, serve_parts(lib, files))
        self.assertFalse(os.path.exists(os.path.join(self.folder, store.local_name(part))), "not published")
        with open(os.path.join(self.folder, store.local_name(part)), "wb") as handle:
            handle.write(bad)
        with self.assertRaises(LibraryError):
            store.load_part(self.folder, part, HUB)


class RefusedBeforeOpening(Direct):
    """Low 5: on Windows, both settings together are refused before the checkpoint is opened."""

    @unittest.skipIf(transfer.ANCHORED, "POSIX opens anchored instead")
    def test_the_checkpoint_is_never_opened(self):
        from unittest import mock
        path = os.path.join(self.root, "outside.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        real, opened = os.open, []

        def opener(name, *args, **kwargs):
            opened.append(name)
            return real(name, *args, **kwargs)

        with mock.patch.object(transfer.os, "open", opener):
            loads, _, message = self.run_direct(path)
        self.assertEqual((loads, opened), ([], []))
        self.assertIn("cannot be set together", message)


if __name__ == "__main__":
    unittest.main()
