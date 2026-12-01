"""T1d E4: the library folder is hardened against symbolic links, junctions and swaps."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from latent_hub import store
from latent_hub.library import LibraryError
from latent_hub.download import _fetch as fetch, pull_part
from latent_hub.store import check_folder, load_part, read_verified
from tests.latent_hub.fixtures import BASE, HUB, cache_env, library, serve_parts

WINDOWS = sys.platform == "win32"


def make_symlink(target, link, directory):
    try:
        os.symlink(target, link, target_is_directory=directory)
        return True
    except (OSError, NotImplementedError):   # Windows without developer mode or admin
        return False


def make_junction(target, link):
    """A directory junction; Windows lets any user make one with mklink /J."""
    result = subprocess.run(["cmd", "/c", "mklink", "/J", link, target], capture_output=True)
    return result.returncode == 0 and os.path.isdir(link)


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.env = cache_env(self.root)
        self.lib, self.files, _ = library(self.env)
        self.part = next(iter(self.lib._parts.values()))
        self.real = os.path.join(self.root, "real")
        os.makedirs(self.real)
        with open(os.path.join(self.real, self.part["sha256"] + ".part"), "wb") as handle:
            handle.write(self.files[self.part["sha256"]])



class Folder(Base):
    def assert_refused_everywhere(self, folder):
        for call in (lambda: check_folder(folder), lambda: read_verified(folder, self.part),
                     lambda: load_part(folder, self.part, HUB),
                     lambda: fetch(self.part, BASE, folder, serve_parts(self.lib, self.files)),
                     lambda: pull_part(self.part, BASE, folder, HUB, serve_parts(self.lib, self.files))):
            with self.assertRaises(LibraryError) as caught:
                call()
            self.assertIn("symbolic link or a junction", str(caught.exception))

    def test_the_real_folder_is_used(self):
        self.assertEqual(load_part(self.real, self.part, HUB)[2], self.files[self.part["sha256"]])

    @unittest.skipUnless(WINDOWS, "junctions are a Windows feature")
    def test_a_junction_folder_is_refused(self):
        link = os.path.join(self.root, "junction")
        self.assertTrue(make_junction(self.real, link), "mklink /J failed")
        self.addCleanup(os.rmdir, link)   # removes the junction, not its target
        self.assert_refused_everywhere(link)

    def test_a_symlinked_folder_is_refused(self):
        link = os.path.join(self.root, "link")
        if not make_symlink(self.real, link, True):
            self.skipTest("this OS account cannot make symbolic links")
        self.assert_refused_everywhere(link)

    def test_a_file_where_the_folder_belongs_is_refused(self):
        path = os.path.join(self.root, "file")
        open(path, "wb").close()
        with self.assertRaises(LibraryError):
            check_folder(path)

    def test_a_folder_under_home_is_expanded(self):
        with mock.patch.dict(os.environ, {"HOME": self.root, "USERPROFILE": self.root}):
            self.assertEqual(check_folder(os.path.join("~", "real")), os.path.abspath(self.real))

    def test_a_missing_folder_is_made_only_on_create(self):
        path = os.path.join(self.root, "new", "lib")
        with self.assertRaises(LibraryError):
            check_folder(path)
        self.assertEqual(check_folder(path, create=True), os.path.abspath(path))
        if not WINDOWS:
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o700)


class Part(Base):
    def target(self):
        return os.path.join(self.real, self.part["sha256"] + ".part")

    def test_a_part_that_is_a_symbolic_link_is_refused(self):
        elsewhere = os.path.join(self.root, "elsewhere.bin")
        os.replace(self.target(), elsewhere)
        if not make_symlink(elsewhere, self.target(), False):
            self.skipTest("this OS account cannot make symbolic links")
        with self.assertRaises(LibraryError) as caught:
            read_verified(self.real, self.part)
        self.assertIn("symbolic link", str(caught.exception))
        with self.assertRaises(LibraryError):   # fetch refuses to download over it, too
            fetch(self.part, BASE, self.real, serve_parts(self.lib, self.files))
        self.assertTrue(os.path.islink(self.target()))

    def test_a_part_with_a_second_hard_link_is_refused(self):
        os.link(self.target(), os.path.join(self.root, "second-name.bin"))
        with self.assertRaises(LibraryError) as caught:
            read_verified(self.real, self.part)
        self.assertIn("hard link", str(caught.exception))

    def test_a_part_swapped_between_lstat_and_open_is_refused(self):
        other = os.path.join(self.root, "other.bin")
        with open(other, "wb") as handle:
            handle.write(self.files[self.part["sha256"]])   # same bytes, another file
        real_open = os.open

        def swapping_open(path, flags, *args, **kwargs):
            if os.path.basename(str(path)) == os.path.basename(self.target()):   # a path, or a name with dir_fd
                os.replace(other, self.target())
            return real_open(path, flags, *args, **kwargs)

        with mock.patch.object(store.os, "open", swapping_open):
            with self.assertRaises(LibraryError) as caught:
                read_verified(self.real, self.part)
        self.assertIn("changed while it was opened", str(caught.exception))

    def test_a_part_not_named_safetensors_is_not_loaded(self):
        part = dict(self.part, file="encoder.bin")
        with self.assertRaises(LibraryError) as caught:
            load_part(self.real, part, HUB)
        self.assertIn("safetensors", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
