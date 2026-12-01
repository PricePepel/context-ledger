"""T1d E1 and E3: only safetensors files reach the runtime, and each names its hub, role and build."""
import io
import json
import os
import pickle
import re
import struct
import tempfile
import unittest
import zipfile

from latent_hub.library import LibraryError
from latent_hub.safetensors_file import FORMAT, check_header, parse, write
from latent_hub.store import load_part
from tests.latent_hub.fixtures import HUB, MODEL_A, cache_env, library, part_bytes, sha

try:
    import torch  # noqa: F401
    HAVE_TORCH = True
except ImportError:
    HAVE_TORCH = False

BUILD = "c" * 64


def raw(header, body=b""):
    text = json.dumps(header).encode() if not isinstance(header, bytes) else header
    return struct.pack("<Q", len(text)) + text + body


class Layout(unittest.TestCase):
    def refused(self, data, words="safetensors"):
        with self.assertRaises(LibraryError) as caught:
            parse(data)
        self.assertIn(words, str(caught.exception))

    def test_a_written_file_parses_back(self):
        data = part_bytes("encoder", BUILD)
        metadata, index = parse(data)
        self.assertEqual(metadata["hub"], HUB)
        self.assertEqual(index["weight"], ("F32", (2, 2), 0, 16))

    def test_a_pickle_is_refused_by_name(self):
        self.refused(pickle.dumps({"weight": [1.0, 2.0]}, protocol=2), "is a pickle")
        self.refused(pickle.dumps({"weight": [1.0, 2.0]}, protocol=5), "is a pickle")

    def test_a_torch_save_archive_is_refused_by_name(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:   # torch.save writes a zip holding data.pkl
            archive.writestr("archive/data.pkl", pickle.dumps({"weight": 1}))
        self.refused(buffer.getvalue(), "zip archive (what torch.save writes)")

    def test_broken_layouts_are_refused(self):
        good = {"w": {"dtype": "F32", "shape": [2], "data_offsets": [0, 8]}}
        cases = {
            "short": b"\x01\x00",
            "header past the end": struct.pack("<Q", 1000) + b"{}",
            "not an object": raw(b"[1, 2]"),
            "not JSON": raw(b"{not json}"),
            "repeated keys": raw(b'{"w": {"dtype": "F32", "shape": [2], "data_offsets": [0, 8]}, "w": '
                                 b'{"dtype": "F32", "shape": [2], "data_offsets": [0, 8]}}', b"\0" * 8),
            "gap": raw({"w": {"dtype": "F32", "shape": [1], "data_offsets": [4, 8]}}, b"\0" * 8),
            "overlap": raw({"a": {"dtype": "F32", "shape": [2], "data_offsets": [0, 8]},
                            "b": {"dtype": "F32", "shape": [1], "data_offsets": [4, 8]}}, b"\0" * 8),
            "data left over": raw(good, b"\0" * 12),
            "offsets past the data": raw({"w": {"dtype": "F32", "shape": [4], "data_offsets": [0, 16]}}, b"\0" * 8),
            "shape and size differ": raw({"w": {"dtype": "F32", "shape": [3], "data_offsets": [0, 8]}}, b"\0" * 8),
            "unknown dtype": raw({"w": {"dtype": "F8_E4M3", "shape": [8], "data_offsets": [0, 8]}}, b"\0" * 8),
            "extra entry field": raw({"w": {"dtype": "F32", "shape": [2], "data_offsets": [0, 8], "x": 1}}, b"\0" * 8),
            "metadata not text": raw({**good, "__metadata__": {"hub": 1}}, b"\0" * 8),
            "negative shape": raw({"w": {"dtype": "F32", "shape": [-2], "data_offsets": [0, 8]}}, b"\0" * 8),
        }
        for label, data in cases.items():
            with self.subTest(label):
                self.refused(data)
        parse(raw(good, b"\0" * 8))   # the control passes

    def test_deeply_nested_json_is_a_refusal_not_a_crash(self):
        deep = b'{"w": ' + b"[" * 200000 + b"]" * 200000 + b"}"
        self.refused(raw(deep))


class Header(unittest.TestCase):
    part = {"role": "encoder", "build": BUILD}

    def test_the_matching_header_passes(self):
        check_header({"format": FORMAT, "hub": HUB, "role": "encoder", "build": BUILD}, self.part, HUB)
        check_header({"format": FORMAT, "hub": HUB, "role": "encoder", "build": BUILD, "config": '{"dim": 4}'},
                     self.part, HUB)

    def test_a_mismatch_missing_or_extra_key_is_refused(self):
        good = {"format": FORMAT, "hub": HUB, "role": "encoder", "build": BUILD}
        cases = [dict(good, hub="other-hub"), dict(good, role="decoder"), dict(good, build="d" * 64),
                 dict(good, format="other"), {k: v for k, v in good.items() if k != "hub"},
                 {k: v for k, v in good.items() if k != "build"}, dict(good, sha256="0" * 64),
                 dict(good, config="[1]"), dict(good, config="not json")]
        for metadata in cases:
            with self.subTest(metadata=metadata):
                with self.assertRaises(LibraryError):
                    check_header(metadata, self.part, HUB)


class LoadPart(unittest.TestCase):
    """A file whose size and SHA-256 are in the manifest is still refused unless it is
    safetensors with the right header: the checksum is not a licence to unpickle."""

    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.env = cache_env(self.root)
        self.folder = os.path.join(self.root, "lib")
        os.makedirs(self.folder)

    def store(self, data, lib):
        part = next(p for p in lib._parts.values() if p["sha256"] == sha(data))
        with open(os.path.join(self.folder, part["sha256"] + ".part"), "wb") as handle:
            handle.write(data)
        return part

    def test_a_good_part_loads(self):
        lib, files, _ = library(self.env)
        part = self.store(next(iter(files.values())), lib)
        metadata, index, data = load_part(self.folder, part, HUB)
        self.assertEqual(metadata["role"], part["role"])

    def test_listed_pickle_and_zip_are_refused(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("archive/data.pkl", pickle.dumps({"weight": 1}))
        for evil, words in ((pickle.dumps({"weight": 1}, protocol=4), "pickle"), (buffer.getvalue(), "zip")):
            with self.subTest(words):
                lib, _, _ = library(self.env, {("encoder", MODEL_A): evil})
                part = self.store(evil, lib)
                with self.assertRaises(LibraryError) as caught:
                    load_part(self.folder, part, HUB)
                self.assertIn(words, str(caught.exception))

    def test_a_listed_file_with_another_header_is_refused(self):
        lib0, _, keys = library(self.env)
        for label, data in (("other hub", part_bytes("encoder", keys[MODEL_A], hub="other-hub")),
                            ("other role", part_bytes("decoder", keys[MODEL_A], extra={"config": "{}"})),
                            ("other build", part_bytes("encoder", "e" * 64)),
                            ("no build", part_bytes("encoder", keys[MODEL_A], drop=["build"])),
                            ("extra key", part_bytes("encoder", keys[MODEL_A], extra={"sha256": "0" * 64}))):
            with self.subTest(label):
                lib, _, _ = library(self.env, {("encoder", MODEL_A): data})
                part = self.store(data, lib)
                with self.assertRaises(LibraryError):
                    load_part(self.folder, part, HUB)


class NoUnsafeLoaders(unittest.TestCase):
    def test_latent_hub_never_calls_an_unpickling_loader(self):
        package = os.path.join(os.path.dirname(__file__), "..", "..", "latent_hub")
        pattern = re.compile(r"\btorch\.(jit\.)?load\b|\b(numpy|np)\.load\b|\bpickle\.|"
                             r"\b(import|from)\s+(pickle|cPickle|_pickle|dill|marshal|shelve|joblib|cloudpickle)\b")
        for name in sorted(os.listdir(package)):
            if name.endswith(".py"):
                with open(os.path.join(package, name), encoding="utf-8") as handle:
                    self.assertIsNone(pattern.search(handle.read()), f"{name} uses an unpickling loader")


@unittest.skipUnless(HAVE_TORCH, "torch is needed to make tensors")
class Tensors(unittest.TestCase):
    def test_tensors_equal_what_was_written(self):
        import torch
        from latent_hub.safetensors_file import tensors
        values = torch.arange(6, dtype=torch.float32).reshape(2, 3)
        halves = torch.tensor([1.5, -2.0], dtype=torch.bfloat16)
        data = write({"a": ("F32", [2, 3], struct.pack("<6f", *range(6))),
                      "b": ("BF16", [2], struct.pack("<2H", 0x3FC0, 0xC000)),   # 1.5 and -2.0
                      "empty": ("F32", [0], b"")}, {"format": FORMAT})
        out = tensors(data, parse(data)[1])
        self.assertTrue(torch.equal(out["a"], values))
        self.assertTrue(torch.equal(out["b"], halves))
        self.assertEqual(tuple(out["empty"].shape), (0,))


if __name__ == "__main__":
    unittest.main()
