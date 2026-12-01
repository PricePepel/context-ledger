"""Synthetic test data for T1d: a Hugging Face cache, safetensors parts, a manifest, a server.

Nothing here is real: model names end in -test, every byte is made up, and the "server"
is an opener function that never touches the network.
"""
import hashlib
import io
import json
import os
import struct
import urllib.error

from latent_hub import buildkey
from latent_hub.library import Library, build_key
from latent_hub.safetensors_file import FORMAT, write

HUB = "hub-test-1"
MODEL_A = "org-test/sender-test"
MODEL_B = "org-test/receiver-test"
MODEL_C = "org-test/third-test"
BASE = "https://files.example.invalid/mappers"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def make_model(cache, model, revision="a" * 40, weights=b"weights", tokenizer=b"{}", config=None):
    """A cached model as from_pretrained finds it: refs/main and a snapshot folder."""
    folder = os.path.join(cache, "models--" + model.replace("/", "--"))
    os.makedirs(os.path.join(folder, "refs"), exist_ok=True)
    with open(os.path.join(folder, "refs", "main"), "w", encoding="ascii") as handle:
        handle.write(revision)
    files = os.path.join(folder, "snapshots", revision)
    os.makedirs(files, exist_ok=True)
    config = config or {"num_hidden_layers": 4, "num_attention_heads": 4, "num_key_value_heads": 2, "hidden_size": 32}
    for name, data in (("model.safetensors", weights), ("tokenizer.json", tokenizer),
                       ("config.json", json.dumps(config).encode())):
        with open(os.path.join(files, name), "wb") as handle:
            handle.write(data)
    return files


def cache_env(root):
    """Two cached models and the env that points the runtime at them."""
    cache = os.path.join(root, "hf")
    make_model(cache, MODEL_A, weights=b"weights of A")
    make_model(cache, MODEL_B, revision="b" * 40, weights=b"weights of B")
    return {"HF_HUB_CACHE": cache}


def part_bytes(role, build, hub=HUB, extra=None, drop=None):
    """A small valid safetensors part whose header names its hub, role and build."""
    metadata = {"format": FORMAT, "hub": hub, "role": role, "build": build, **(extra or {})}
    for key in drop or ():
        metadata.pop(key)
    values = struct.pack("<4f", 1.0, 2.0, 3.0, 4.0)
    return write({"weight": ("F32", [2, 2], values)}, metadata)


def part_record(role, build, data, gate="passed"):
    return {"role": role, "build": build, "file": f"{role}-{build[:8]}.safetensors", "sha256": sha(data),
            "bytes": len(data), "gate": gate, "card": "T1d-test"}


def manifest(env, overrides=None, models=(MODEL_A, MODEL_B), routes=((MODEL_A, MODEL_B),)):
    """(manifest dict, {sha256: bytes}) for a split hub over the two cached models.
    Route A -> B is measured and passed; B -> A was never measured. overrides maps
    (role, model) to the bytes to list instead of a good part."""
    overrides = overrides or {}
    builds, parts, files = {}, [], {}
    keys = {}
    for model in models:
        fields = buildkey.describe(model, env)
        key = build_key(fields["model"], fields["revision"], fields["weights"], fields["quantisation"],
                        fields["kvDtype"], fields["tokenizer"], fields["shape"])
        fields.pop("snapshot")
        builds[key] = dict(fields, licence="test-only")
        keys[model] = key
        for role in ("encoder", "decoder"):
            data = overrides.get((role, model), part_bytes(role, key))
            parts.append(part_record(role, key, data))
            files[sha(data)] = data
    body = {"schema": 1, "library": "test-library", "version": "0.0.1",
            "hub": {"id": HUB, "kind": "split", "slots": 2, "dim": 4, "alignment": 2, "maxTokens": 256,
                    "document": "docs/mapper-hub.md"},
            "builds": builds, "parts": parts,
            "routes": [{"sender": keys[sender], "receiver": keys[receiver], "status": "passed", "f1": 0.5,
                        "card": "T1d-test"} for sender, receiver in routes],
            "canary": {"passage": "The test door is green.", "question": "What colour is the door?",
                       "expect": "green"}}
    return body, files, keys


def library(env, overrides=None, **more):
    body, files, keys = manifest(env, overrides, **more)
    return Library(body), files, keys


class FakeServer:
    """An opener that serves `routes` ({url: bytes}) and logs every address asked for."""

    def __init__(self, routes):
        self.routes, self.log = dict(routes), []

    def __call__(self, url, timeout):
        self.log.append(url)
        if url not in self.routes:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        return io.BytesIO(self.routes[url])


def serve_parts(lib, files):
    """A FakeServer holding every part of `lib` at its address under BASE."""
    from latent_hub.download import part_url
    routes = {}
    for key in lib.builds:
        for role in ("encoder", "decoder"):
            part = lib._parts.get((role, key))
            if part:
                routes[part_url(BASE, part)] = files[part["sha256"]]
    return FakeServer(routes)
