"""T1d: regression tests for the findings of the Codex review, round 7 (docs/evals/T1d.md)."""
import os
import stat
import sys
import types
import unittest
from unittest import mock

from latent_hub import buildkey, download, store
from latent_hub.library import LibraryError
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import MODEL_C, make_model
from tests.latent_hub.test_review6 import Base

HANDLES = download.LINK_RELATIVE and store.RELATIVE   # POSIX: everything goes through the folder's handle


class IndirectWeights(Base):
    """Medium 1: a snapshot whose weights the loader resolves from elsewhere has no key."""

    def test_an_adapter_config_or_external_weights_give_no_key(self):
        cache = self.env["HF_HUB_CACHE"]
        files = make_model(cache, MODEL_C, revision="c" * 40)
        self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env))
        with open(os.path.join(files, "adapter_config.json"), "w", encoding="utf-8") as handle:
            handle.write('{"base_model_name_or_path": "org/other-base"}')
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
        os.remove(os.path.join(files, "adapter_config.json"))
        config = {"num_hidden_layers": 4, "num_attention_heads": 4, "num_key_value_heads": 2, "hidden_size": 32,
                  "transformers_weights": "elsewhere/model.safetensors"}
        make_model(cache, MODEL_C, revision="c" * 40, config=config)
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env))


class StagingLifetime(Base):
    """Medium 2: on POSIX the staging file stays open until cleanup has checked it."""

    def test_the_staging_file_is_open_when_cleanup_checks_it(self):
        real_stage, real_discard, seen = download._stage, download._discard, []

        def stage(*args):
            staged = real_stage(*args)
            seen.append(staged[0])
            return staged

        def discard(*args):
            seen.append(seen[0].closed)
            return real_discard(*args)

        with mock.patch.object(download, "_stage", stage), mock.patch.object(download, "_discard", discard):
            self.pull()
        # POSIX keeps it open (no inode reuse); Windows must close it to rename it
        self.assertEqual(seen[1], not HANDLES)
        self.assertTrue(seen[0].closed, "closed once the pull is over")

    @unittest.skipUnless(HANDLES, "a file that is open cannot be renamed on Windows")
    def test_a_replacement_during_a_staging_failure_is_left(self):
        def failing(fd, mode="r", *args, **kwargs):
            [name] = self.staging_left()
            os.rename(os.path.join(self.folder, name), os.path.join(self.root, "moved"))
            with open(os.path.join(self.folder, name), "wb") as handle:
                handle.write(b"someone else's file")
            raise OSError("no file object")

        with mock.patch.object(download.os, "fdopen", failing), self.assertRaises(LibraryError):
            self.pull()
        [left] = self.staging_left()
        with open(os.path.join(self.folder, left), "rb") as handle:
            self.assertEqual(handle.read(), b"someone else's file")

    def test_an_uninspectable_staging_file_is_left_and_the_pull_fails(self):
        real = os.fstat

        def failing(fd):
            info = real(fd)
            if stat.S_ISREG(info.st_mode):
                raise OSError("cannot inspect")
            return info

        with mock.patch.object(download.os, "fstat", failing), self.assertRaises(LibraryError):
            self.pull()
        self.assertEqual(len(self.staging_left()), 1, "documented: a file it cannot identify is not removed")
        self.assertFalse(os.path.exists(self.target))


class RightAfterThePrimitive(Base):
    """Low: replacements and failures right after the link or rename are handled."""

    def primitive(self):
        return "link" if HANDLES else "rename"

    def test_a_replacement_of_the_staging_name_right_after_publication_is_left(self):
        real = getattr(os, self.primitive())

        def then_replace(src, dst, *args, **kwargs):
            real(src, dst, *args, **kwargs)
            path = os.path.join(self.folder, os.path.basename(src))
            if os.path.exists(path):
                os.rename(path, os.path.join(self.root, "moved-staging"))
            with open(path, "wb") as handle:
                handle.write(b"someone else's file")

        with mock.patch.object(download.os, self.primitive(), then_replace):
            try:
                self.pull()
            except LibraryError:
                pass   # POSIX: the moved name is a second link to the part, so the read-back refuses
        [left] = self.staging_left()
        with open(os.path.join(self.folder, left), "rb") as handle:
            self.assertEqual(handle.read(), b"someone else's file")

    def test_a_failed_inspection_right_after_publication_is_reported_as_such(self):
        real, failed = os.stat, []

        def failing(path, *args, **kwargs):
            if os.path.basename(str(path)) == self.name and not failed and os.path.lexists(self.target):
                failed.append(path)
                raise OSError("cannot inspect")
            return real(path, *args, **kwargs)

        with mock.patch.object(download.os, "stat", failing), self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertTrue(failed)
        self.assertIn("moved into place but could not be checked", str(caught.exception))
        self.assertTrue(os.path.exists(self.target), "the published entry is left")
        self.assertEqual(self.staging_left(), [])

    @unittest.skipUnless(HANDLES, "Windows has no folder handle to reuse")
    def test_the_read_back_uses_the_downloads_own_folder_handle(self):
        calls = []
        real = store._anchor

        def anchor(*args):
            calls.append(args)
            return real(*args)

        with mock.patch.object(store, "_anchor", anchor):
            self.pull()
        self.assertEqual(calls, [], "read_verified did not open the folder again")


class Escaping(Base):
    def test_the_escaped_path_and_message_are_both_in_the_error(self):
        from latent_pool import transfer
        esc = chr(0x1b)

        def fail(path, **kwargs):
            raise OSError(f"no such file: {path}")

        fake_torch = types.SimpleNamespace(load=fail, cuda=types.SimpleNamespace(is_available=lambda: False))
        fake_pair = types.ModuleType("latent_transfer.pair")
        fake_pair.TransferPair = object
        with mock.patch.dict(sys.modules, {"torch": fake_torch, "latent_transfer.pair": fake_pair}):
            with self.assertRaises(SystemExit) as caught:
                transfer.register_from_env(MapperRegistry(), self.root, {"LATENT_MAPPER": f"x{esc}y.pt"})
        message = str(caught.exception.code)
        self.assertIn(ascii(f"x{esc}y.pt")[1:-1], message, "the path, escaped")
        self.assertTrue(message.isascii() and message.isprintable(), "and the OS message too")


if __name__ == "__main__":
    unittest.main()
