"""The library folder on disk: where parts are stored, how they are fetched and read back.
Standard library. Moved out of library.py in T1d and hardened.

The folder is writable by other local programs, so nothing here trusts it:
  - a part is stored under its SHA-256, never under a name from the manifest;
  - the folder is refused when it is a symbolic link or a junction (any reparse point on
    Windows), and a part when it is a link, not a regular file, or has another hard link;
  - every read and every publication is bound to the folder that was checked: on POSIX the
    folder is opened once and its entries are reached relative to that handle; on every
    system the folder's identity is checked again after the file is opened or moved, so a
    folder swapped for a link or another folder in between is refused;
  - a part is opened once, it must be the file that was checked, and the bytes that were
    checked are the bytes returned (load from them, never from the path);
  - a download is checked completely (size, SHA-256, safetensors layout and header) while it
    is still a private temporary file, and only then moved into place; on failure only that
    temporary file is removed;
  - after a download is moved into place it is read back by every load check, so the pull
    command reports a part as kept only if the runtime would load it at that moment;
  - size and SHA-256 come from the manifest shipped in the package (registry.shipped),
    never from the file or from the server that hosts it (Ruslan's rule 2).

What this cannot do: a program running as the same user can change the folder at any time,
also after a part was kept. That is why nothing trusts the folder between uses: every load
reads the part once, checks it against the manifest and the format, and uses only those
bytes. A change made in between makes a load fail; it never makes other bytes load.
"""
import contextlib
import hashlib
import http.client
import os
import stat
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from .library import CHUNK, LibraryError, check_part

REPARSE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
# Directory-relative calls where the OS has them (POSIX); Windows uses the identity checks.
# os.replace takes dir_fd wherever os.rename does (both are renameat); CPython lists only rename.
RELATIVE = (os.open in os.supports_dir_fd and os.stat in os.supports_dir_fd and os.rename in os.supports_dir_fd
            and hasattr(os, "O_DIRECTORY") and hasattr(os, "O_NOFOLLOW"))
READ_FLAGS = (os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
              | getattr(os, "O_NONBLOCK", 0))   # a FIFO swapped in cannot block the open
LINKED = "is a symbolic link or a junction (or another reparse point, such as a cloud-sync placeholder)"


def local_name(part):
    """The name a part is stored under: its SHA-256. Two parts never share it, no manifest
    text reaches the file system, and a concurrent download of another part cannot replace it."""
    check_part(part)
    return part["sha256"] + ".part"


def _linked(info):
    """Whether an lstat result is a symbolic link or, on Windows, any reparse point (junction)."""
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & REPARSE)


def _identity(info):
    return info.st_dev, info.st_ino


def check_folder(folder, create=False):
    """Raise unless `folder` is a real folder: not a link, not a junction. With create, make it
    (private to the user on POSIX) when it is missing. Returns the absolute path."""
    return _folder(folder, create)[0]


def _folder(folder, create=False):
    """(absolute path, lstat) of a checked library folder."""
    if not isinstance(folder, str) or not folder:
        raise LibraryError("The library folder must be a path.")
    folder = os.path.abspath(os.path.expanduser(folder))
    try:
        info = os.lstat(folder)
    except FileNotFoundError:
        if not create:
            raise LibraryError("The library folder does not exist.") from None
        os.makedirs(folder, mode=0o700, exist_ok=True)
        info = os.lstat(folder)
    if _linked(info) or os.path.islink(folder) or os.path.isjunction(folder):
        raise LibraryError(f"The library folder {LINKED}; it is not used.")
    if not stat.S_ISDIR(info.st_mode):
        raise LibraryError("The library folder is not a folder.")
    return folder, info


def _same_folder(folder, before):
    """Raise unless the folder is still the one that was checked, and still not a link."""
    try:
        now = os.lstat(folder)
    except OSError:
        raise LibraryError("The library folder changed while it was used.") from None
    if _linked(now) or not stat.S_ISDIR(now.st_mode) or _identity(now) != _identity(before):
        raise LibraryError("The library folder changed while it was used; nothing from it is used.")


@contextlib.contextmanager
def _anchor(folder, before):
    """A handle on the checked folder (POSIX), or None where the OS has no relative calls."""
    if not RELATIVE:
        yield None
        return
    try:
        handle = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        raise LibraryError(f"The library folder {LINKED}, or it cannot be opened.") from None
    try:
        if _identity(os.fstat(handle)) != _identity(before):
            raise LibraryError("The library folder changed while it was used; nothing from it is used.")
        yield handle
    finally:
        os.close(handle)


def _at(anchor, folder, name):
    """Arguments for an os call on `name` inside the checked folder."""
    return (name, {"dir_fd": anchor}) if anchor is not None else (os.path.join(folder, name), {})


def read_verified(folder, part):
    """The bytes of a stored part, after checking the folder, the file and its size and SHA-256
    against the manifest. A file swapped on disk after the check cannot reach the loader."""
    check_part(part)
    folder, before = _folder(folder)
    with _anchor(folder, before) as anchor:
        name, where = _at(anchor, folder, local_name(part))
        try:
            seen = os.stat(name, follow_symlinks=False, **where)
        except OSError:
            raise LibraryError(f"{part['file']} is not in the library folder.") from None
        if _linked(seen):
            raise LibraryError(f"{part['file']} {LINKED} in the library folder; it is not read.")
        if not stat.S_ISREG(seen.st_mode):
            raise LibraryError(f"{part['file']} is not a regular file.")
        try:
            handle = os.open(name, READ_FLAGS, **where)
        except OSError:
            raise LibraryError(f"{part['file']} could not be opened.") from None
        with os.fdopen(handle, "rb") as stream:
            info = os.fstat(stream.fileno())
            if _identity(info) != _identity(seen) or not stat.S_ISREG(info.st_mode):
                raise LibraryError(f"{part['file']} changed while it was opened; it is not read.")
            if info.st_nlink != 1:
                raise LibraryError(f"{part['file']} has another hard link; it is not read.")
            if info.st_size != part["bytes"]:
                raise LibraryError(f"{part['file']} is not the size the manifest gives.")
            _same_folder(folder, before)
            data = stream.read(part["bytes"] + 1)
    if len(data) != part["bytes"] or hashlib.sha256(data).hexdigest() != part["sha256"]:
        raise LibraryError(f"{part['file']} does not match the manifest's size and SHA-256.")
    return data


def check_bytes(data, part, hub_id):
    """(metadata, index) of a part's bytes: the safetensors layout and the header's hub, role
    and build (Ruslan's rule 1). The bytes must already match the manifest."""
    from .safetensors_file import check_header, parse
    if not part["file"].endswith(".safetensors"):
        raise LibraryError(f"{part['file']} is not named as a safetensors file; it is not loaded.")
    metadata, index = parse(data, part["file"])
    check_header(metadata, part, hub_id, part["file"])
    return metadata, index


def load_part(folder, part, hub_id):
    """(metadata, index, bytes) of a stored part, checked by every rule: folder, file, the
    manifest's size and SHA-256, the safetensors layout and the header's hub, role and build.
    Make tensors with safetensors_file.tensors(bytes, index)."""
    check_part(part)
    if not part["file"].endswith(".safetensors"):
        raise LibraryError(f"{part['file']} is not named as a safetensors file; it is not loaded.")
    data = read_verified(folder, part)
    metadata, index = check_bytes(data, part, hub_id)
    return metadata, index, data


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


def _publish(folder, before, temporary, staged, target_name):
    """Move the checked temporary file into place under `target_name`, inside the checked folder,
    and confirm that what now stands there is the file that was checked."""
    with _anchor(folder, before) as anchor:
        source, where = _at(anchor, folder, os.path.basename(temporary))
        target, _ = _at(anchor, folder, target_name)
        try:
            current = os.stat(source, follow_symlinks=False, **where)
        except OSError:
            raise LibraryError("The downloaded file was moved before it was kept; it was not kept.") from None
        if _identity(current) != _identity(staged) or _linked(current):
            raise LibraryError("The downloaded file was replaced before it was kept; it was not kept.")
        if anchor is not None:
            os.replace(source, target, src_dir_fd=anchor, dst_dir_fd=anchor)
        else:
            _same_folder(folder, before)
            os.replace(source, target)
        _same_folder(folder, before)
        placed = os.stat(target, follow_symlinks=False, **where)
        if _identity(placed) != _identity(staged):
            raise LibraryError("Another file took the downloaded file's place; check the library folder.")


def fetch(part, base_url, folder, opener=https_open, timeout=60, validate=None):
    """Download one part into `folder` and keep it only when it passes every check.

    The bytes go to a private temporary file in the folder. Size and SHA-256 are checked
    against the manifest while downloading; then the temporary file is read back through the
    same handle, hashed again and passed to `validate(bytes)` (pull passes the safetensors
    and header check). Only a file that passed all of it is moved into place under its
    SHA-256. A part already there and correct is not downloaded again; a link or junction
    where the part belongs is refused, not replaced. Only https is read, and a redirect to
    anything else is refused. The runtime never calls this on its own. Returns the path.
    """
    url = part_url(base_url, part)
    folder, before = _folder(folder, create=True)
    target = os.path.join(folder, local_name(part))
    try:
        if _linked(os.lstat(target)):
            raise LibraryError(f"Something that {LINKED} stands where {part['file']} belongs; remove it first.")
    except FileNotFoundError:
        pass
    try:
        data = read_verified(folder, part)
    except LibraryError:
        data = None   # absent or damaged: fetched below
    if data is not None:
        if validate:
            validate(data)
        return target
    digest, size = hashlib.sha256(), 0
    handle, temporary = tempfile.mkstemp(dir=folder, prefix=".fetch-")
    staged = None
    try:
        with os.fdopen(handle, "w+b") as out:
            staged = os.fstat(out.fileno())
            try:
                with opener(url, timeout=timeout) as response:
                    while True:
                        chunk = response.read(CHUNK)
                        if not chunk:
                            break
                        size += len(chunk)
                        if size > part["bytes"]:
                            raise LibraryError(f"{part['file']} is larger than the manifest says; "
                                               "the download was stopped.")
                        digest.update(chunk)
                        out.write(chunk)
            except LibraryError:
                raise
            except (http.client.HTTPException, ValueError):   # a broken or truncated response
                raise LibraryError(f"{part['file']}: the server's response broke off; it was not kept.") from None
            if size != part["bytes"] or digest.hexdigest() != part["sha256"]:
                raise LibraryError(f"{part['file']} does not match the manifest's size and SHA-256; it was not kept.")
            out.flush()
            out.seek(0)
            data = out.read(part["bytes"] + 1)
        if len(data) != part["bytes"] or hashlib.sha256(data).hexdigest() != part["sha256"]:
            raise LibraryError(f"{part['file']} changed on disk while it was downloaded; it was not kept.")
        if validate:
            validate(data)
        _publish(folder, before, temporary, staged, local_name(part))
    finally:
        _discard(temporary, staged)
    # What now stands in the folder must pass every load check, or the pull did not succeed.
    # It is not removed: it is no longer this download's file.
    try:
        placed = read_verified(folder, part)
        if validate:
            validate(placed)
    except LibraryError as error:
        raise LibraryError(f"{part['file']} changed after it was moved into place ({error}); "
                           "the runtime will not load it. Check the library folder.") from None
    return target


def _discard(temporary, staged):
    """Remove this download's own temporary file, and nothing that took its name since."""
    try:
        info = os.lstat(temporary)
    except OSError:
        return
    if staged is None or _identity(info) == _identity(staged):
        with contextlib.suppress(OSError):
            os.remove(temporary)


def pull_part(part, base_url, folder, hub_id, opener=https_open, timeout=60):
    """fetch, keeping the file only when it is a safetensors file for this hub, role and build
    (checked before it is moved into place). Returns the path."""
    return fetch(part, base_url, folder, opener, timeout, validate=lambda data: check_bytes(data, part, hub_id))
