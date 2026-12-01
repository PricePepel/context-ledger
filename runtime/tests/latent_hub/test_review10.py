"""T1d: regression tests for the findings of the Codex review, round 10 (docs/evals.md)."""
import os
import sys
import types
import unittest
from unittest import mock

from latent_hub import registry, serve
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import MODEL_A, MODEL_B
from tests.latent_hub.test_review6 import Base
from tests.latent_hub.test_store import make_symlink


class Direct(Base):
    def run_direct(self, path, state=None, hub=True):
        from latent_pool import transfer
        loads, pairs = [], []

        def load(source, **kwargs):
            loads.append(source)
            if state is None:
                raise OSError("stop here")
            return state

        class FakePair:
            def __init__(self, sender, receiver, device, checkpoint):
                pairs.append(checkpoint)
                self.checkpoint_id = "fake"

        fake_torch = types.SimpleNamespace(load=load, cuda=types.SimpleNamespace(is_available=lambda: False))
        fake_pair = types.ModuleType("latent_transfer.pair")
        fake_pair.TransferPair = FakePair
        with mock.patch.dict(sys.modules, {"torch": fake_torch, "latent_transfer.pair": fake_pair}):
            try:
                transfer.register_from_env(MapperRegistry(), self.root, dict({"LATENT_MAPPER": path}, **({"LATENT_HUB": self.folder} if hub else {})))
                message = None
            except SystemExit as error:
                message = str(error.code)
        return loads, pairs, message


class LinkThenParent(Direct):
    """Medium 1: `..` after a link is resolved after the link is followed."""

    @unittest.skipIf(sys.platform == "win32", "Windows folds `..` before it follows a link, so the path stays outside")
    def test_a_link_into_the_library_followed_by_parent_is_refused(self):
        os.makedirs(os.path.join(self.folder, "sub"))
        with open(os.path.join(self.folder, "mapper.pt"), "wb") as handle:
            handle.write(b"a library file")
        link = os.path.join(self.root, "link")
        if not make_symlink(os.path.join(self.folder, "sub"), link, True):
            self.skipTest("this OS account cannot make symbolic links")
        loads, _, message = self.run_direct(os.path.join(link, "..", "mapper.pt"))
        self.assertEqual(loads, [], "nothing in the library was read")
        self.assertIn("points into the LATENT_HUB library folder", message)


class ReadOnce(Direct):
    """Medium 2: the checkpoint is read once, and the model pair gets the state, not the path."""

    def test_the_pair_gets_the_state_and_nothing_loads_a_path(self):
        path = os.path.join(self.root, "mapper.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        state = {"sender": MODEL_A, "receiver": MODEL_B, "id": "x"}
        loads, pairs, message = self.run_direct(path, state, hub=False)   # on every system
        self.assertIsNone(message)
        self.assertEqual(len(loads), 1)
        self.assertNotIsInstance(loads[0], (str, bytes, os.PathLike), "torch.load got the bytes, not the path")
        self.assertEqual(loads[0].read(), b"checkpoint bytes")
        self.assertIs(pairs[0], state, "TransferPair got the state it would otherwise reopen the path for")

    @unittest.skipIf(sys.platform == "win32", "Windows refuses both settings together (round 11)")
    def test_a_path_swapped_into_the_library_after_the_read_is_refused(self):
        from latent_pool import transfer
        path = os.path.join(self.root, "mapper.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        calls = []
        real = transfer._resolved

        def moving(p):
            calls.append(p)
            if len(calls) >= 4:   # after the checks and the read: now it points into the library
                return os.path.join(self.folder, "mapper.pt")
            return real(p)

        with mock.patch.object(transfer, "_resolved", moving):
            loads, _, message = self.run_direct(path, {"sender": MODEL_A, "receiver": MODEL_B, "id": "x"})
        self.assertEqual(loads, [])
        self.assertIn("points into the LATENT_HUB library folder", message)


class MissingManifest(Base):
    """Low 5: the whole fixed sentence, whatever the package ships."""

    def test_the_fixed_sentence_with_its_prefix(self):
        with mock.patch.object(registry, "shipped_path", return_value=os.path.join(self.root, "absent.json")):
            with self.assertRaises(SystemExit) as caught:
                serve.register_hub_from_env(MapperRegistry(), dict(self.env, LATENT_HUB=self.folder))
        self.assertEqual(str(caught.exception.code), f"LATENT_HUB is set, but: {registry.NO_LIBRARY}")


if __name__ == "__main__":
    unittest.main()
