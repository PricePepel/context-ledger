"""T1d E2 and E7: the pull command, against a fake server; checksums only from our manifest."""
import io
import os
import shutil
import tempfile
import unittest
from contextlib import redirect_stderr

from latent_hub import pull, registry
from latent_hub.download import part_url
from tests.latent_hub.fixtures import (BASE, MODEL_A, MODEL_B, FakeServer, cache_env, library, part_bytes,
                                       serve_parts, sha)


class Pull(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.env = cache_env(self.root)
        self.folder = os.path.join(self.root, "lib")
        self.lib, self.files, self.keys = library(self.env)

    def run_pull(self, *extra, server=None, lib=None):
        out = io.StringIO()
        argv = ["--model", MODEL_A, "--model", MODEL_B, "--from", BASE, "--folder", self.folder, *extra]
        code = pull.run(argv, self.env, out, library=lib or self.lib, opener=server or serve_parts(self.lib, self.files))
        return code, out.getvalue()

    def stored(self):
        return sorted(os.listdir(self.folder)) if os.path.isdir(self.folder) else []

    def test_without_yes_nothing_is_downloaded(self):
        server = serve_parts(self.lib, self.files)
        code, text = self.run_pull(server=server)
        self.assertEqual(code, 0)
        self.assertIn("Run again with --yes", text)
        self.assertEqual(server.log, [])
        self.assertEqual(self.stored(), [])

    def test_with_yes_the_route_parts_are_stored_under_their_sha256(self):
        code, text = self.run_pull("--yes")
        self.assertEqual(code, 0, text)
        route = self.lib.route(self.keys[MODEL_A], self.keys[MODEL_B])
        expected = sorted(route[role]["sha256"] + ".part" for role in ("encoder", "decoder"))
        self.assertEqual(self.stored(), expected)   # only the parts an offered route uses
        code, _ = self.run_pull("--yes", server=FakeServer({}))
        self.assertEqual(code, 0, "parts already there are not downloaded again")

    def test_a_part_that_matches_its_checksum_but_not_its_header_is_deleted(self):
        bad = part_bytes("encoder", self.keys[MODEL_A], hub="other-hub")
        lib, files, _ = library(self.env, {("encoder", MODEL_A): bad})
        code, text = self.run_pull("--yes", server=serve_parts(lib, files), lib=lib)
        self.assertEqual(code, 1)
        self.assertIn("another hub", text)
        self.assertNotIn(sha(bad) + ".part", self.stored())
        self.assertEqual(len(self.stored()), 1, "the good decoder is kept")

    def test_the_server_cannot_supply_its_own_checksums(self):
        """Other bytes, with a manifest and a .sha256 file on the server that agree with them."""
        route = self.lib.route(self.keys[MODEL_A], self.keys[MODEL_B])
        encoder = route["encoder"]
        other = part_bytes("encoder", self.keys[MODEL_A], extra={"config": '{"other": "weights"}'})
        url = part_url(BASE, encoder)
        server = serve_parts(self.lib, self.files)
        server.routes.update({url: other, url + ".sha256": sha(other).encode(),
                              BASE + "/manifest.json": b'{"parts": [{"sha256": "%s"}]}' % sha(other).encode()})
        code, text = self.run_pull("--yes", server=server)
        self.assertEqual(code, 1)
        self.assertRegex(text, "(larger than|does not match) the manifest")
        self.assertNotIn(encoder["sha256"] + ".part", self.stored())
        self.assertNotIn(sha(other) + ".part", self.stored())
        asked = set(server.log)
        self.assertEqual(asked, {url, part_url(BASE, route["decoder"])}, "only the parts' own addresses")

    def test_the_command_takes_no_manifest(self):
        options = {option for action in pull.parser()._actions for option in action.option_strings}
        self.assertEqual(options, {"-h", "--help", "--model", "--from", "--folder", "--yes"})
        for flag in ("--manifest", "--manifest-url", "--checksums", "--mani"):
            with self.subTest(flag), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                pull.parser().parse_args(["--model", MODEL_A, "--from", BASE, flag, "x"])

    def test_without_a_shipped_manifest_the_command_says_so(self):
        out = io.StringIO()
        code = pull.run(["--model", MODEL_A, "--from", BASE, "--folder", self.folder], self.env, out)
        self.assertEqual(code, 2)
        self.assertIn(registry.NO_LIBRARY, out.getvalue())

    def test_refusals_and_escaping(self):
        code, text = self.run_pull("--yes", server=FakeServer({}))
        self.assertEqual(code, 1)
        self.assertIn("the download failed", text)
        out = io.StringIO()
        code = pull.run(["--model", "org-test/absent-test", "--from", BASE, "--folder", self.folder],
                        self.env, out, library=self.lib, opener=FakeServer({}))
        self.assertEqual(code, 1)
        self.assertIn("not in the local model cache", out.getvalue())
        out = io.StringIO()
        code = pull.run(["--model", MODEL_A, "--from", "http://plain.example.invalid", "--folder", self.folder],
                        self.env, out, library=self.lib, opener=FakeServer({}))
        self.assertEqual(code, 2)
        self.assertIn("https only", out.getvalue())
        self.assertEqual(pull.visible("a" + chr(0x1B) + "b" + chr(0x202E)), "a\\u001bb\\u202e")


if __name__ == "__main__":
    unittest.main()
