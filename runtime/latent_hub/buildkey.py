"""Build keys of the models the runtime loads, from their files. Standard library.

`from_pretrained(<model id>)` reads the model from the local Hugging Face cache:
<cache>/models--<org>--<name>/refs/main names the revision, and snapshots/<revision>/ holds
its files. The key (library.build_key) is computed from those same files: the SHA-256 of
every weights file and shard index (field "weights") and of every other file the loader may
read, tokenizer and config alike (field "tokenizer"), the shape in config.json, how the
weights are loaded and the cache type. pin_of also returns the snapshot folder, and a
runner loads from that folder, so a mapper is only offered for the exact files that run.

Nothing is downloaded. A model that is not in the cache has no key, and its routes are
refused by name. Hashing reads every weights file once at startup (seconds per GB).
"""
import hashlib
import json
import os
import re
import stat

from .library import FILE, LibraryError, NAME, build_key

TOKENIZER_FILES = ("tokenizer.json", "tokenizer_config.json", "tokenizer.model", "vocab.json", "vocab.txt",
                   "merges.txt", "special_tokens_map.json", "added_tokens.json", "spiece.model")
REVISION = re.compile(r"[0-9a-f]{40}")
REF = re.compile(r"([0-9a-f]{40})(?:\r?\n)?")
LOAD_DTYPE = "bf16"    # latent_transfer.pair.load_model loads in bfloat16
KV_DTYPE = "bf16"      # and the transformers cache keeps that type
MAX_CONFIG_BYTES = 1 << 20
# Folders whose files the loader reads (transformers 4.57: additional chat templates).
NESTED_INPUTS = ("additional_chat_templates",)
# Every top-level name the loader opens by its canonical spelling. A snapshot holding one of them
# in another case has no key: a case-insensitive volume (Windows) would open it under that name.
LOADER_NAMES = ("model.safetensors", "model.safetensors.index.json", "pytorch_model.bin",
                "pytorch_model.bin.index.json", "config.json", "generation_config.json",
                "tokenizer_config.json", "chat_template.jinja", "chat_template.json", "adapter_config.json",
                *TOKENIZER_FILES)
# Layouts whose weights the loader resolves from elsewhere (an adapter naming a base model, a
# config pointing at other weights): such a snapshot has no key rather than a partial one.
INDIRECT_FILES = ("adapter_config.json",)
INDIRECT_KEYS = ("transformers_weights", "configuration_files")   # the latter selects another config file
SKIP_PREFIXES = ("readme", "license", "licence", "notice", "use_policy", ".git")
SKIP_SUFFIXES = (".md", ".png", ".jpg", ".jpeg", ".gif", ".pdf")
# transformers (4.57, loading from a snapshot folder) picks the checkpoint in this order: the
# single file before the shard index, within each format (SAFE_WEIGHTS_NAME, SAFE_WEIGHTS_INDEX_NAME,
# WEIGHTS_NAME, WEIGHTS_INDEX_NAME in modeling_utils._get_resolved_checkpoint_files)
CHECKPOINTS = (("model.safetensors", False), ("model.safetensors.index.json", True),
               ("pytorch_model.bin", False), ("pytorch_model.bin.index.json", True))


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
        text = read_regular(os.path.join(folder, "refs", "main"), 64).decode("ascii")
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    match = REF.fullmatch(text)   # exactly 40 hex digits and at most one line ending
    if not match:
        return None
    revision = match.group(1)
    if not REVISION.fullmatch(revision):
        return None
    files = os.path.join(folder, "snapshots", revision)
    return (revision, files) if os.path.isdir(files) else None


def read_regular(path, limit):
    """At most `limit` bytes of a regular file, or ValueError. Hugging Face's links to its blob
    files are followed; a FIFO, device or folder is refused without blocking (O_NONBLOCK)."""
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0)
    handle = os.open(path, flags)
    with os.fdopen(handle, "rb") as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise ValueError("not a regular file")
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("larger than this runtime reads")
    return data


def file_sha256(path):
    digest = hashlib.sha256()
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError("not a regular file")
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _config(files):
    config = json.loads(read_regular(os.path.join(files, "config.json"), MAX_CONFIG_BYTES).decode("utf-8"))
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


def _split(files, names):
    """(weights, other inputs) among a snapshot's top-level files, or None when the checkpoint
    the loader would pick cannot be determined.

    weights  the checkpoint transformers picks (CHECKPOINTS, first present wins): a single
             weights file, or an index and exactly the shards it names, each a top-level
             file here (never the index itself)
    other    every other file, which the loader or an add-on such as an adapter may read:
             tokenizer files, config.json, generation_config.json, chat templates, other
             weights files ... (only documentation, licences and images are left out)
    """
    exact = set(names)
    canonical = {c.lower(): c for c in LOADER_NAMES}
    if any(name.lower() in canonical and name != canonical[name.lower()] for name in names):
        return None   # a case-insensitive volume would let the loader open it under the canonical name
    for name, is_index in CHECKPOINTS:
        if name not in exact:
            continue
        if not is_index:
            weights = [name]
        else:
            shards = _shards(files, name)
            if shards is None or name in shards or not shards <= set(names):
                return None
            weights = [name, *sorted(shards)]
        other = [n for n in names if n not in weights and not n.lower().startswith(SKIP_PREFIXES)
                 and not n.lower().endswith(SKIP_SUFFIXES)]
        return weights, sorted(other)
    return None


def _shards(files, index):
    """The set of shard names an index's weight_map names, or None when it is malformed."""
    body = json.loads(read_regular(os.path.join(files, index), MAX_CONFIG_BYTES * 16).decode("utf-8"))
    shards = body.get("weight_map") if isinstance(body, dict) else None
    if not isinstance(shards, dict) or not shards or not all(isinstance(v, str) for v in shards.values()):
        return None
    return set(shards.values())


def describe(model, env, kv_dtype=KV_DTYPE):
    """The build fields of a cached model (as in a manifest's builds) plus "snapshot", the
    folder they were hashed from, or None. A file that vanishes or cannot be read while it is
    hashed makes the model unusable here; it never stops the runtime."""
    found = snapshot(model, env)
    if found is None:
        return None
    revision, files = found
    return _describe_folder(model, revision, files, kv_dtype)


def _tokenizer_files_inside(files, names):
    """Whether every file tokenizer_config.json names (tokenizer_file, vocab_file, ...) is one of
    this snapshot's own top-level files, whose bytes enter the key. transformers keeps such a
    setting and opens that file, so a path elsewhere would tokenize with bytes the key never saw."""
    if "tokenizer_config.json" not in names:
        return True
    config = json.loads(read_regular(os.path.join(files, "tokenizer_config.json"), MAX_CONFIG_BYTES * 16))
    if not isinstance(config, dict):
        return False
    for key, value in config.items():
        # Any explicit file setting (tokenizer_file, vocab_file, fast_tokenizer_files, ...): transformers
        # opens it as given, relative to the process or in a subfolder, never bound to these bytes.
        if (key.endswith("_file") and value is not None) or key.endswith("_files"):
            return False   # *_files is read even when null (transformers iterates it)
    return True


def _describe_folder(model, revision, files, kv_dtype):
    try:
        listing = os.listdir(files)
        if any(name.lower() in NESTED_INPUTS for name in listing):
            return None   # the loader reads files inside it, which a top-level key does not cover
        names = sorted(name for name in listing if os.path.isfile(os.path.join(files, name)))
        split = _split(files, names)
        if split is None:
            return None
        weights, other = split
        if not any(name in TOKENIZER_FILES for name in other):
            return None
        if not all(FILE.fullmatch(name) for name in weights + other):
            return None
        config = _config(files)
        if not _tokenizer_files_inside(files, names):
            return None
        if any(name in names for name in INDIRECT_FILES) or any(key in config for key in INDIRECT_KEYS):
            return None   # the loader would read weights from outside this snapshot's top level
        return {"model": model, "revision": revision,
                "weights": {name: file_sha256(os.path.join(files, name)) for name in weights},
                "quantisation": quantisation_of(config), "kvDtype": kv_dtype,
                "tokenizer": {name: file_sha256(os.path.join(files, name)) for name in other},
                "shape": shape_of(config), "snapshot": files}
    except (OSError, ValueError, UnicodeDecodeError, RecursionError, LibraryError):
        return None


def pin_of(model, env, kv_dtype=KV_DTYPE):
    """{"key", "revision", "snapshot"} of a cached model, or None when it is not cached or not a
    usable build. A runner must load the model from `snapshot` (a local folder), never by its
    id, so the files that run are the files that were hashed even if refs/main moves later."""
    fields = describe(model, env, kv_dtype)
    if fields is None:
        return None
    try:
        key = build_key(fields["model"], fields["revision"], fields["weights"], fields["quantisation"],
                        fields["kvDtype"], fields["tokenizer"], fields["shape"])
    except LibraryError:
        return None
    return {"key": key, "revision": fields["revision"], "snapshot": fields["snapshot"]}


def verify_pin(pin, model, kv_dtype=KV_DTYPE):
    """Whether a pinned snapshot folder still holds the files its key was computed from.
    A runner calls this right before loading from pin["snapshot"], and must not load if it
    is False. (Binding the exact bytes the loader reads is the runner's part: card T1e.)"""
    if not isinstance(pin, dict) or not pin.get("snapshot"):
        return False
    cache, revision = os.path.dirname(os.path.dirname(os.path.dirname(pin["snapshot"]))), pin["revision"]
    folder = os.path.join(cache, "models--" + model.replace("/", "--"), "snapshots", revision)
    if os.path.normcase(os.path.abspath(folder)) != os.path.normcase(os.path.abspath(pin["snapshot"])):
        return False
    found = _describe_folder(model, revision, pin["snapshot"], kv_dtype)
    if found is None:
        return False
    try:
        return build_key(found["model"], found["revision"], found["weights"], found["quantisation"],
                         found["kvDtype"], found["tokenizer"], found["shape"]) == pin["key"]
    except LibraryError:
        return False


def key_of(model, env, kv_dtype=KV_DTYPE):
    """The build key of a cached model, or None when it is not cached or not a usable build."""
    pin = pin_of(model, env, kv_dtype)
    return pin and pin["key"]
