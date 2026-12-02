"""T1d: regression tests for the findings of the Codex review, round 6 (docs/evals/T1d.md)."""
import json
import os
import shutil
import stat
import sys
import tempfile
import types
import unittest
from unittest import mock

from latent_hub import buildkey, download, store
from latent_hub.library import LibraryError
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import BASE, HUB, MODEL_A, MODEL_B, MODEL_C, cache_env, library, make_model, serve_parts


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.env = cache_env(self.root)
        self.folder = os.path.join(self.root, "lib")
        os.makedirs(self.folder)
        self.lib, self.files, self.keys = library(self.env)
        self.part = self.lib.route(self.keys[MODEL_A], self.keys[MODEL_B])["encoder"]
        self.name = store.local_name(self.part)
        self.target = os.path.join(self.folder, self.name)
        self.server = serve_parts(self.lib, self.files)

    def pull(self):
        return download.pull_part(self.part, BASE, self.folder, HUB, self.server)

    def staging_left(self, folder=None):
        return [n for n in os.listdir(folder or self.folder) if n.startswith(".fetch-")]

    def swap_folder(self):
        """Move the library folder away and put a plain folder in its place."""
        os.rename(self.folder, self.folder + "-moved")
        os.makedirs(self.folder)


class Cleanup(Base):
    """Medium 1: cleanup removes the staging name only while it still holds the download."""

    def test_an_entry_that_took_the_staging_name_after_publication_is_left(self):
        real = download._publish

        def publish_then_replace(anchor, folder, before, staging, staged, name):
            real(anchor, folder, before, staging, staged, name)
            path = os.path.join(folder, staging)
            if os.path.exists(path):
                os.rename(path, os.path.join(self.root, "moved-staging"))
            with open(path, "wb") as handle:
                handle.write(b"someone else's file")

        with mock.patch.object(download, "_publish", publish_then_replace):
            try:
                self.pull()
            except LibraryError:
                pass   # POSIX: the moved staging name is a second link to the part, so the read-back refuses
        [left] = self.staging_left()
        with open(os.path.join(self.folder, left), "rb") as handle:
            self.assertEqual(handle.read(), b"someone else's file")

    def test_a_staging_failure_removes_only_its_own_file(self):
        def failing(fd, mode="r", *args, **kwargs):
            raise OSError("no file object")

        with mock.patch.object(download.os, "fdopen", failing), self.assertRaises(LibraryError):
            self.pull()
        self.assertEqual(self.staging_left(), [])


class NoReplacingPublication(Base):
    """Medium 2: without a publication that cannot replace an entry, pull refuses."""

    def test_no_safe_primitive_is_a_refusal_before_anything_is_written(self):
        with mock.patch.object(download, "LINK_RELATIVE", False), \
                mock.patch.object(download, "RENAME_REFUSES", False), self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertIn("without the risk of replacing", str(caught.exception))
        self.assertEqual(os.listdir(self.folder), [])
        self.assertEqual(self.server.log, [], "nothing was downloaded")

    def test_publication_refuses_when_the_primitive_is_missing(self):
        """Even past staging (capabilities changing mid-call), _publish never falls back to a rename."""
        real = download._stage

        def stage_then_lose(*args):
            staged = real(*args)
            download.LINK_RELATIVE, download.RENAME_REFUSES = False, False
            return staged

        with mock.patch.object(download, "LINK_RELATIVE", download.LINK_RELATIVE), \
                mock.patch.object(download, "RENAME_REFUSES", download.RENAME_REFUSES), \
                mock.patch.object(download, "_stage", stage_then_lose), self.assertRaises(LibraryError):
            self.pull()
        self.assertFalse(os.path.exists(self.target))
        self.assertEqual(self.staging_left(), [])


class CheckpointOrder(Base):
    """Medium 3: the single file wins over a shard index, as in transformers, in both formats."""

    def test_a_single_file_beside_a_stale_index_is_the_checkpoint(self):
        cache = self.env["HF_HUB_CACHE"]
        for single, index in (("model.safetensors", "model.safetensors.index.json"),
                              ("pytorch_model.bin", "pytorch_model.bin.index.json")):
            with self.subTest(single):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                if single != "model.safetensors":
                    os.remove(os.path.join(files, "model.safetensors"))
                with open(os.path.join(files, single), "wb") as handle:
                    handle.write(b"weights one")
                with open(os.path.join(files, index), "w", encoding="utf-8") as handle:
                    json.dump({"weight_map": {"w": "missing-00001.bin"}}, handle)
                first = buildkey.key_of(MODEL_C, self.env)
                self.assertIsNotNone(first, "the loader picks the single file; the stale index is not used")
                with open(os.path.join(files, single), "wb") as handle:
                    handle.write(b"weights two")
                self.assertNotEqual(buildkey.key_of(MODEL_C, self.env), first)
                for name in (single, index):
                    os.remove(os.path.join(files, name))

    def test_safetensors_wins_over_bin(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40)
        with open(os.path.join(files, "pytorch_model.bin.index.json"), "w", encoding="utf-8") as handle:
            json.dump({"weight_map": {"w": "missing.bin"}}, handle)
        self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env))


class SameFolder(Base):
    """Low 4: the read-back uses the folder's handle; a replaced folder is never touched."""

    def test_a_plain_folder_with_the_same_valid_part_after_publication_fails_the_pull(self):
        real = download._publish

        def publish_then_swap(anchor, folder, before, staging, staged, name):
            real(anchor, folder, before, staging, staged, name)
            self.swap_folder()
            shutil.copy(os.path.join(self.folder + "-moved", name), os.path.join(self.folder, name))

        with mock.patch.object(download, "_publish", publish_then_swap), self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertIn("changed", str(caught.exception))

    def test_a_folder_swapped_before_staging_or_cleanup_is_left_untouched(self):
        for step in ("_stage", "_discard"):
            with self.subTest(step):
                shutil.rmtree(self.folder + "-moved", ignore_errors=True)
                shutil.rmtree(self.folder, ignore_errors=True)
                os.makedirs(self.folder)
                real, planted = getattr(download, step), []

                def swap_then(anchor, folder, before, *rest, real=real, step=step):
                    self.swap_folder()
                    if step == "_discard":   # a file of someone else's under the staging name
                        planted.append(os.path.join(self.folder, rest[0]))
                        with open(planted[0], "wb") as handle:
                            handle.write(b"keep")
                    return real(anchor, folder, before, *rest)

                with mock.patch.object(download, step, swap_then):
                    with self.assertRaises(LibraryError):
                        self.pull()
                expected = [os.path.basename(p) for p in planted]
                self.assertEqual(sorted(os.listdir(self.folder)), expected, "the replacement folder is untouched")
                for path in planted:
                    with open(path, "rb") as handle:
                        self.assertEqual(handle.read(), b"keep")


class AfterPublication(Base):
    """Low 5: a pull that fails after publication leaves the published entry; one that
    succeeds leaves exactly the part and no staging file."""

    def test_both_outcomes(self):
        self.pull()
        self.assertEqual(os.listdir(self.folder), [self.name])
        os.remove(self.target)
        real = download._publish

        def publish_then_link(anchor, folder, before, staging, staged, name):
            real(anchor, folder, before, staging, staged, name)
            os.link(os.path.join(folder, name), os.path.join(self.root, "second-name"))

        with mock.patch.object(download, "_publish", publish_then_link), self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertIn("changed after it was moved into place", str(caught.exception))
        self.assertTrue(os.path.exists(self.target), "the published entry is not removed")
        self.assertEqual(self.staging_left(), [])


class Lows(Base):
    def test_the_checksum_only_download_is_private(self):
        self.assertFalse(hasattr(download, "fetch"), "pull_part is the checked entry point")

    def test_a_failed_inspection_of_the_opened_part_alone_is_a_refusal(self):
        with open(self.target, "wb") as handle:
            handle.write(self.files[self.part["sha256"]])
        real, failed = os.fstat, []

        def part_only(fd):
            info = real(fd)
            if stat.S_ISREG(info.st_mode):
                failed.append(fd)
                raise OSError("cannot inspect")
            return info

        with mock.patch.object(store.os, "fstat", part_only), self.assertRaises(LibraryError) as caught:
            store.read_verified(self.folder, self.part)
        self.assertTrue(failed, "the failure was on the part's descriptor")
        self.assertIn("could not be checked", str(caught.exception))

    def test_a_bad_direct_mapper_path_is_escaped_in_the_error(self):
        from latent_pool import transfer
        esc = chr(0x1b)

        def fail(path, **kwargs):
            raise OSError(f"no such file: {path}")

        fake_torch = types.SimpleNamespace(load=fail, cuda=types.SimpleNamespace(is_available=lambda: False))
        fake_pair = types.ModuleType("latent_transfer.pair")
        fake_pair.TransferPair = object
        path = f"x{esc}[31m\nforged line" + chr(0x202e) + ".pt"
        with mock.patch.dict(sys.modules, {"torch": fake_torch, "latent_transfer.pair": fake_pair}):
            with self.assertRaises(SystemExit) as caught:
                transfer.register_from_env(MapperRegistry(), self.root, {"LATENT_MAPPER": path})
        message = str(caught.exception.code)
        self.assertTrue(message.isascii() and message.isprintable(), message)


if __name__ == "__main__":
    unittest.main()
