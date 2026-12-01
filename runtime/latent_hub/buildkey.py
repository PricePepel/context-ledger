"""Build keys of the models the runtime loads, from their files. Standard library.

`from_pretrained(<model id>)` reads the model from the local Hugging Face cache:
<cache>/models--<org>--<name>/refs/main names the revision, and snapshots/<revision>/ holds
its files. The key (library.build_key) is computed from those same files: the SHA-256 of
every weights file and tokenizer file, the shape in config.json, how the weights are
loaded and the cache type. So a mapper is only offered for the exact files that run.

Nothing is downloaded. A model that is not in the cache has no key, and its routes are
refused by name. Hashing reads every weights file once at startup (seconds per GB).
"""
import hashlib
import json
import os
import re

from .library import FILE, LibraryError, NAME, build_key

TOKENIZER_FILES = ("tokenizer.json", "tokenizer_config.json", "tokenizer.model", "vocab.json", "vocab.txt",
                   "merges.txt", "special_tokens_map.json", "added_tokens.json", "spiece.model")
REVISION = re.compile(r"[0-9a-f]{40}")
LOAD_DTYPE = "bf16"    # latent_transfer.pair.load_model loads in bfloat16
KV_DTYPE = "bf16"      # and the transformers cache keeps that type
MAX_CONFIG_BYTES = 1 << 20


def cache_root(env):
    """The Hugging Face hub cache folder the runtime's from_pretrained reads."""
    if env.get("HF_HUB_CACHE"):
        return env["HF_HUB_CACHE"]
    if env.get("HF_HOME"):
        return os.path.join(env["HF_HOME"], "hub")
    return os.path.join(os.path.expanduser("~"), ".cache", "huggingface", "hub")


def snapshot(model, env):
    """(revision, snapshot folder) of a cached model, or None when it is not in the cache."""
    if not isinstance(model, str) or not NAME.fullmatch(model) or model.count("/") != 1 or ".." in model:
        return None
    folder = os.path.join(cache_root(env), "models--" + model.replace("/", "--"))
    try:
        with open(os.path.join(folder, "refs", "main"), encoding="ascii") as handle:
            revision = handle.read(64).strip()
    except (OSError, UnicodeDecodeError):
        return None
    if not REVISION.fullmatch(revision):
        return None
    files = os.path.join(folder, "snapshots", revision)
    return (revision, files) if os.path.isdir(files) else None


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _config(files):
    with open(os.path.join(files, "config.json"), "rb") as handle:
        raw = handle.read(MAX_CONFIG_BYTES + 1)
    if len(raw) > MAX_CONFIG_BYTES:
        raise LibraryError("config.json is larger than this runtime reads.")
    config = json.loads(raw.decode("utf-8"))
    if not isinstance(config, dict):
        raise LibraryError("config.json is not an object.")
    return config


def shape_of(config):
    """[layers, KV heads, head dim] from a transformers config."""
    layers, heads = config.get("num_hidden_layers"), config.get("num_attention_heads")
    kv_heads = config.get("num_key_value_heads") or heads
    head_dim = config.get("head_dim")
    if head_dim is None and type(config.get("hidden_size")) is int and type(heads) is int and heads > 0:
        head_dim = config["hidden_size"] // heads
    return [layers, kv_heads, head_dim]


def quantisation_of(config):
    method = (config.get("quantization_config") or {}).get("quant_method") if isinstance(
        config.get("quantization_config"), dict) else None
    return method if isinstance(method, str) and NAME.fullmatch(method) else LOAD_DTYPE


def describe(model, env, kv_dtype=KV_DTYPE):
    """The build fields of a cached model (as in a manifest's builds), or None."""
    found = snapshot(model, env)
    if found is None:
        return None
    revision, files = found
    names = sorted(name for name in os.listdir(files) if os.path.isfile(os.path.join(files, name)))
    weights = [name for name in names if name.endswith(".safetensors")]
    if not weights:   # a model shipped only as .bin is still keyed by the files it loads
        weights = [name for name in names if name.startswith("pytorch_model") and name.endswith(".bin")]
    tokenizer = [name for name in names if name in TOKENIZER_FILES]
    if not weights or not tokenizer or not all(FILE.fullmatch(name) for name in weights + tokenizer):
        return None
    try:
        config = _config(files)
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    return {"model": model, "revision": revision,
            "weights": {name: file_sha256(os.path.join(files, name)) for name in weights},
            "quantisation": quantisation_of(config), "kvDtype": kv_dtype,
            "tokenizer": {name: file_sha256(os.path.join(files, name)) for name in tokenizer},
            "shape": shape_of(config)}


def key_of(model, env, kv_dtype=KV_DTYPE):
    """The build key of a cached model, or None when it is not cached or not a usable build."""
    fields = describe(model, env, kv_dtype)
    if fields is None:
        return None
    try:
        return build_key(fields["model"], fields["revision"], fields["weights"], fields["quantisation"],
                         fields["kvDtype"], fields["tokenizer"], fields["shape"])
    except LibraryError:
        return None
