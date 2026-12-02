"""T1d: regression tests for the findings of the Codex review, round 14 (docs/evals/T1d.md).
The bind-mount finding is covered in test_review11.py (both settings together are refused)."""
import json
import os
import struct
import unittest

from latent_hub import buildkey, download, store
from latent_hub.library import LibraryError
from latent_hub.safetensors_file import FORMAT, parse
from latent_pool import ApiError
from latent_pool.mappers import MapperRegistry
from latent_hub import serve
from tests.latent_hub.fixtures import BASE, HUB, MODEL_A, MODEL_B, MODEL_C, library, make_model, serve_parts
from tests.latent_hub.test_review6 import Base


def raw_part(header_text):
    """A part whose header is exactly this JSON text, with one byte of data."""
    header = header_text.encode("utf-8")
    return struct.pack("<Q", len(header)) + header + b"\x01"


class NestedTemplates(Base):
    """Medium 1: additional_chat_templates/ is read by the loader, so a snapshot with it has no key."""

    def test_a_nested_template_folder_gives_no_key(self):
        cache = self.env["HF_HUB_CACHE"]
        for name in ("additional_chat_templates", "Additional_Chat_Templates"):
            with self.subTest(name):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env))
                os.makedirs(os.path.join(files, name))
                with open(os.path.join(files, name, "default.jinja"), "w", encoding="utf-8") as handle:
                    handle.write("{{ messages }}")
                self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
                os.remove(os.path.join(files, name, "default.jinja"))
                os.rmdir(os.path.join(files, name))


class SignedNumbers(Base):
    """Medium 3: the outer header holds only unsigned integers, as the reference decoder reads it."""

    META = '"__metadata__": {"format": "%s", "hub": "%s", "role": "encoder", "build": "%s"}'

    def header(self, offsets, build="c" * 64):
        return ('{' + self.META % (FORMAT, HUB, build) +
                ', "w": {"dtype": "U8", "shape": [1], "data_offsets": %s}}' % offsets)

    def test_signed_or_fractional_numbers_are_refused(self):
        parse(raw_part(self.header("[0, 1]")), "x.safetensors")   # the plain form is fine
        for offsets in ("[-0, 1]", "[0, 1.0]", "[0e0, 1]", "[0, 1E0]"):
            with self.subTest(offsets), self.assertRaises(LibraryError):
                parse(raw_part(self.header(offsets)), "x.safetensors")

    def test_a_manifest_matching_part_is_refused_before_publication_and_at_load(self):
        bad = raw_part(self.header("[-0, 1]", build=self.keys[MODEL_A]))
        lib, files, _ = library(self.env, {("encoder", MODEL_A): bad})
        part = lib.route(self.keys[MODEL_A], self.keys[MODEL_B])["encoder"]
        self.assertEqual(files[part["sha256"]], bad, "the manifest lists exactly these bytes")
        with self.assertRaises(LibraryError):
            download.pull_part(part, BASE, self.folder, HUB, serve_parts(lib, files))
        target = os.path.join(self.folder, store.local_name(part))
        self.assertFalse(os.path.exists(target), "not published")
        with open(target, "wb") as handle:
            handle.write(bad)
        with self.assertRaises(LibraryError):
            store.load_part(self.folder, part, HUB)


class TokenizerLows(Base):
    def write(self, files, body):
        with open(os.path.join(files, "tokenizer_config.json"), "w", encoding="utf-8") as handle:
            json.dump(body, handle)

    def test_fast_tokenizer_files_present_even_as_null_gives_no_key(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        self.write(files, {"fast_tokenizer_files": None})
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))

    def test_a_vocab_file_setting_naming_a_snapshot_file_gives_no_key(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        with open(os.path.join(files, "vocab.json"), "w", encoding="utf-8") as handle:
            handle.write("{}")
        self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env), "the baseline with vocab.json has a key")
        self.write(files, {"vocab_file": "vocab.json"})
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))


class RefusalNamesTheModels(Base):
    def test_a_bad_part_refusal_names_sender_and_receiver(self):
        mappers = MapperRegistry()
        serve.register_library(mappers, self.lib, self.folder, self.keys)   # the folder is empty
        with self.assertRaises(ApiError) as caught:
            mappers.transfer({"sender": MODEL_A, "receiver": MODEL_B, "question": "q", "text": "t"})
        self.assertIn(f"{MODEL_A} -> {MODEL_B}", caught.exception.message)


if __name__ == "__main__":
    unittest.main()
