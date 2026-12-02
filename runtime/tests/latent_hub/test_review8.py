"""T1d: regression tests for the findings of the Codex review, round 8 (docs/evals/T1d.md)."""
import json
import os
import unittest
from unittest import mock

from latent_hub import buildkey, download, store
from latent_hub.library import LibraryError
from tests.latent_hub.fixtures import HUB, MODEL_C, make_model
from tests.latent_hub.test_review6 import Base
from tests.latent_hub.test_review7 import HANDLES

PRIMITIVE = "link" if HANDLES else "rename"
RENAME = os.rename   # the real one, for the tests that patch it
CONFIG = {"num_hidden_layers": 4, "num_attention_heads": 4, "num_key_value_heads": 2, "hidden_size": 32}


class IndirectLayouts(Base):
    """Medium 1 (and low 6): each indirect layout alone gives no key."""

    def test_each_indirect_layout_alone_gives_no_key(self):
        cache = self.env["HF_HUB_CACHE"]
        for case in ("adapter_config.json", "transformers_weights", "configuration_files"):
            with self.subTest(case):
                files = make_model(cache, MODEL_C, revision="c" * 40, config=CONFIG)
                self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env))
                if case.endswith(".json"):
                    with open(os.path.join(files, case), "w", encoding="utf-8") as handle:
                        handle.write('{"base_model_name_or_path": "org/other-base"}')
                else:
                    value = ["config.4.0.0.json"] if case == "configuration_files" else "other.safetensors"
                    make_model(cache, MODEL_C, revision="c" * 40, config=dict(CONFIG, **{case: value}))
                self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
                if case.endswith(".json"):
                    os.remove(os.path.join(files, case))

    def test_a_versioned_config_that_disagrees_gives_no_key(self):
        files = make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40,
                           config=dict(CONFIG, configuration_files=["config.4.0.0.json"]))
        with open(os.path.join(files, "config.4.0.0.json"), "w", encoding="utf-8") as handle:
            json.dump(dict(CONFIG, num_hidden_layers=8), handle)
        self.assertIsNone(buildkey.key_of(MODEL_C, self.env), "the shape the loader uses is not known")


class SwapBeforePublication(Base):
    """Medium 2: an entry swapped in at the staging name just before the link or rename is
    published by name (the documented residual race), reported, left, and never loaded."""

    def test_a_swap_before_the_primitive_fails_the_pull_and_never_loads(self):
        real = getattr(os, PRIMITIVE)

        def swap_then(src, dst, *args, **kwargs):
            path = os.path.join(self.folder, os.path.basename(src))
            RENAME(path, os.path.join(self.root, "moved-staging"))
            data = bytearray(self.files[self.part["sha256"]])
            data[-1] ^= 1   # same size, other bytes
            with open(path, "wb") as handle:
                handle.write(data)
            return real(src, dst, *args, **kwargs)

        with mock.patch.object(download.os, PRIMITIVE, swap_then), self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertIn("took the downloaded file's place", str(caught.exception))
        self.assertTrue(os.path.exists(self.target), "left for the user to remove")
        with self.assertRaises(LibraryError):
            store.load_part(self.folder, self.part, HUB)


class CleanupSafety(Base):
    def test_no_file_identity_means_no_removal(self):
        """Low 3: a file system without file identities gets no cleanup."""
        real = download._stage

        def stage(*args):
            out, name, staged = real(*args)
            fields = list(staged[:10])
            fields[1] = 0   # st_ino
            return out, name, os.stat_result(fields)

        with mock.patch.object(download, "_stage", stage), self.assertRaises(LibraryError):
            self.pull()
        self.assertEqual(len(self.staging_left()), 1, "nothing is removed without an identity to check")
        self.assertFalse(os.path.exists(self.target))

    def test_a_failed_close_neither_skips_cleanup_nor_hides_the_first_error(self):
        """Low 4."""
        real = download._stage

        class FailingClose:
            def __init__(self, inner):
                self.inner = inner

            def __getattr__(self, name):
                return getattr(self.inner, name)

            def close(self):
                was_open = not self.inner.closed
                self.inner.close()
                if was_open:
                    raise OSError("flush failed: disk full")

        def stage(*args):
            out, name, staged = real(*args)
            return FailingClose(out), name, staged

        def boom(*args):
            raise LibraryError("the first error")

        with mock.patch.object(download, "_stage", stage), mock.patch.object(download, "_download", boom), \
                self.assertRaises(LibraryError) as caught:
            self.pull()
        self.assertEqual(str(caught.exception), "the first error")
        self.assertEqual(self.staging_left(), [])


class Lifetimes(Base):
    """Low 6: the lifetime assertions at the exact call that matters."""

    @unittest.skipIf(HANDLES, "Windows only")
    def test_the_staging_file_is_closed_at_the_rename(self):
        real_stage, real_rename, seen = download._stage, os.rename, []

        def stage(*args):
            staged = real_stage(*args)
            seen.append(staged[0])
            return staged

        def rename(src, dst, *args, **kwargs):
            seen.append(seen[0].closed)
            return real_rename(src, dst, *args, **kwargs)

        with mock.patch.object(download, "_stage", stage), mock.patch.object(download.os, "rename", rename):
            self.pull()
        self.assertEqual(seen[1:], [True])

    @unittest.skipUnless(HANDLES, "POSIX only")
    def test_the_descriptor_is_open_when_a_staging_failure_cleans_up(self):
        real_open, real_discard, fds, seen = os.open, download._discard, [], []

        def opener(path, *args, **kwargs):
            fd = real_open(path, *args, **kwargs)
            if str(path).startswith(".fetch-"):
                fds.append(fd)
            return fd

        def discard(*args):
            try:
                os.fstat(fds[0])
                seen.append(True)
            except OSError:
                seen.append(False)
            return real_discard(*args)

        def failing(fd, mode="r", *args, **kwargs):
            raise OSError("no file object")

        with mock.patch.object(download.os, "open", opener), mock.patch.object(download, "_discard", discard), \
                mock.patch.object(download.os, "fdopen", failing), self.assertRaises(LibraryError):
            self.pull()
        self.assertEqual(seen, [True])
        self.assertEqual(self.staging_left(), [])

    def test_a_replacement_right_after_publication_has_the_platform_outcome(self):
        real = getattr(os, PRIMITIVE)

        def then_replace(src, dst, *args, **kwargs):
            real(src, dst, *args, **kwargs)
            path = os.path.join(self.folder, os.path.basename(src))
            if os.path.exists(path):
                RENAME(path, os.path.join(self.root, "moved-staging"))
            with open(path, "wb") as handle:
                handle.write(b"someone else's file")

        with mock.patch.object(download.os, PRIMITIVE, then_replace):
            if HANDLES:   # the moved name is a second link to the part: the read-back refuses
                with self.assertRaises(LibraryError):
                    self.pull()
            else:         # the rename took the staging name away: the pull succeeds
                self.pull()
        [left] = self.staging_left()
        with open(os.path.join(self.folder, left), "rb") as handle:
            self.assertEqual(handle.read(), b"someone else's file")


if __name__ == "__main__":
    unittest.main()
