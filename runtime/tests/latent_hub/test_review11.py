"""T1d: regression tests for the findings of the Codex review, round 11 (docs/evals.md)."""
import os
import sys
import unittest
from unittest import mock

from latent_pool import transfer
from tests.latent_hub.test_review10 import Direct
from tests.latent_hub.test_store import make_symlink

POSIX_ONLY = unittest.skipUnless(transfer.ANCHORED, "anchored opening is POSIX; Windows refuses both settings")


class AnchoredOpen(Direct):
    """Medium 1: what is checked is what is opened, even if every path observation says
    the path is fine (a change that lasts only while the file is opened)."""

    def setUp(self):
        super().setUp()
        with open(os.path.join(self.folder, "mapper.pt"), "wb") as handle:
            handle.write(b"a library file")

    @POSIX_ONLY
    def test_a_link_on_the_way_is_never_followed(self):
        link = os.path.join(self.root, "lnk")
        if not make_symlink(self.folder, link, True):
            self.skipTest("this OS account cannot make symbolic links")
        claimed = os.path.join(os.path.realpath(self.root), "lnk", "mapper.pt")
        # Both path observations are made to agree that the path is plain and outside the
        # library, as they would for a link that exists only while the file is opened.
        with mock.patch.object(transfer, "_resolved", lambda p: claimed if p in (claimed, "x") else os.path.realpath(p)), \
                mock.patch.object(transfer, "inside_library", return_value=False):
            loads, _, message = self.run_direct("x")
        self.assertEqual(loads, [], "the library file was not read")
        self.assertIn("not a usable mapper checkpoint", message)

    @POSIX_ONLY
    def test_the_library_folder_on_the_way_is_refused_by_identity(self):
        inside = os.path.join(os.path.realpath(self.folder), "mapper.pt")
        with mock.patch.object(transfer, "inside_library", return_value=False):
            loads, _, message = self.run_direct(inside)
        self.assertEqual(loads, [])
        self.assertIn("points into the LATENT_HUB library folder", message)

    @POSIX_ONLY
    def test_every_component_is_opened_relative_and_without_following_links(self):
        path = os.path.join(self.root, "outside.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        real, calls = os.open, []

        def opener(name, flags, *args, **kwargs):
            calls.append((name, flags, kwargs.get("dir_fd")))
            return real(name, flags, *args, **kwargs)

        with mock.patch.object(transfer.os, "open", opener):
            loads, _, _ = self.run_direct(path, state={"sender": "a/b", "receiver": "c/d", "id": "x"})
        self.assertEqual(len(loads), 1)
        self.assertEqual(calls[0][0], os.sep)
        for name, flags, dir_fd in calls[1:]:
            self.assertIsNotNone(dir_fd, name)
            self.assertTrue(flags & os.O_NOFOLLOW, name)


class HardLinks(Direct):
    """Medium 2: a checkpoint with a second name (possibly a library entry) is refused."""

    @POSIX_ONLY
    def test_an_outside_checkpoint_with_a_library_alias_is_refused(self):
        path = os.path.join(self.root, "outside.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        os.link(path, os.path.join(self.folder, "alias.part"))
        loads, _, message = self.run_direct(path)
        self.assertEqual(loads, [])
        self.assertIn("more than one hard link", message)

    def test_without_a_library_a_hard_linked_checkpoint_still_loads(self):
        path = os.path.join(self.root, "outside.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        os.link(path, os.path.join(self.root, "second.pt"))
        loads, _, message = self.run_direct(path, state={"sender": "a/b", "receiver": "c/d", "id": "x"}, hub=False)
        self.assertEqual(len(loads), 1)
        self.assertIsNone(message)


class WindowsFailsClosed(Direct):
    @unittest.skipIf(transfer.ANCHORED, "POSIX opens anchored instead")
    def test_both_settings_together_are_refused_before_reading(self):
        path = os.path.join(self.root, "outside.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        loads, _, message = self.run_direct(path)
        self.assertEqual(loads, [])
        self.assertIn("cannot be set together", message)


if __name__ == "__main__":
    unittest.main()
