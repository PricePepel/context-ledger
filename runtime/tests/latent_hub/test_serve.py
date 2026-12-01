"""T1d E2 and E6: the runtime uses only the shipped manifest, registers verified routes on the
MapperRegistry, refuses the rest by name, and puts the hub id and part checksums in the receipt."""
import json
import os
import shutil
import tempfile
import unittest
from unittest import mock

from latent_hub import registry, serve
from latent_hub.library import LibraryError
from latent_pool import ApiError
from latent_pool.mappers import MapperRegistry
from tests.latent_hub.fixtures import (HUB, MODEL_A, MODEL_B, MODEL_C, cache_env, library, make_model, manifest,
                                       part_bytes, sha)


def fake_runner(route, parts, pins=None):
    def run(body):
        return {"mode": "transfer", "answer": "green", "answerVerified": False,
                "receipt": {"senderTokens": 5, "hub": "spoofed", "encoderSha256": "0" * 64}}
    return run


class Setup(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.env = cache_env(self.root)
        self.folder = os.path.join(self.root, "lib")
        os.makedirs(self.folder)
        self.env.update({"LATENT_HUB": self.folder, "LATENT_HUB_MODELS": f"{MODEL_A},{MODEL_B}"})

    def stock(self, files):
        for digest, data in files.items():
            with open(os.path.join(self.folder, digest + ".part"), "wb") as handle:
                handle.write(data)

    def body(self, sender=MODEL_A, receiver=MODEL_B):
        return {"sender": sender, "receiver": receiver, "question": "What colour is the door?", "text": "x"}


class Registration(Setup):
    def test_the_offered_route_is_served_with_the_hub_receipt(self):
        lib, files, keys = library(self.env)
        self.stock(files)
        mappers = MapperRegistry()
        served = serve.register_hub_from_env(mappers, self.env, library=lib, runner_factory=fake_runner)
        self.assertEqual(served, [(MODEL_A, MODEL_B)])
        receipt = mappers.transfer(self.body())["receipt"]
        route = lib.route(keys[MODEL_A], keys[MODEL_B])
        self.assertEqual(receipt["hub"], HUB)
        self.assertEqual(receipt["hubLibrary"], lib.label)
        self.assertEqual(receipt["routeKind"], "split")
        self.assertEqual(receipt["encoderSha256"], route["encoder"]["sha256"])
        self.assertEqual(receipt["decoderSha256"], route["decoder"]["sha256"])
        self.assertEqual((receipt["sender"], receipt["receiver"], receipt["senderTokens"]), (MODEL_A, MODEL_B, 5))

    def test_each_part_is_read_once_however_many_routes_use_it(self):
        make_model(self.env["HF_HUB_CACHE"], MODEL_C, revision="c" * 40, weights=b"weights of C")
        lib, files, keys = library(self.env, models=(MODEL_A, MODEL_B, MODEL_C),
                                   routes=((MODEL_A, MODEL_B), (MODEL_A, MODEL_C), (MODEL_C, MODEL_B)))
        self.stock(files)
        calls, real = [], serve.load_part

        def counting(folder, part, hub):
            calls.append(part["sha256"])
            return real(folder, part, hub)

        with mock.patch.object(serve, "load_part", counting):
            served = serve.register_library(MapperRegistry(), lib, self.folder, keys, fake_runner)
        self.assertEqual(len(served), 3)   # A's encoder and B's decoder each serve two routes
        self.assertEqual(len(calls), 4)
        self.assertEqual(len(set(calls)), 4)

    def test_the_unmeasured_direction_answers_501_with_the_librarys_sentence(self):
        lib, files, _ = library(self.env)
        self.stock(files)
        mappers = MapperRegistry()
        serve.register_hub_from_env(mappers, self.env, library=lib, runner_factory=fake_runner)
        with self.assertRaises(ApiError) as caught:
            mappers.transfer(self.body(MODEL_B, MODEL_A))
        self.assertEqual(caught.exception.status, 501)
        self.assertIn(MODEL_B, caught.exception.message)
        self.assertIn("nobody measured", caught.exception.message)
        listing = mappers.listing()
        self.assertEqual([p["sender"] for p in listing["refused"]], [MODEL_B])

    def test_without_a_runner_a_verified_route_says_the_runner_is_missing(self):
        lib, files, _ = library(self.env)
        self.stock(files)
        mappers = MapperRegistry()
        serve.register_hub_from_env(mappers, self.env, library=lib)
        with self.assertRaises(ApiError) as caught:
            mappers.transfer(self.body())
        self.assertEqual(caught.exception.status, 501)
        self.assertIn("verified", caught.exception.message)

    def test_a_part_that_fails_a_check_leaves_its_route_refused(self):
        lib0, _, keys = library(self.env)
        cases = {"missing": None, "pickle-shaped": b"\x80\x04not really", "other hub":
                 part_bytes("encoder", keys[MODEL_A], hub="other-hub")}
        for label, data in cases.items():
            with self.subTest(label):
                shutil.rmtree(self.folder)
                os.makedirs(self.folder)
                lib, files, _ = library(self.env, {("encoder", MODEL_A): data} if data else None)
                if data is None:
                    files = {d: b for d, b in files.items() if d != lib._parts[("encoder", keys[MODEL_A])]["sha256"]}
                self.stock(files)
                mappers = MapperRegistry()
                self.assertEqual(serve.register_hub_from_env(mappers, self.env, library=lib,
                                                             runner_factory=fake_runner), [])
                with self.assertRaises(ApiError) as caught:
                    mappers.transfer(self.body())
                self.assertEqual(caught.exception.status, 501)
                self.assertIn("encoder", caught.exception.message)

    def test_a_model_missing_from_the_cache_is_refused_by_name(self):
        lib, files, _ = library(self.env)
        self.stock(files)
        self.env["LATENT_HUB_MODELS"] = f"{MODEL_A},org-test/absent-test"
        mappers = MapperRegistry()
        serve.register_hub_from_env(mappers, self.env, library=lib, runner_factory=fake_runner)
        with self.assertRaises(ApiError) as caught:
            mappers.transfer(self.body(MODEL_A, "org-test/absent-test"))
        self.assertIn("org-test/absent-test is not in the local model cache", caught.exception.message)

    def test_bad_settings_stop_the_runtime(self):
        lib, _, _ = library(self.env)
        for models in ("", MODEL_A, f"{MODEL_A},{MODEL_A}", f"{MODEL_A},bad name"):
            with self.subTest(models=models), self.assertRaises(SystemExit):
                serve.register_hub_from_env(MapperRegistry(), dict(self.env, LATENT_HUB_MODELS=models), library=lib)
        with self.assertRaises(SystemExit):
            serve.register_hub_from_env(MapperRegistry(), dict(self.env, LATENT_HUB=os.path.join(self.root, "none")),
                                        library=lib)
        self.assertIsNone(serve.register_hub_from_env(MapperRegistry(), {}))


class ThroughTheServer(Setup):
    def test_get_latent_mappers_lists_routes_and_refusals(self):
        from tests.helpers import FakeVllm, Service
        lib, files, _ = library(self.env)
        self.stock(files)
        mappers = MapperRegistry()
        serve.register_hub_from_env(mappers, self.env, library=lib, runner_factory=fake_runner)
        fake = FakeVllm()
        self.addCleanup(fake.close)
        service = Service(fake.url, registry=mappers)
        self.addCleanup(service.close)
        status, payload = service.request("GET", "/latent/mappers")
        self.assertEqual(status, 200)
        self.assertEqual([p["name"].split(" (")[0] for p in payload["pairs"]], [f"{MODEL_A} -> {MODEL_B}"])
        self.assertEqual([(p["sender"], p["receiver"]) for p in payload["refused"]], [(MODEL_B, MODEL_A)])
        status, payload = service.request("POST", "/latent/transfer", self.body())
        self.assertEqual((status, payload["receipt"]["hub"]), (200, HUB))

    def test_the_server_calls_the_hub_registration(self):
        import inspect
        from latent_pool import server
        self.assertIn("register_hub_from_env(server.registry, os.environ)", inspect.getsource(server.main))


class ShippedOnly(Setup):
    """Ruslan's rule 2: the runtime's checksums come from the manifest in the package."""

    def test_a_manifest_in_the_library_folder_is_ignored(self):
        lib, files, keys = library(self.env)
        # Other weights in a well-formed file for this hub, role and build: a hostile manifest
        # beside the parts lists its checksum. The shipped manifest does not, so it is refused.
        evil = part_bytes("encoder", keys[MODEL_A], extra={"config": '{"other": "weights"}'})
        hostile, _, _ = manifest(self.env, {("encoder", MODEL_A): evil})
        with open(os.path.join(self.folder, "manifest.json"), "w", encoding="utf-8") as handle:
            json.dump(hostile, handle)
        self.stock({d: b for d, b in files.items() if d != lib._parts[("encoder", keys[MODEL_A])]["sha256"]})
        self.stock({sha(evil): evil})
        # The production path: no library argument, so the runtime reads registry.shipped(),
        # pointed here at a package manifest that lists the good parts.
        body, _, _ = manifest(self.env)
        package_file = os.path.join(self.root, "package-manifest.json")
        with open(package_file, "w", encoding="utf-8") as handle:
            json.dump(body, handle)
        mappers = MapperRegistry()
        with mock.patch.object(registry, "shipped_path", return_value=package_file):
            self.assertEqual(serve.register_hub_from_env(mappers, self.env, runner_factory=fake_runner), [])
        with self.assertRaises(ApiError) as caught:
            mappers.transfer(self.body())
        self.assertIn("not in the library folder", caught.exception.message)
        # Control: under the hostile manifest the same folder would have served the route.
        from latent_hub.library import Library
        self.assertEqual(serve.register_hub_from_env(MapperRegistry(), self.env, library=Library(hostile),
                                                     runner_factory=fake_runner), [(MODEL_A, MODEL_B)])

    def test_shipped_reads_only_the_package_file(self):
        package = os.path.dirname(os.path.abspath(registry.__file__))
        self.assertEqual(registry.shipped_path(), os.path.join(package, "manifest.json"))
        self.assertFalse(os.path.exists(registry.shipped_path()), "no parts are published yet")
        with self.assertRaises(registry.NoLibrary) as caught:
            registry.shipped()
        self.assertEqual(str(caught.exception), registry.NO_LIBRARY)

    def test_the_runtime_stops_when_the_package_ships_no_manifest(self):
        with self.assertRaises(SystemExit) as caught:
            serve.register_hub_from_env(MapperRegistry(), self.env)
        self.assertIn(registry.NO_LIBRARY, str(caught.exception))

    def test_a_shipped_manifest_is_read_with_its_own_checks(self):
        body, files, _ = manifest(self.env)
        path = os.path.join(self.root, "manifest.json")
        for text, error in ((json.dumps(body), None), ('{"schema": 1, "schema": 1}', LibraryError), ("[", LibraryError)):
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(text)
            with self.subTest(text=text[:20]), mock.patch.object(registry, "shipped_path", return_value=path):
                if error:
                    self.assertRaises(error, registry.shipped)
                else:
                    self.assertEqual(registry.shipped().hub["id"], HUB)


if __name__ == "__main__":
    unittest.main()
