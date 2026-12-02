"""T1d: regression tests for the findings of the Codex review, round 5 (docs/evals/T1d.md)."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

from latent_hub import buildkey, download, pull, registry, serve, store
from latent_hub.library import LibraryError
from latent_hub.safetensors_file import FORMAT, check_header
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import (BASE, HUB, MODEL_A, MODEL_B, MODEL_C, cache_env, library, make_model,
                                       serve_parts, sha)
from tests.latent_hub.test_store import make_junction, make_symlink


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.env = cache_env(self.root)
        self.folder = os.path.join(self.root, "lib")
        os.makedirs(self.folder)
        self.lib, self.files, self.keys = library(self.env)
        self.part = self.lib.route(self.keys[MODEL_A], self.keys[MODEL_B])["encoder"]
        self.target = os.path.join(self.folder, store.local_name(self.part))
        self.server = serve_parts(self.lib, self.files)

    def pull(self):
        return download.pull_part(self.part, BASE, self.folder, HUB, self.server)

    def staging_left(self):
        return [n for n in os.listdir(self.folder) if n.startswith(".fetch-")]


class Preservation(Base):
    """Medium 1: pull never replaces an entry that is already there."""

    def test_a_part_with_a_wrong_size_or_digest_is_reported_and_left(self):
        for damaged in (b"tampered", bytes(self.part["bytes"])):   # wrong size; right size, wrong content
            with self.subTest(size=len(damaged)):
                self.server.log.clear()
                with open(self.target, "wb") as handle:
                    handle.write(damaged)
                with self.assertRaises(LibraryError) as caught:
                    self.pull()
                self.assertIn("left alone", str(caught.exception))
                self.assertEqual(self.server.log, [])
                with open(self.target, "rb") as handle:
                    self.assertEqual(handle.read(), damaged)
                os.remove(self.target)   # once the user removes it, the part is fetched (moved from T1a's test)
                self.pull()
                self.assertEqual(store.read_verified(self.folder, self.part), self.files[self.part["sha256"]])

    def test_a_hard_linked_part_is_reported_and_left(self):
        with open(self.target, "wb") as handle:
            handle.write(self.files[self.part["sha256"]])
        os.link(self.target, os.path.join(self.root, "second-name"))
        with self.assertRaises(LibraryError):
            self.pull()
        self.assertEqual(os.stat(self.target).st_nlink, 2, "the entry and its link are untouched")

    def test_a_file_that_appears_during_the_download_is_not_replaced(self):
        real = download._publish

        def appear_then_publish(anchor, folder, before, staging, staged, name):
            with open(os.path.join(folder, name), "wb") as handle:
                handle.write(b"someone else's file")
            return real(anchor, folder, before, staging, staged, name)

        with mock.patch.object(download, "_publish", appear_then_publish), self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertIn("appeared", str(caught.exception))
        with open(self.target, "rb") as handle:
            self.assertEqual(handle.read(), b"someone else's file")
        self.assertEqual(self.staging_left(), [])


class OneFolder(Base):
    """Medium 2: the read-back after publication is in the same folder, not a replacement."""

    def test_a_folder_replaced_after_publication_fails_the_pull(self):
        decoy = os.path.join(self.root, "decoy")
        os.makedirs(decoy)
        with open(os.path.join(decoy, store.local_name(self.part)), "wb") as handle:
            handle.write(self.files[self.part["sha256"]])   # an identical, valid part
        real = download._publish

        def publish_then_swap(anchor, folder, before, staging, staged, name):
            real(anchor, folder, before, staging, staged, name)
            os.rename(folder, folder + "-moved")
            made = make_junction(decoy, folder) if sys.platform == "win32" else make_symlink(decoy, folder, True)
            if not made:
                os.makedirs(folder)   # no link possible here: a plain replacement folder
                shutil.copy(os.path.join(decoy, name), os.path.join(folder, name))

        with mock.patch.object(download, "_publish", publish_then_swap), self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertIn("changed", str(caught.exception))

    def test_a_staging_failure_leaves_no_staging_file(self):
        real = os.fdopen

        def failing(fd, mode="r", *args, **kwargs):
            if "w" in mode:
                raise OSError("no file object")
            return real(fd, mode, *args, **kwargs)

        with mock.patch.object(download.os, "fdopen", failing), self.assertRaises(LibraryError):
            self.pull()
        self.assertEqual(self.staging_left(), [])

    def test_a_failed_inspection_of_an_opened_part_is_a_refusal(self):
        with open(self.target, "wb") as handle:
            handle.write(self.files[self.part["sha256"]])

        def failing(fd):
            raise OSError("cannot inspect")

        with mock.patch.object(store.os, "fstat", failing), self.assertRaises(LibraryError):
            store.read_verified(self.folder, self.part)


class Inventory(Base):
    """Medium 3: the key covers the checkpoint transformers picks, and only a sound one."""

    def test_pytorch_weights_beside_an_adapter_are_in_the_key(self):
        cache = self.env["HF_HUB_CACHE"]
        files = make_model(cache, MODEL_C, revision="c" * 40)
        os.remove(os.path.join(files, "model.safetensors"))
        for name, data in (("pytorch_model.bin", b"bin weights"), ("adapter_model.safetensors", b"adapter")):
            with open(os.path.join(files, name), "wb") as handle:
                handle.write(data)
        base = buildkey.key_of(MODEL_C, self.env)
        self.assertIsNotNone(base)
        with open(os.path.join(files, "pytorch_model.bin"), "wb") as handle:
            handle.write(b"other bin weights")
        self.assertNotEqual(buildkey.key_of(MODEL_C, self.env), base)

    def test_an_index_naming_itself_gives_no_key(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        os.remove(os.path.join(files, "model.safetensors"))   # else the single file wins (round 6)
        with open(os.path.join(files, "model.safetensors.index.json"), "w", encoding="utf-8") as handle:
            json.dump({"weight_map": {"w": "model.safetensors.index.json"}}, handle)
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))

    def test_a_snapshot_without_a_known_checkpoint_gives_no_key(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        os.replace(os.path.join(files, "model.safetensors"), os.path.join(files, "weights.safetensors"))
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))


class Lows(Base):
    def test_a_bad_shipped_manifest_is_a_fixed_sentence_everywhere(self):
        deep = os.path.join(self.root, "deep.json")
        with open(deep, "w", encoding="utf-8") as handle:
            handle.write("[" * 100000 + "]" * 100000)
        for patched in (mock.patch.object(registry, "shipped_path", return_value=deep),
                        mock.patch("builtins.open", side_effect=PermissionError("denied"))):
            with self.subTest(patched=patched):
                with patched:
                    self.assertRaises(LibraryError, registry.shipped)
                    env = dict(self.env, LATENT_HUB=self.folder, LATENT_HUB_MODELS=f"{MODEL_A},{MODEL_B}")
                    self.assertRaises(SystemExit, serve.register_hub_from_env, MapperRegistry(), env)
                out = io.StringIO()
                with patched:
                    code = pull.run(["--model", MODEL_A, "--from", BASE, "--folder", self.folder], self.env, out)
                self.assertEqual(code, 2)

    def test_an_overflowing_number_is_not_finite_json(self):
        part = {"role": "encoder", "build": "c" * 64}
        good = {"format": FORMAT, "hub": HUB, "role": "encoder", "build": "c" * 64}
        for text in ('{"a": 1e999}', '{"a": -1e999}'):
            with self.subTest(text), self.assertRaises(LibraryError):
                check_header(dict(good, config=text), part, HUB)
        check_header(dict(good, config='{"a": 1e300}'), part, HUB)

    def test_pull_holds_one_copy_of_a_part_when_it_publishes(self):
        real = download._publish
        seen = []

        def look(*args):
            seen.append("data" in sys._getframe(1).f_locals)
            return real(*args)

        with mock.patch.object(download, "_publish", look):
            self.pull()
        self.assertEqual(seen, [False], "the staged bytes are dropped before the read-back")

    def test_registration_without_a_runner_drops_each_parts_bytes(self):
        for digest, data in self.files.items():
            with open(os.path.join(self.folder, digest + ".part"), "wb") as handle:
                handle.write(data)
        real, held = serve.load_part, []

        def look(*args):
            held.append(sys._getframe(1).f_locals.get("data"))
            return real(*args)

        with mock.patch.object(serve, "load_part", look):
            serve.register_library(MapperRegistry(), self.lib, self.folder, self.keys)
        self.assertEqual(len(held), 2)
        self.assertIsNone(held[1], "the first part's bytes are gone when the second is read")


if __name__ == "__main__":
    unittest.main()
