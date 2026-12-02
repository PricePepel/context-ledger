"""T1d: regression tests for the findings of the Codex reviews, rounds 11 and 14 (docs/evals/T1d.md).

Round 11 found a race at open and a hard-link alias on the direct LATENT_MAPPER path; round 14
found a bind-mount alias. Since round 14, LATENT_MAPPER and LATENT_HUB set together are refused
on every system before the checkpoint is opened, which closes all three."""
import os
import unittest
from unittest import mock

from latent_pool import transfer
from tests.latent_hub.test_review10 import Direct


class BothSettingsTogether(Direct):
    def checkpoint(self):
        path = os.path.join(self.root, "outside.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        return path

    def test_refused_before_the_checkpoint_is_opened(self):
        path = self.checkpoint()
        real, opened = os.open, []

        def opener(name, *args, **kwargs):
            opened.append(name)
            return real(name, *args, **kwargs)

        with mock.patch.object(transfer.os, "open", opener):
            loads, _, message = self.run_direct(path)
        self.assertEqual((loads, opened), ([], []))
        self.assertIn("cannot be set together", message)

    def test_an_outside_checkpoint_with_a_library_alias_is_refused(self):
        path = self.checkpoint()
        os.link(path, os.path.join(self.folder, "alias.part"))   # as a bind mount or hard link would make it
        loads, _, message = self.run_direct(path)
        self.assertEqual(loads, [])
        self.assertIn("cannot be set together", message)

    def test_a_path_into_the_library_keeps_its_own_message(self):
        loads, _, message = self.run_direct(os.path.join(self.folder, "mapper.pt"))
        self.assertEqual(loads, [])
        self.assertIn("points into the LATENT_HUB library folder", message)


class WithoutALibrary(Direct):
    def test_a_hard_linked_checkpoint_still_loads(self):
        path = os.path.join(self.root, "outside.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        os.link(path, os.path.join(self.root, "second.pt"))
        loads, _, message = self.run_direct(path, state={"sender": "a/b", "receiver": "c/d", "id": "x"}, hub=False)
        self.assertEqual(len(loads), 1)
        self.assertIsNone(message)


if __name__ == "__main__":
    unittest.main()
