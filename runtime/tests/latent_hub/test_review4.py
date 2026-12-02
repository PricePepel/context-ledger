"""T1d: regression tests for the findings of the Codex review, round 4 (docs/evals/T1d.md)."""
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock

from latent_hub import buildkey, download, pull, serve, store
from latent_hub.library import LibraryError
from latent_hub.safetensors_file import FORMAT, check_header
from latent_pool import ApiError
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import (BASE, HUB, MODEL_A, MODEL_B, MODEL_C, cache_env, library, make_model,
                                       part_bytes, serve_parts, sha)
from tests.latent_hub.test_store import make_symlink

POSIX = sys.platform != "win32"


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

    def stock(self):
        for digest, data in self.files.items():
            with open(os.path.join(self.folder, digest + ".part"), "wb") as handle:
                handle.write(data)

    def during_read(self, action):
        """Run `action` while read_verified reads the part's bytes."""
        real = os.fdopen

        def fdopen(fd, *args, **kwargs):
            stream = real(fd, *args, **kwargs)
            original = stream.read

            def read(*a):
                data = original(*a)
                action()
                return data

            stream.read = read
            return stream

        return mock.patch.object(store.os, "fdopen", fdopen)


class LinksDuringRead(Base):
    """Medium 2: a link or hard link that appears while the part is read is refused."""

    def test_a_hard_link_made_during_the_read_is_refused(self):
        self.stock()
        with self.during_read(lambda: os.link(self.target, os.path.join(self.root, "second"))):
            with self.assertRaises(LibraryError) as caught:
                store.read_verified(self.folder, self.part)
        self.assertIn("changed while it was read", str(caught.exception))

    @unittest.skipUnless(POSIX, "an open file cannot be renamed on Windows, so this swap cannot happen there")
    def test_the_name_turned_into_a_link_during_the_read_is_refused(self):
        if not make_symlink(self.root, os.path.join(self.root, "probe"), True):
            self.skipTest("this OS account cannot make symbolic links")
        self.stock()
        moved = os.path.join(self.root, "moved.part")
        swapped = []

        def swap():
            os.replace(self.target, moved)
            os.symlink(moved, self.target)
            swapped.append(True)

        with self.during_read(swap), self.assertRaises(LibraryError) as caught:
            store.read_verified(self.folder, self.part)
        self.assertEqual(swapped, [True])
        self.assertIn("changed while it was read", str(caught.exception))

    def test_a_read_error_is_a_refused_route_not_a_crash(self):
        self.stock()

        def fail():
            raise OSError("disk error")

        mappers = MapperRegistry()
        with self.during_read(fail):
            self.assertEqual(serve.register_library(mappers, self.lib, self.folder, self.keys), [])
        with self.assertRaises(ApiError):
            mappers.transfer({"sender": MODEL_A, "receiver": MODEL_B, "question": "q", "text": "t"})


class Indexes(Base):
    """Medium 3: a malformed shard index leaves the model without a key, never a crash."""

    def test_malformed_indexes(self):
        cache = self.env["HF_HUB_CACHE"]
        for body in ("[1, 2]", '"text"', "{}", '{"weight_map": []}', '{"weight_map": {}}'):
            with self.subTest(body=body):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                os.remove(os.path.join(files, "model.safetensors"))   # else the single file wins (round 6)
                with open(os.path.join(files, "model.safetensors.index.json"), "w", encoding="utf-8") as handle:
                    handle.write(body)
                self.assertIsNone(buildkey.pin_of(MODEL_C, self.env))
                env = dict(self.env, LATENT_HUB=self.folder, LATENT_HUB_MODELS=f"{MODEL_A},{MODEL_C}")
                mappers = MapperRegistry()
                serve.register_hub_from_env(mappers, env, library=self.lib)
                with self.assertRaises(ApiError) as caught:
                    mappers.transfer({"sender": MODEL_A, "receiver": MODEL_C, "question": "q", "text": "t"})
                self.assertIn("not in the local model cache", caught.exception.message)


class SpecialFiles(Base):
    """Medium 4 and the ref contract: only regular files are read, never blocking."""

    @unittest.skipUnless(POSIX, "FIFOs are POSIX")
    def test_a_fifo_as_ref_or_config_gives_no_key_without_blocking(self):
        cache = self.env["HF_HUB_CACHE"]
        for where in ("ref", "config"):
            with self.subTest(where):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                path = (os.path.join(cache, "models--" + MODEL_C.replace("/", "--"), "refs", "main")
                        if where == "ref" else os.path.join(files, "config.json"))
                os.remove(path)
                os.mkfifo(path)
                # In a daemon thread with a deadline: without O_NONBLOCK the open would block forever.
                result = []
                worker = threading.Thread(target=lambda: result.append(buildkey.key_of(MODEL_C, self.env)),
                                          daemon=True)
                worker.start()
                worker.join(10)
                self.assertFalse(worker.is_alive(), "reading the cache blocked on a FIFO")
                self.assertEqual(result, [None])
                os.remove(path)

    def test_the_ref_is_exactly_forty_hex_digits(self):
        cache = self.env["HF_HUB_CACHE"]
        ref = os.path.join(cache, "models--" + MODEL_C.replace("/", "--"), "refs", "main")
        for text, usable in (("c" * 40, True), ("c" * 40 + "\n", True), ("c" * 40 + "\r\n", True),
                             (" " + "c" * 40, False), ("c" * 40 + " ", False), ("c" * 40 + "\n\n", False)):
            with self.subTest(text=repr(text)):
                make_model(cache, MODEL_C, revision="c" * 40)
                with open(ref, "w", encoding="ascii", newline="") as handle:
                    handle.write(text)
                self.assertEqual(buildkey.key_of(MODEL_C, self.env) is not None, usable)

    def test_a_deep_config_gives_no_key(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        with open(os.path.join(files, "config.json"), "w", encoding="utf-8") as handle:
            handle.write("[" * 100000 + "]" * 100000)
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))


class Lows(Base):
    def test_a_folder_under_a_file_is_a_refusal(self):
        blocker = os.path.join(self.root, "a-file")
        open(blocker, "wb").close()
        out = io.StringIO()
        code = pull.run(["--model", MODEL_A, "--model", MODEL_B, "--from", BASE, "--folder",
                         os.path.join(blocker, "lib"), "--yes"], self.env, out, library=self.lib,
                        opener=serve_parts(self.lib, self.files))
        self.assertEqual(code, 2)
        self.assertIn("cannot be made or read", out.getvalue())

    def test_nan_and_infinity_are_not_json_in_a_config(self):
        part = {"role": "encoder", "build": "c" * 64}
        good = {"format": FORMAT, "hub": HUB, "role": "encoder", "build": "c" * 64}
        for text in ('{"a": NaN}', '{"a": Infinity}', '{"a": -Infinity}'):
            with self.subTest(text), self.assertRaises(LibraryError):
                check_header(dict(good, config=text), part, HUB)
        check_header(dict(good, config='{"a": 1.5}'), part, HUB)

    def test_a_listed_part_with_a_bad_header_already_in_the_folder_is_reported_and_left(self):
        bad = part_bytes("encoder", self.keys[MODEL_A], hub="other-hub")
        lib, files, _ = library(self.env, {("encoder", MODEL_A): bad})
        part = lib.route(self.keys[MODEL_A], self.keys[MODEL_B])["encoder"]
        path = os.path.join(self.folder, store.local_name(part))
        with open(path, "wb") as handle:
            handle.write(bad)
        server = serve_parts(lib, files)
        with self.assertRaises(LibraryError):
            download.pull_part(part, BASE, self.folder, HUB, server)
        self.assertEqual(server.log, [], "a file that matches the manifest is not downloaded again")
        with open(path, "rb") as handle:
            self.assertEqual(sha(handle.read()), part["sha256"], "left in place")

    def test_a_conflicting_direct_mapper_stops_before_any_model_loads(self):
        from latent_pool import transfer
        fake_torch = types.SimpleNamespace(load=lambda *a, **k: {"sender": MODEL_A, "receiver": MODEL_B},
                                           cuda=types.SimpleNamespace(is_available=lambda: False))
        loaded = []

        class FakePair:
            def __init__(self, *args, **kwargs):
                loaded.append(args)
                self.checkpoint_id = "fake"

        fake_pair = types.ModuleType("latent_transfer.pair")
        fake_pair.TransferPair = FakePair
        mappers = MapperRegistry()
        mappers.refuse(MODEL_A, MODEL_B, "the hub refused this pair")
        with mock.patch.dict(sys.modules, {"torch": fake_torch, "latent_transfer.pair": fake_pair}):
            with self.assertRaises(SystemExit):
                transfer.register_from_env(mappers, self.root, {"LATENT_MAPPER": "x.pt"})
        self.assertEqual(loaded, [], "no model was loaded")


if __name__ == "__main__":
    unittest.main()
