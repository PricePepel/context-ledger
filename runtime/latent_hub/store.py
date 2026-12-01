"""The library folder on disk: where parts are stored and how they are read back. Downloads
are in download.py. Standard library. Moved out of library.py in T1d and hardened.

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
import os
import stat

from .library import LibraryError, check_part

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
        try:
            info = os.lstat(folder)
        except FileNotFoundError:
            if not create:
                raise LibraryError("The library folder does not exist.") from None
            os.makedirs(folder, mode=0o700, exist_ok=True)
            info = os.lstat(folder)
    except OSError:   # a file where a parent folder belongs, no permission, ...
        raise LibraryError("The library folder cannot be made or read.") from None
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


def read_verified(folder, part, expect=None, anchor=None):
    """The bytes of a stored part, after checking the folder, the file and its size and SHA-256
    against the manifest. A file swapped on disk after the check cannot reach the loader.
    With `expect` (a folder identity), the folder must still be that folder; with `anchor` (an
    open handle on it), the file is opened through that handle."""
    check_part(part)
    folder, before = _folder(folder)
    if expect is not None and _identity(before) != expect:
        raise LibraryError("The library folder changed while it was used; nothing from it is used.")
    try:
        return _read(folder, before, part, anchor)
    except OSError:   # an inspection of an opened file failed
        raise LibraryError(f"{part['file']} could not be checked; it is not read.") from None


def _read(folder, before, part, given=None):
    with (contextlib.nullcontext(given) if given is not None else _anchor(folder, before)) as anchor:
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
            try:
                data = stream.read(part["bytes"] + 1)
            except OSError:
                raise LibraryError(f"{part['file']} could not be read.") from None
            # Checked again after the read: a link or a hard link that appeared meanwhile, or
            # another file now under the name, means the folder changed; nothing is used.
            try:
                again = os.stat(name, follow_symlinks=False, **where)
            except OSError:
                raise LibraryError(f"{part['file']} changed while it was read; it is not used.") from None
            if (os.fstat(stream.fileno()).st_nlink != 1 or _linked(again)
                    or _identity(again) != _identity(seen)):
                raise LibraryError(f"{part['file']} changed while it was read (a link or another name "
                                   "appeared); it is not used.")
            _same_folder(folder, before)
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
