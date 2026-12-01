"""The pull command: the user downloads the mapper parts for their models. Standard library.

  cd runtime
  python -m latent_hub pull --model Qwen/Qwen2.5-1.5B-Instruct --model Qwen/Qwen2.5-3B-Instruct \
      --from https://<where the files are served> [--folder <library folder>] [--yes]

It reads the models' build keys from the local Hugging Face cache, picks every part of
the shipped library (registry.shipped) that one of those builds needs and that passed its
gate, prints them with their sizes, and downloads only with --yes. Each file is checked
against the shipped manifest's size and SHA-256 (never a checksum from the server), then
as a safetensors file whose header names the hub, role and build, before it is moved into
place; a download that fails is not kept. A part already in the folder, and an entry that
fails the read-back after it was moved into place, are reported and left for the user to
remove. There is deliberately no option that takes a manifest: Ruslan's rule 2.
The runtime never runs this on its own.
"""
import argparse
import os
import sys

from . import buildkey, registry as shipped_registry
from .library import LibraryError
from .download import https_open, part_url, pull_part
from .store import check_folder, local_name

DEFAULT_FOLDER = os.path.join("~", ".context-ledger", "mappers")


class Parser(argparse.ArgumentParser):
    """argparse, with its own messages (which echo the arguments) escaped like all other output."""

    def error(self, message):
        """The message names the rejected argument: escape all of it, line breaks included."""
        super().error(visible(message))

    def _print_message(self, message, file=None):
        if message:
            super()._print_message("\n".join(visible(line) for line in message.split("\n")), file)


def parser():
    parse = Parser(prog="python -m latent_hub pull", allow_abbrev=False,
                                    description="Download the mapper parts for the named models.")
    parse.add_argument("--model", action="append", required=True, metavar="ORG/NAME",
                       help="a model the runtime loads; repeat for each (its files must be in the local cache)")
    parse.add_argument("--from", dest="base", required=True, metavar="HTTPS_URL",
                       help="the https address the part files are served under")
    parse.add_argument("--folder", help="the library folder (default: LATENT_HUB, else ~/.context-ledger/mappers)")
    parse.add_argument("--yes", action="store_true", help="download; without it the command only lists the files")
    return parse


def visible(text):
    """A user's path or address as printable ASCII: control, format and other characters escaped."""
    return "".join(c if c.isascii() and c.isprintable() else f"\\u{ord(c):04x}" for c in str(text))


def needed(library, keys):
    """The passed parts any of these build keys uses, encoders and decoders, each once."""
    parts, seen = [], set()
    for key in keys:
        for sender, receiver in library.offered():
            if key not in (sender, receiver):
                continue
            route = library.route(sender, receiver)
            for part in (route["encoder"], route["decoder"]):
                if part is not None and part["sha256"] not in seen:
                    seen.add(part["sha256"])
                    parts.append(part)
    return sorted(parts, key=lambda part: part["sha256"])


def run(argv, env, out, library=None, opener=https_open):
    """The command; returns the exit code. `library` and `opener` are for tests only."""
    args = parser().parse_args(argv)
    try:
        library = library or shipped_registry.shipped()
    except LibraryError as error:
        print(str(error), file=out)
        return 2
    folder = os.path.abspath(os.path.expanduser(args.folder or env.get("LATENT_HUB") or DEFAULT_FOLDER))
    keys = []
    for model in args.model:
        key = buildkey.key_of(model, env)
        if key is None:
            print(f"{visible(model)} is not in the local model cache (or not a usable build); skipped.", file=out)
        elif key not in library.builds:
            print(f"{library.label} has no mapper for this build of {visible(model)} ({key[:12]}); skipped.", file=out)
        else:
            keys.append(key)
    parts = needed(library, keys)
    if not parts:
        print("Nothing to download: no offered route uses these builds.", file=out)
        return 1
    try:
        part_url(args.base, parts[0])
    except LibraryError as error:
        print(str(error), file=out)
        return 2
    total = sum(part["bytes"] for part in parts)
    for part in parts:
        print(f"  {part['role']:<7} {library.describe(part['build'])}  {part['bytes']:>12,} bytes  "
              f"sha256 {part['sha256'][:16]}", file=out)
    print(f"{len(parts)} file(s), {total:,} bytes, from {visible(args.base)} into {visible(folder)}", file=out)
    if not args.yes:
        print("Nothing was downloaded. Run again with --yes to download.", file=out)
        return 0
    try:
        check_folder(folder, create=True)
    except LibraryError as error:
        print(str(error), file=out)
        return 2
    failed = 0
    for part in parts:
        try:
            pull_part(part, args.base, folder, library.hub["id"], opener)
            print(f"  kept {local_name(part)}", file=out)
        except (LibraryError, OSError) as error:
            failed += 1
            print(f"  {part['file']}: {error if isinstance(error, LibraryError) else 'the download failed.'}", file=out)
    print(f"{len(parts) - failed} of {len(parts)} file(s) are in the library folder.", file=out)
    return 1 if failed else 0


def main(argv=None):
    return run(sys.argv[2:] if argv is None else argv, os.environ, sys.stdout)
