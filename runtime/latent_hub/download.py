"""Downloads into the library folder (the pull command's half of store.py). Standard library.

A download goes to a private staging file in the checked folder, is checked completely
(size and SHA-256 from the shipped manifest, then the safetensors layout and header) while
it is still that private file, and only then is published under its SHA-256, without ever
replacing an entry that is already there. What then stands in the folder is read back by
every load check, within the same folder (handle on POSIX, identity checks on Windows).
Only this download's own staging file is ever removed; a part already in the folder, valid
or not, and a file changed by someone else are reported and left alone.
"""
import contextlib
import hashlib
import http.client
import os
import secrets
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from .library import CHUNK, LibraryError, check_part
from .store import (LINKED, _anchor, _at, _folder, _identity, _linked, _same_folder, check_bytes, local_name,
                    read_verified)

# Hard-link publication (atomic, never replaces) where the OS has linkat.
LINK_RELATIVE = os.link in os.supports_dir_fd


class HttpsOnly(urllib.request.HTTPRedirectHandler):
    """Follow a redirect only to another https address."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).scheme != "https":
            raise urllib.error.HTTPError(req.full_url, code, "Redirect away from https refused.", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def https_open(url, timeout):
    return urllib.request.build_opener(HttpsOnly).open(url, timeout=timeout)


def part_url(base_url, part):
    """The address of a part under an https base, or a refusal."""
    check_part(part)
    refusal = ("Mapper files are downloaded over https only, from a well-formed address without a query, "
               "fragment or credentials.")
    if not isinstance(base_url, str) or any(c.isspace() or not c.isprintable() for c in base_url):
        raise LibraryError(refusal)
    try:
        split = urllib.parse.urlsplit(base_url)
        split.port   # raises ValueError for a port out of range or not a number
    except ValueError:
        raise LibraryError(refusal) from None
    if split.scheme != "https" or not split.hostname or split.query or split.fragment or split.username or split.password:
        raise LibraryError(refusal)
    return urllib.parse.urlunsplit(("https", split.netloc, split.path.rstrip("/") + "/" + part["file"], "", ""))


def _stage(anchor, folder, before):
    """(file object, name, lstat) of a new private staging file inside the checked folder:
    created exclusively, never through a link, relative to the folder's handle where the OS
    has one (POSIX), else by mkstemp after checking the folder is still the checked one. Until
    it returns, a staging file it made is its own to close and remove."""
    if anchor is None:
        _same_folder(folder, before)
        handle, path = tempfile.mkstemp(dir=folder, prefix=".fetch-")
        name = os.path.basename(path)
    else:
        name = ".fetch-" + secrets.token_hex(12)
        flags = os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
        handle = os.open(name, flags, 0o600, dir_fd=anchor)
    try:
        out = os.fdopen(handle, "w+b")
    except BaseException:
        os.close(handle)
        _unlink(anchor, folder, before, name)
        raise
    try:
        return out, name, os.fstat(out.fileno())
    except BaseException:
        out.close()
        _unlink(anchor, folder, before, name)
        raise


def _unlink(anchor, folder, before, name):
    with contextlib.suppress(OSError, LibraryError):
        path, where = _at(anchor, folder, name)
        if anchor is None:
            _same_folder(folder, before)
        os.unlink(path, **where)


def _publish(anchor, folder, before, staging, staged, target_name):
    """Move the checked staging file into place under `target_name`, inside the checked folder,
    and confirm that what now stands there is the file that was checked."""
    source, where = _at(anchor, folder, staging)
    target, _ = _at(anchor, folder, target_name)
    try:
        current = os.stat(source, follow_symlinks=False, **where)
    except OSError:
        raise LibraryError("The downloaded file was moved before it was kept; it was not kept.") from None
    if _identity(current) != _identity(staged) or _linked(current):
        raise LibraryError("The downloaded file was replaced before it was kept; it was not kept.")
    try:
        if anchor is not None and LINK_RELATIVE:
            # link fails if the name exists, so nothing already there is ever replaced
            os.link(source, target, src_dir_fd=anchor, dst_dir_fd=anchor, follow_symlinks=False)
            os.unlink(source, dir_fd=anchor)
        elif anchor is not None:
            if _exists(target, where):
                raise FileExistsError(target)
            os.rename(source, target, src_dir_fd=anchor, dst_dir_fd=anchor)
        else:
            _same_folder(folder, before)
            os.rename(source, target)   # on Windows rename refuses an existing name
    except FileExistsError:
        raise LibraryError("Another file appeared where the part belongs while it was downloaded; "
                           "it was left alone and the download was not kept.") from None
    _same_folder(folder, before)
    placed = os.stat(target, follow_symlinks=False, **where)
    if _identity(placed) != _identity(staged):
        raise LibraryError("Another file took the downloaded file's place; check the library folder.")


def _exists(path, where):
    try:
        os.stat(path, follow_symlinks=False, **where)
    except FileNotFoundError:
        return False
    return True


def _discard(anchor, folder, before, staging, staged):
    """Remove this download's own staging file, and nothing that took its name since. On
    Windows, a folder that is no longer the checked one is left untouched."""
    name, where = _at(anchor, folder, staging)
    try:
        if anchor is None:
            _same_folder(folder, before)
        info = os.stat(name, follow_symlinks=False, **where)
    except (OSError, LibraryError):
        return
    if _identity(info) == _identity(staged):
        with contextlib.suppress(OSError):
            os.unlink(name, **where)


def _download(part, url, out, opener, timeout):
    """Stream the part into `out`, checking size and SHA-256 against the manifest as it comes."""
    digest, size = hashlib.sha256(), 0
    try:
        with opener(url, timeout=timeout) as response:
            while True:
                chunk = response.read(CHUNK)
                if not chunk:
                    break
                size += len(chunk)
                if size > part["bytes"]:
                    raise LibraryError(f"{part['file']} is larger than the manifest says; the download was stopped.")
                digest.update(chunk)
                out.write(chunk)
    except LibraryError:
        raise
    except (http.client.HTTPException, ValueError):   # a broken or truncated response
        raise LibraryError(f"{part['file']}: the server's response broke off; it was not kept.") from None
    if size != part["bytes"] or digest.hexdigest() != part["sha256"]:
        raise LibraryError(f"{part['file']} does not match the manifest's size and SHA-256; it was not kept.")


def fetch(part, base_url, folder, opener=https_open, timeout=60, validate=None):
    """Download one part into `folder` and keep it only when it passes every check (see the
    module text). A part already there and correct is not downloaded again; anything else
    already there under the part's name is reported and left alone, never replaced. Only
    https is read, and a redirect to anything else is refused. The runtime never calls this
    on its own. Returns the path."""
    url = part_url(base_url, part)
    folder, before = _folder(folder, create=True)
    target = os.path.join(folder, local_name(part))
    try:
        present = _linked(os.lstat(target)) or True
    except FileNotFoundError:
        present = False
    except OSError:
        raise LibraryError(f"The library folder cannot be read where {part['file']} belongs.") from None
    if present:
        try:
            existing = read_verified(folder, part, expect=_identity(before))
            if validate:
                validate(existing)
        except LibraryError as error:
            raise LibraryError(f"{part['file']} is already in the library folder but fails a check ({error}). "
                               "It was left alone; remove it to download it again.") from None
        return target
    try:
        with _anchor(folder, before) as anchor:
            out, staging, staged = _stage(anchor, folder, before)
            try:
                with out:
                    _download(part, url, out, opener, timeout)
                    out.flush()
                    out.seek(0)
                    data = out.read(part["bytes"] + 1)
                if len(data) != part["bytes"] or hashlib.sha256(data).hexdigest() != part["sha256"]:
                    raise LibraryError(f"{part['file']} changed on disk while it was downloaded; it was not kept.")
                if validate:
                    validate(data)
                del data   # the read-back below reads the file again; do not hold two copies
                _publish(anchor, folder, before, staging, staged, local_name(part))
            finally:
                _discard(anchor, folder, before, staging, staged)
            # What now stands there must pass every load check, in this same folder (its handle
            # is still open), or the pull did not succeed. It is not removed: not ours any more.
            try:
                placed = read_verified(folder, part, expect=_identity(before))
                if validate:
                    validate(placed)
            except LibraryError as error:
                raise LibraryError(f"{part['file']} changed after it was moved into place ({error}); "
                                   "the runtime will not load it. Check the library folder.") from None
    except urllib.error.URLError:
        raise   # the server or the network failed: pull reports the download as failed
    except OSError:
        raise LibraryError(f"{part['file']} could not be written to the library folder; it was not kept.") from None
    return target


def pull_part(part, base_url, folder, hub_id, opener=https_open, timeout=60):
    """fetch, keeping the file only when it is a safetensors file for this hub, role and build
    (checked before it is moved into place). Returns the path."""
    return fetch(part, base_url, folder, opener, timeout, validate=lambda data: check_bytes(data, part, hub_id))
