"""T1d: regression tests for the findings of the Codex review, round 3 (docs/evals/T1d.md)."""
import contextlib
import http.client
import io
import json
import os
import shutil
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

from latent_hub import buildkey, download, pull, serve, store
from latent_hub.library import LibraryError
from latent_hub.safetensors_file import parse
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import (BASE, HUB, MODEL_A, MODEL_B, MODEL_C, FakeServer, cache_env, library,
                                       make_model, serve_parts)

POSIX = sys.platform != "win32"


def raw(header, body=b""):
    text = json.dumps(header).encode()
    return struct.pack("<Q", len(text)) + text + body


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.env = cache_env(self.root)
        self.folder = os.path.join(self.root, "lib")
        os.makedirs(self.folder)
        self.lib, self.files, self.keys = library(self.env)
        self.part = self.lib.route(self.keys[MODEL_A], self.keys[MODEL_B])["encoder"]

    def stock(self, skip=()):
        for digest, data in self.files.items():
            if digest not in skip:
                with open(os.path.join(self.folder, digest + ".part"), "wb") as handle:
                    handle.write(data)


class Anchoring(Base):
    """Medium 1: on POSIX the part is reached through the checked folder's own handle."""

    @unittest.skipUnless(POSIX, "directory handles are POSIX; Windows uses the identity checks")
    def test_posix_reads_use_the_folders_handle(self):
        self.assertTrue(store.RELATIVE)
        self.stock()
        calls, real = [], os.open

        def recording(path, flags, *args, **kwargs):
            calls.append((path, kwargs.get("dir_fd")))
            return real(path, flags, *args, **kwargs)

        with mock.patch.object(store.os, "open", recording):
            store.read_verified(self.folder, self.part)
        child = [c for c in calls if str(c[0]).endswith(".part")]
        self.assertEqual(len(child), 1)
        self.assertEqual(child[0][0], store.local_name(self.part), "a bare name, not a path")
        self.assertIsNotNone(child[0][1], "opened relative to the folder's handle")


class AfterPublication(Base):
    """Medium 2: a pull succeeds only if what stands in the folder afterwards would load."""

    def change_after_publish(self, how):
        real = download._publish

        def publish_then_change(anchor, folder, before, staging, staged, name):
            real(anchor, folder, before, staging, staged, name)
            how(os.path.join(folder, name))

        return mock.patch.object(download, "_publish", publish_then_change)

    def test_bytes_changed_in_place_after_publication_fail_the_pull(self):
        def flip(path):
            with open(path, "r+b") as handle:
                handle.seek(-1, os.SEEK_END)
                handle.write(b"\x01")

        with self.change_after_publish(flip), self.assertRaises(LibraryError) as caught:
            download.pull_part(self.part, BASE, self.folder, HUB, serve_parts(self.lib, self.files))
        self.assertIn("changed after it was moved into place", str(caught.exception))
        self.assertTrue(os.path.exists(os.path.join(self.folder, store.local_name(self.part))), "not ours to delete")

    def test_a_hard_link_added_after_publication_fails_the_pull(self):
        def link(path):
            os.link(path, os.path.join(self.root, "second-name"))

        with self.change_after_publish(link), self.assertRaises(LibraryError) as caught:
            download.pull_part(self.part, BASE, self.folder, HUB, serve_parts(self.lib, self.files))
        self.assertIn("hard link", str(caught.exception))

    def test_a_response_that_breaks_off_is_a_refusal_and_the_pull_goes_on(self):
        class Broken(io.BytesIO):
            def read(self, size=-1):
                raise http.client.IncompleteRead(b"partial")

        server = serve_parts(self.lib, self.files)
        url = download.part_url(BASE, self.part)

        def opener(address, timeout):
            return Broken() if address == url else server(address, timeout)

        out = io.StringIO()
        code = pull.run(["--model", MODEL_A, "--model", MODEL_B, "--from", BASE, "--folder", self.folder, "--yes"],
                        self.env, out, library=self.lib, opener=opener)
        self.assertEqual(code, 1)
        self.assertIn("broke off", out.getvalue())
        self.assertIn("1 of 2 file(s)", out.getvalue())
        self.assertEqual(len([n for n in os.listdir(self.folder) if n.endswith(".part")]), 1)
        self.assertEqual([n for n in os.listdir(self.folder) if n.startswith(".fetch-")], [])


class BuildIdentity(Base):
    """Medium 3: every shard is in the key, and a runner can check its pin before loading."""

    def test_an_index_naming_an_unhashed_or_nested_shard_gives_no_key(self):
        cache = self.env["HF_HUB_CACHE"]
        for shard in ("sub/model-00001.safetensors", "missing.safetensors"):
            with self.subTest(shard=shard):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                os.remove(os.path.join(files, "model.safetensors"))   # else the single file wins (round 6)
                with open(os.path.join(files, "model.safetensors.index.json"), "w", encoding="utf-8") as handle:
                    json.dump({"weight_map": {"w": shard}}, handle)
                self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
        files = make_model(cache, MODEL_C, revision="c" * 40)
        with open(os.path.join(files, "model.safetensors.index.json"), "w", encoding="utf-8") as handle:
            json.dump({"weight_map": {"w": "model.safetensors"}}, handle)
        self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env), "a flat, hashed shard is fine")

    def test_verify_pin_catches_content_replaced_under_the_same_revision(self):
        pin = buildkey.pin_of(MODEL_A, self.env)
        self.assertTrue(buildkey.verify_pin(pin, MODEL_A))
        with open(os.path.join(pin["snapshot"], "model.safetensors"), "wb") as handle:
            handle.write(b"other weights, same revision")
        self.assertFalse(buildkey.verify_pin(pin, MODEL_A))
        self.assertFalse(buildkey.verify_pin(dict(pin, snapshot=self.root), MODEL_A), "not that model's snapshot")
        self.assertFalse(buildkey.verify_pin(None, MODEL_A))

    def test_a_long_ref_or_a_deep_config_gives_no_key(self):
        cache = self.env["HF_HUB_CACHE"]
        make_model(cache, MODEL_C, revision="c" * 40)
        with open(os.path.join(cache, "models--" + MODEL_C.replace("/", "--"), "refs", "main"), "w") as handle:
            handle.write("c" * 40 + "\n" + "x" * 30)
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
        files = make_model(cache, MODEL_C, revision="c" * 40)
        with open(os.path.join(files, "config.json"), "w", encoding="utf-8") as handle:
            handle.write("[" * 100000 + "]" * 100000)
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))


class Shapes(unittest.TestCase):
    """Medium 4 (and round 2's test, now one condition per case): shapes torch can lay out."""

    def test_each_condition_alone(self):
        cases = [   # (shape, payload bytes, accepted)
            ([1] * 8, 4, True), ([1] * 9, 4, False),                  # rank
            ([1 << 40, 0], 0, True), ([1 << 41, 0], 0, False),        # one dimension
            ([2, 0], 0, True), ([0, 1 << 40, 1 << 40], 0, False),     # empty, but strides overflow
        ]
        for shape, size, accepted in cases:
            with self.subTest(shape=shape):
                data = raw({"w": {"dtype": "F32", "shape": shape, "data_offsets": [0, size]}}, b"\0" * size)
                if accepted:
                    parse(data)
                else:
                    self.assertRaises(LibraryError, parse, data)


class Budget(Base):
    """Medium 5: a refused route holds no budget, so a later route still fits."""

    def test_a_failed_route_does_not_use_up_the_limit(self):
        make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40, weights=b"weights of C")
        lib, files, keys = library(self.env, models=(MODEL_A, MODEL_B, MODEL_C),
                                   routes=((MODEL_A, MODEL_B), (MODEL_C, MODEL_A)))
        self.files = files
        missing = lib._parts[("decoder", keys[MODEL_B])]["sha256"]
        self.stock(skip=(missing,))
        c_enc, a_dec = lib._parts[("encoder", keys[MODEL_C])], lib._parts[("decoder", keys[MODEL_A])]
        served = serve.register_library(MapperRegistry(), lib, self.folder, keys, lambda *a: (lambda body: {}),
                                        max_bytes=c_enc["bytes"] + a_dec["bytes"])
        self.assertEqual(served, [(MODEL_C, MODEL_A)])


class Lows(Base):
    def test_argparse_cannot_start_a_line_with_user_text(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit):
            pull.parser().parse_args(["--model", MODEL_A, "--from", BASE, "--x\nerror: forged line"])
        self.assertFalse(any(line.startswith("error: forged") for line in err.getvalue().splitlines()))
        self.assertIn("\\u000a", err.getvalue())

    def test_the_direct_mapper_stops_on_a_pair_the_hub_decided(self):
        from latent_pool import transfer
        fake_torch = types.SimpleNamespace(
            load=lambda *a, **k: {"sender": MODEL_A, "receiver": MODEL_B},
            cuda=types.SimpleNamespace(is_available=lambda: False))

        class FakePair:
            def __init__(self, sender, receiver, device, checkpoint):
                self.checkpoint_id = "fake"

        fake_pair = types.ModuleType("latent_transfer.pair")
        fake_pair.TransferPair = FakePair
        for decide in ("route", "refusal"):
            with self.subTest(decide):
                mappers = MapperRegistry()
                hub_entry = object()
                if decide == "route":
                    mappers.register(MODEL_A, MODEL_B, hub_entry)
                else:
                    mappers.refuse(MODEL_A, MODEL_B, "the hub refused this pair")
                with mock.patch.dict(sys.modules, {"torch": fake_torch, "latent_transfer.pair": fake_pair}):
                    with self.assertRaises(SystemExit) as caught:
                        checkpoint = os.path.join(self.root, "x.pt")   # read once since round 10
                        open(checkpoint, "wb").close()
                        transfer.register_from_env(mappers, self.root, {"LATENT_MAPPER": checkpoint})
                self.assertIn("LATENT_HUB", str(caught.exception))
                if decide == "route":
                    self.assertIs(mappers.lookup(MODEL_A, MODEL_B), hub_entry, "the hub's decision stays")
                else:
                    self.assertIsNone(mappers.lookup(MODEL_A, MODEL_B))


if __name__ == "__main__":
    unittest.main()
