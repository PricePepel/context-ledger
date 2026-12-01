"""T1d: regression tests for the findings of the Codex review, round 9 (docs/evals.md)."""
import os
import sys
import types
import unittest
from unittest import mock

from latent_hub import buildkey, download, serve
from latent_hub.library import LibraryError
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import MODEL_C, make_model
from tests.latent_hub.test_review6 import Base


class CaseAliases(Base):
    """Medium 1: a checkpoint name in another case gives no key (a case-insensitive volume
    would let the loader open it under the canonical name)."""

    def test_an_alias_of_a_checkpoint_name_gives_no_key(self):
        cache = self.env["HF_HUB_CACHE"]
        for alias in ("MODEL.SAFETENSORS.INDEX.JSON", "Model.safetensors"):
            with self.subTest(alias):
                files = make_model(cache, MODEL_C, revision="c" * 40)
                os.remove(os.path.join(files, "model.safetensors"))
                with open(os.path.join(files, "pytorch_model.bin"), "wb") as handle:
                    handle.write(b"bin weights")
                self.assertIsNotNone(buildkey.key_of(MODEL_C, self.env), "keyed as a .bin build")
                with open(os.path.join(files, alias), "w", encoding="utf-8") as handle:
                    handle.write('{"weight_map": {"w": "sub/model-00001.safetensors"}}')
                self.assertIsNone(buildkey.key_of(MODEL_C, self.env))
                os.remove(os.path.join(files, alias))


class DirectMapperOutsideTheLibrary(Base):
    """Medium 2: LATENT_MAPPER never reads a file inside LATENT_HUB."""

    def run_direct(self, path):
        from latent_pool import transfer
        loads = []

        def load(p, **kwargs):
            loads.append(p)
            raise OSError("stop here")

        fake_torch = types.SimpleNamespace(load=load, cuda=types.SimpleNamespace(is_available=lambda: False))
        fake_pair = types.ModuleType("latent_transfer.pair")
        fake_pair.TransferPair = object
        with mock.patch.dict(sys.modules, {"torch": fake_torch, "latent_transfer.pair": fake_pair}):
            with self.assertRaises(SystemExit) as caught:
                transfer.register_from_env(MapperRegistry(), self.root,
                                           {"LATENT_MAPPER": path, "LATENT_HUB": self.folder})
        return loads, str(caught.exception.code)

    def test_a_checkpoint_inside_the_library_is_refused_before_it_is_read(self):
        inside = [os.path.join(self.folder, "x.pt"), os.path.join(self.folder, "sub", "..", "x.pt"),
                  os.path.join(self.root, "other", "..", "lib", "x.pt")]
        if sys.platform == "win32":
            inside.append(os.path.join(self.folder.upper(), "x.pt"))
        for path in inside:
            with self.subTest(path):
                loads, message = self.run_direct(path)
                self.assertEqual(loads, [], "torch.load was never called")
                self.assertIn("points into the LATENT_HUB library folder", message)

    def test_a_checkpoint_elsewhere_is_read(self):
        os.makedirs(os.path.join(self.root, "lib-other"))
        path = os.path.join(self.root, "lib-other", "x.pt")
        with open(path, "wb") as handle:
            handle.write(b"checkpoint bytes")
        loads, message = self.run_direct(path)
        if sys.platform == "win32":   # no anchored open: both settings together are refused (round 11)
            self.assertEqual(loads, [])
            self.assertIn("cannot be set together", message)
        else:
            self.assertEqual(len(loads), 1)
            self.assertIn("not a usable mapper checkpoint", message)


class Lows(Base):
    def test_no_identity_on_both_observations_means_no_unlink(self):
        """Low 3: both the staged and the later stat report no identity; cleanup must not unlink."""
        real_stage, real_stat, real_unlink, unlinked = download._stage, os.stat, os.unlink, []

        def zero(info):
            fields = list(info[:10])
            fields[1] = 0
            return os.stat_result(fields)

        def stage(*args):
            out, name, staged = real_stage(*args)
            return out, name, zero(staged)

        def stat(path, *args, **kwargs):
            info = real_stat(path, *args, **kwargs)
            return zero(info) if os.path.basename(str(path)).startswith(".fetch-") else info

        def unlink(path, *args, **kwargs):
            if os.path.basename(str(path)).startswith(".fetch-"):
                unlinked.append(path)
            return real_unlink(path, *args, **kwargs)

        def boom(*args):
            raise LibraryError("early failure")

        with mock.patch.object(download, "_stage", stage), mock.patch.object(download.os, "stat", stat), \
                mock.patch.object(download.os, "unlink", unlink), mock.patch.object(download, "_download", boom), \
                self.assertRaises(LibraryError):
            self.pull()
        self.assertEqual(unlinked, [])

    def test_a_missing_manifest_is_said_before_the_model_list_is_checked(self):
        with self.assertRaises(SystemExit) as caught:
            serve.register_hub_from_env(MapperRegistry(), dict(self.env, LATENT_HUB=self.folder))
        self.assertIn("LATENT_HUB is set, but", str(caught.exception.code))


if __name__ == "__main__":
    unittest.main()
