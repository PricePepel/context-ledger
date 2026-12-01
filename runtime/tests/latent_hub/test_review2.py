"""T1d: regression tests for the findings of the Codex review, round 2 (docs/evals.md)."""
import contextlib
import io
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
from unittest import mock

from latent_hub import pull, serve, store
from latent_hub.library import Library, LibraryError
from latent_hub.safetensors_file import parse
from latent_pool import ApiError
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import (BASE, HUB, MODEL_A, MODEL_B, cache_env, library, manifest, part_bytes,
                                       serve_parts, sha)
from tests.latent_hub.test_store import make_junction, make_symlink

ESC = chr(0x1B)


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

    def stock(self, folder=None):
        for digest, data in self.files.items():
            with open(os.path.join(folder or self.folder, digest + ".part"), "wb") as handle:
                handle.write(data)


class FolderSwap(Base):
    """Finding 1: a folder replaced between the check and the read is refused."""

    def link_folder(self, target):
        if sys.platform == "win32":
            return make_junction(target, self.folder)
        return make_symlink(target, self.folder, True)

    def test_a_folder_swapped_for_a_link_during_the_read_is_refused(self):
        self.stock()
        decoy = os.path.join(self.root, "decoy")
        os.makedirs(decoy)
        self.stock(decoy)
        real_open, swapped = os.open, []

        def swapping_open(path, flags, *args, **kwargs):
            if not swapped and str(path).endswith(".part"):
                swapped.append(True)
                os.rename(self.folder, self.folder + "-moved")
                if not self.link_folder(decoy):
                    self.skipTest("this OS account cannot make a link")
            return real_open(path, flags, *args, **kwargs)

        with mock.patch.object(store.os, "open", swapping_open):
            with self.assertRaises(LibraryError) as caught:
                store.read_verified(self.folder, self.part)
        self.assertIn("changed", str(caught.exception))

    @unittest.skipIf(sys.platform == "win32", "FIFOs are POSIX")
    def test_a_fifo_is_opened_without_blocking(self):
        self.assertTrue(store.READ_FLAGS & os.O_NONBLOCK)
        os.mkfifo(os.path.join(self.folder, store.local_name(self.part)))
        with self.assertRaises(LibraryError):
            store.read_verified(self.folder, self.part)


class Publication(Base):
    """Finding 2: a download is checked before it is published; cleanup touches only its own file."""

    def test_a_bad_header_is_never_published(self):
        bad = part_bytes("encoder", self.keys[MODEL_A], hub="other-hub")
        lib, files, _ = library(self.env, {("encoder", MODEL_A): bad})
        part = lib.route(self.keys[MODEL_A], self.keys[MODEL_B])["encoder"]
        published = []
        real = store._publish
        with mock.patch.object(store, "_publish", lambda *a: published.append(a) or real(*a)):
            with self.assertRaises(LibraryError):
                store.pull_part(part, BASE, self.folder, HUB, serve_parts(lib, files))
        self.assertEqual(published, [])
        self.assertEqual(os.listdir(self.folder), [], "no target and no temporary file left")

    def test_a_temporary_file_replaced_before_publication_is_refused_and_not_deleted(self):
        foreign = os.path.join(self.root, "foreign")
        real = store._publish

        def swap_then_publish(folder, before, temporary, staged, name):
            with open(foreign, "wb") as handle:
                handle.write(b"someone else's file")
            os.replace(foreign, temporary)
            return real(folder, before, temporary, staged, name)

        with mock.patch.object(store, "_publish", swap_then_publish):
            with self.assertRaises(LibraryError) as caught:
                store.pull_part(self.part, BASE, self.folder, HUB, serve_parts(self.lib, self.files))
        self.assertIn("replaced", str(caught.exception))
        left = os.listdir(self.folder)
        self.assertNotIn(store.local_name(self.part), left)
        self.assertEqual(len(left), 1, "the other writer's file is left alone")


class SharedDigest(Base):
    """Finding 3: two part records may not share one file."""

    def test_a_manifest_with_a_shared_digest_is_refused(self):
        body, _, _ = manifest(self.env)
        body["parts"][1] = dict(body["parts"][1], sha256=body["parts"][0]["sha256"], bytes=body["parts"][0]["bytes"])
        with self.assertRaises(LibraryError) as caught:
            Library(body)
        self.assertIn("share a SHA-256", str(caught.exception))


class Pins(Base):
    """Finding 4: the runner gets the snapshot folders the keys were computed from."""

    def test_the_runner_factory_receives_each_ends_pinned_snapshot(self):
        self.stock()
        seen = []

        def factory(route, parts, pins):
            seen.append(pins)
            return lambda body: {"receipt": {}}

        env = dict(self.env, LATENT_HUB=self.folder, LATENT_HUB_MODELS=f"{MODEL_A},{MODEL_B}")
        serve.register_hub_from_env(MapperRegistry(), env, library=self.lib, runner_factory=factory)
        self.assertEqual(len(seen), 1)
        self.assertEqual(os.path.basename(seen[0]["sender"]["snapshot"]), "a" * 40)
        self.assertEqual(os.path.basename(seen[0]["receiver"]["snapshot"]), "b" * 40)
        self.assertEqual(seen[0]["sender"]["key"], self.keys[MODEL_A])


class Descriptors(Base):
    """Findings 5 and 6: malformed descriptors and shapes are refusals, and memory is bounded."""

    def test_non_string_dtypes_and_extreme_shapes_are_refused(self):
        for entry in ({"dtype": ["F32"], "shape": [2], "data_offsets": [0, 8]},
                      {"dtype": {"a": 1}, "shape": [2], "data_offsets": [0, 8]},
                      {"dtype": "F32", "shape": [1] * 9, "data_offsets": [0, 4]},
                      {"dtype": "F32", "shape": [1 << 41, 0], "data_offsets": [0, 0]},
                      {"dtype": "F32", "shape": [1 << 40] * 8, "data_offsets": [0, 8]}):
            with self.subTest(entry=entry), self.assertRaises(LibraryError):
                parse(raw({"w": entry}, b"\0" * 8))

    def test_a_malformed_listed_part_is_a_refused_route_not_a_crash(self):
        bad = raw({"w": {"dtype": ["F32"], "shape": [2], "data_offsets": [0, 8]}}, b"\0" * 8)
        lib, files, _ = library(self.env, {("encoder", MODEL_A): bad})
        self.files = files
        self.stock()
        mappers = MapperRegistry()
        self.assertEqual(serve.register_library(mappers, lib, self.folder, self.keys), [])
        with self.assertRaises(ApiError) as caught:
            mappers.transfer({"sender": MODEL_A, "receiver": MODEL_B, "question": "q", "text": "t"})
        self.assertIn("encoder", caught.exception.message)

    def test_without_a_runner_no_part_bytes_are_kept(self):
        self.stock()
        mappers = MapperRegistry()
        serve.register_library(mappers, self.lib, self.folder, self.keys)
        route = mappers.lookup(MODEL_A, MODEL_B)
        self.assertTrue(all(entry[2] is None for entry in route.parts.values()))

    def test_parts_past_the_memory_limit_are_refused_by_name(self):
        self.stock()
        mappers = MapperRegistry()
        served = serve.register_library(mappers, self.lib, self.folder, self.keys,
                                        lambda *a: (lambda body: {}), max_bytes=self.part["bytes"])
        self.assertEqual(served, [])
        with self.assertRaises(ApiError) as caught:
            mappers.transfer({"sender": MODEL_A, "receiver": MODEL_B, "question": "q", "text": "t"})
        self.assertIn("limit", caught.exception.message)


class Precedence(Base):
    """Finding 7: LATENT_MAPPER can never silently replace the hub's route or refusal."""

    def test_a_pair_decided_by_one_source_cannot_be_taken_by_another(self):
        self.stock()
        mappers = MapperRegistry()
        serve.register_library(mappers, self.lib, self.folder, self.keys, lambda *a: (lambda body: {}))
        for sender, receiver in ((MODEL_A, MODEL_B), (MODEL_B, MODEL_A)):   # a route, then a refusal
            with self.subTest(pair=(sender, receiver)), self.assertRaises(ValueError):
                mappers.register(sender, receiver, lambda body: {}, exclusive=True)
        direct = MapperRegistry()
        direct.register(MODEL_A, MODEL_B, lambda body: {}, exclusive=True)
        env = dict(self.env, LATENT_HUB=self.folder, LATENT_HUB_MODELS=f"{MODEL_A},{MODEL_B}")
        with self.assertRaises(SystemExit):
            serve.register_hub_from_env(direct, env, library=self.lib)

    def test_the_direct_mapper_startup_refuses_a_pair_the_hub_decided(self):
        import inspect
        from latent_pool import transfer
        self.assertIn("exclusive=True", inspect.getsource(transfer.register_from_env))


class Output(Base):
    """Findings 9 and 10: argparse output is escaped; malformed addresses are refusals."""

    def test_argparse_messages_are_escaped(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit):
            pull.parser().parse_args(["--model", MODEL_A, "--from", BASE, "--bad" + ESC + "[31m"])
        self.assertNotIn(ESC, err.getvalue())
        self.assertIn("\\u001b", err.getvalue())

    def test_malformed_addresses_are_refused_before_any_download(self):
        for base in ("https://[::1", "https://example.invalid:99999", "https://example.invalid:port"):
            with self.subTest(base=base):
                with self.assertRaises(LibraryError):
                    store.part_url(base, self.part)
                server = serve_parts(self.lib, self.files)
                out = io.StringIO()
                code = pull.run(["--model", MODEL_A, "--from", base, "--folder", self.folder, "--yes"], self.env,
                                out, library=self.lib, opener=server)
                self.assertEqual((code, server.log), (2, []))


class Startup(Base):
    """Finding 11: main() itself registers the hub's routes and refusals on the server it runs."""

    def test_main_registers_the_hub_on_the_server(self):
        from latent_pool import server
        self.stock()
        body, _, _ = manifest(self.env)
        shipped = os.path.join(self.root, "manifest.json")
        with open(shipped, "w", encoding="utf-8") as handle:
            json.dump(body, handle)
        made = []

        class FakeServer:
            server_port = 0

            def __init__(self, config, team=None):
                self.registry = MapperRegistry()
                made.append(self)

            def serve_forever(self):
                raise KeyboardInterrupt

            def server_close(self):
                pass

        env = dict(os.environ, **self.env, LATENT_ROOT=self.root, LATENT_HUB=self.folder,
                   LATENT_HUB_MODELS=f"{MODEL_A},{MODEL_B}")
        env.pop("LATENT_MAPPER", None)
        env.pop("LATENT_TEAM_MODEL", None)
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(server, "LatentServer", FakeServer), \
                mock.patch("latent_hub.registry.shipped_path", return_value=shipped), \
                contextlib.redirect_stdout(io.StringIO()):
            server.main()
        listing = made[0].registry.listing()
        self.assertEqual([p["name"].split(" (")[0] for p in listing["pairs"]], [f"{MODEL_A} -> {MODEL_B}"])
        self.assertEqual([(p["sender"], p["receiver"]) for p in listing["refused"]], [(MODEL_B, MODEL_A)])


if __name__ == "__main__":
    unittest.main()
