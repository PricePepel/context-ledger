"""The library folder on disk: where parts are stored, how they are fetched and read back.
Standard library. Moved out of library.py in T1d and hardened.

The folder is writable by other local programs, so nothing here trusts it:
  - a part is stored under its SHA-256, never under a name from the manifest;
  - the folder is refused when it is a symbolic link or a junction (any reparse point on
    Windows), and a part when it is a link, not a regular file, or has another hard link;
  - a part is opened once, the file opened must be the one `lstat` saw, and the bytes
    that were checked are the bytes returned (load from them, never from the path);
  - size and SHA-256 come from the manifest shipped in the package (registry.shipped),
    never from the file or from the server that hosts it (Ruslan's rule 2).
`load_part` adds Ruslan's rule 1: the checked bytes must be a safetensors file whose
header names the manifest's hub, role and build.
"""
import hashlib
import os
import stat
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from .library import CHUNK, LibraryError, check_part

REPARSE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)


def local_name(part):
    """The name a part is stored under: its SHA-256. Two parts never share it, no manifest
    text reaches the file system, and a concurrent download of another part cannot replace it."""
    check_part(part)
    return part["sha256"] + ".part"


def _linked(info):
    """Whether an lstat result is a symbolic link or, on Windows, any reparse point (junction)."""
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & REPARSE)


def check_folder(folder, create=False):
    """Raise unless `folder` is a real folder: not a link, not a junction. With create, make it
    (private to the user on POSIX) when it is missing. Returns the absolute path."""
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
        raise LibraryError("The library folder is a symbolic link or a junction (or another reparse point, such as a "
                           "cloud-sync placeholder); it is not used.")
    if not stat.S_ISDIR(info.st_mode):
        raise LibraryError("The library folder is not a folder.")
    return folder


def read_verified(folder, part):
    """The bytes of a stored part, after checking the folder, the file and its size and SHA-256
    against the manifest. A file swapped on disk after the check cannot reach the loader."""
    check_part(part)
    folder = check_folder(folder)
    path = os.path.join(folder, local_name(part))
    try:
        seen = os.lstat(path)
    except OSError:
        raise LibraryError(f"{part['file']} is not in the library folder.") from None
    if _linked(seen):
        raise LibraryError(f"{part['file']} is a symbolic link or a junction in the library folder; it is not read.")
    if not stat.S_ISREG(seen.st_mode):
        raise LibraryError(f"{part['file']} is not a regular file.")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        handle = os.open(path, flags)
    except OSError:
        raise LibraryError(f"{part['file']} could not be opened.") from None
    with os.fdopen(handle, "rb") as stream:
        info = os.fstat(stream.fileno())
        if (info.st_dev, info.st_ino) != (seen.st_dev, seen.st_ino) or not stat.S_ISREG(info.st_mode):
            raise LibraryError(f"{part['file']} changed while it was opened; it is not read.")
        if info.st_nlink != 1:
            raise LibraryError(f"{part['file']} has another hard link; it is not read.")
        if info.st_size != part["bytes"]:
            raise LibraryError(f"{part['file']} is not the size the manifest gives.")
        data = stream.read(part["bytes"] + 1)
    if len(data) != part["bytes"] or hashlib.sha256(data).hexdigest() != part["sha256"]:
        raise LibraryError(f"{part['file']} does not match the manifest's size and SHA-256.")
    return data


def load_part(folder, part, hub_id):
    """(metadata, index, bytes) of a stored part, checked by every rule: folder, file, the
    manifest's size and SHA-256, the safetensors layout and the header's hub, role and build.
    Make tensors with safetensors_file.tensors(bytes, index)."""
    from .safetensors_file import check_header, parse
    if not part["file"].endswith(".safetensors"):
        raise LibraryError(f"{part['file']} is not named as a safetensors file; it is not loaded.")
    data = read_verified(folder, part)
    metadata, index = parse(data, part["file"])
    check_header(metadata, part, hub_id, part["file"])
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
    if not isinstance(base_url, str) or any(c.isspace() or not c.isprintable() for c in base_url):
        raise LibraryError("Mapper files are downloaded over https only.")
    split = urllib.parse.urlsplit(base_url)
    if split.scheme != "https" or not split.hostname or split.query or split.fragment or split.username or split.password:
        raise LibraryError("Mapper files are downloaded over https only, from an address without a query, "
                           "fragment or credentials.")
    return urllib.parse.urlunsplit(("https", split.netloc, split.path.rstrip("/") + "/" + part["file"], "", ""))


def fetch(part, base_url, folder, opener=https_open, timeout=60):
    """Download one part into `folder` and keep it only when size and SHA-256 match.

    The bytes go to a temporary file and move into place, under the part's SHA-256, after
    the check. A part already there and correct is not downloaded again; a link or junction
    where the part belongs is refused, not replaced. Only https is read, and a redirect to
    anything else is refused. The caller decides when to call this: the runtime never does
    on its own. Returns the path; load with load_part.
    """
    url = part_url(base_url, part)
    folder = check_folder(folder, create=True)
    target = os.path.join(folder, local_name(part))
    try:
        if _linked(os.lstat(target)):
            raise LibraryError(f"A symbolic link or junction stands where {part['file']} belongs; remove it first.")
    except FileNotFoundError:
        pass
    try:
        read_verified(folder, part)
        return target
    except LibraryError:
        pass   # absent or damaged: fetched below
    digest, size = hashlib.sha256(), 0
    handle, temporary = tempfile.mkstemp(dir=folder, prefix=".fetch-")
    try:
        with os.fdopen(handle, "wb") as out:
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
        if size != part["bytes"] or digest.hexdigest() != part["sha256"]:
            raise LibraryError(f"{part['file']} does not match the manifest's size and SHA-256; it was not kept.")
        check_folder(folder)
        os.replace(temporary, target)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)
    return target


def pull_part(part, base_url, folder, hub_id, opener=https_open, timeout=60):
    """fetch, then load_part. A file that matches its checksum but is not a safetensors file
    for this hub, role and build is deleted. Returns the path."""
    target = fetch(part, base_url, folder, opener, timeout)
    try:
        load_part(folder, part, hub_id)
    except LibraryError:
        try:
            if not _linked(os.lstat(target)):
                os.remove(target)
        except OSError:
            pass
        raise
    return target
