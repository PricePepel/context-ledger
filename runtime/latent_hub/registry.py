"""Ruslan's rule 2: checksums come from our own registry. Standard library.

The registry is one file, manifest.json, in this package's own folder. It lists every
part's size and SHA-256, and nothing else is ever asked for them: not the downloaded
file, not the server that hosts the files, not a manifest.json beside the parts. That is
why `shipped` takes no path and the runtime and the pull command take no manifest option.

No parts are published yet, so the package ships no manifest.json and `shipped` refuses
with NO_LIBRARY. A card that publishes safetensors parts adds the file in a pull request.
"""
import json
import os

from .library import Library, LibraryError

MANIFEST = "manifest.json"
MAX_MANIFEST_BYTES = 4 << 20
NO_LIBRARY = ("This runtime ships no mapper library yet: runtime/latent_hub/manifest.json is not in the "
              "package. Mappers are published with a manifest in a later release.")


class NoLibrary(LibraryError):
    """The package ships no manifest."""


def _no_repeats(pairs):
    seen = {}
    for key, value in pairs:
        if key in seen:
            raise ValueError("a key is repeated")
        seen[key] = value
    return seen


def shipped_path():
    """Where the shipped manifest lives: beside this file, in the package. Nowhere else."""
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), MANIFEST)


def shipped():
    """The Library of the manifest shipped in this package, or NoLibrary / LibraryError."""
    path = shipped_path()
    try:
        with open(path, "rb") as handle:
            raw = handle.read(MAX_MANIFEST_BYTES + 1)
    except FileNotFoundError:
        raise NoLibrary(NO_LIBRARY) from None
    except OSError:
        raise LibraryError("The shipped manifest cannot be read.") from None
    if len(raw) > MAX_MANIFEST_BYTES:
        raise LibraryError("The shipped manifest is larger than this runtime reads.")
    try:
        manifest = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_repeats)
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise LibraryError("The shipped manifest is not JSON without repeated keys.") from None
    return Library(manifest)
