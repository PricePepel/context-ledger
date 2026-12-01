"""M2b: serve a trained cross-family mapper at POST /latent/transfer.

The sender model prefills the document, the mapper writes the receiver's KV cache,
and the receiver answers the question from that cache without reading the text.
Tensors never leave this process: the response is the receiver's answer text plus a
receipt. The answer carries no citations, so it is marked unverified, like the M2a
answer field.

Body: {"sender", "receiver", "question", and exactly one of "text" or "paths"}.
Paths follow the M2a rules (under LATENT_ROOT, no secrets, size limits).
"""
import io
import os
import stat
import threading
import time

from . import ApiError
from .prefix import load_files

FIELDS = frozenset({"sender", "receiver", "question", "text", "paths", "maxNewTokens"})
MAX_TEXT_CHARS = 8000
MAX_QUESTION_CHARS = 2000
MAX_NEW_TOKENS = 64
SLOT_WAIT_SECONDS = 5.0
BUSY = "The transfer model is busy. Try again shortly."


class TransferService:
    """One trained pair on one device; requests run one at a time."""

    def __init__(self, root, pair, max_tokens=384, slot_wait=SLOT_WAIT_SECONDS):
        self.root = root
        self.pair = pair
        self.max_tokens = max_tokens
        self.slot_wait = slot_wait
        self._slot = threading.Lock()

    def document(self, body):
        has_text, has_paths = "text" in body, "paths" in body
        if has_text == has_paths:
            raise ApiError(400, "Send exactly one of text or paths.")
        if has_text:
            text = body["text"]
            if not isinstance(text, str) or not text.strip():
                raise ApiError(400, "text must be a non-empty string.")
            if len(text) > MAX_TEXT_CHARS:
                raise ApiError(413, f"text is longer than {MAX_TEXT_CHARS} characters.")
            return text, None
        files = load_files(self.root, body["paths"])
        passage = "\n\n".join("\n".join(lines) for _, lines in files)
        # The same character cap as text mode, checked before any tokenizing (review finding 2).
        if len(passage) > MAX_TEXT_CHARS:
            raise ApiError(413, f"The files hold more than {MAX_TEXT_CHARS} characters.")
        return passage, [path for path, _ in files]

    def __call__(self, body):
        extra = sorted(set(body) - FIELDS)
        if extra:
            raise ApiError(400, f"Unknown field(s): {', '.join(extra)}. Allowed: {', '.join(sorted(FIELDS))}.")
        question = body.get("question")
        if not isinstance(question, str) or not question.strip():
            raise ApiError(400, "question must be a non-empty string.")
        if len(question) > MAX_QUESTION_CHARS:
            raise ApiError(400, f"question is longer than {MAX_QUESTION_CHARS} characters.")
        limit = body.get("maxNewTokens", 32)
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= MAX_NEW_TOKENS:
            raise ApiError(400, f"maxNewTokens must be an integer from 1 to {MAX_NEW_TOKENS}.")
        passage, paths = self.document(body)

        from latent_transfer.data import doc_text, question_suffix  # torch is only needed when serving M2b
        document = doc_text(passage)
        if not self._slot.acquire(timeout=self.slot_wait):
            raise ApiError(503, BUSY)
        try:
            # Tokenizers are not shared across threads: count tokens inside the slot.
            tokens = len(self.pair.receiver_tok(document, add_special_tokens=False)["input_ids"])
            sender_tokens = len(self.pair.sender_tok(document, add_special_tokens=False)["input_ids"])
            if max(tokens, sender_tokens) > self.max_tokens:
                raise ApiError(413, f"The document is {max(tokens, sender_tokens)} tokens; this mapper was "
                                    f"trained on at most {self.max_tokens}.")
            started = time.perf_counter()
            answer, receipt = self.pair.answer_from_sender(document, question_suffix(question), limit)
            receipt["totalMs"] = round((time.perf_counter() - started) * 1000, 2)
        finally:
            self._slot.release()
        receipt.update({"sender": self.pair.sender_name, "receiver": self.pair.receiver_name,
                        "mapperId": self.pair.checkpoint_id})
        for key in ("alignMs", "senderMs", "mapperMs"):
            receipt[key] = round(receipt[key], 2)
        result = {"mode": "transfer", "answer": answer, "answerVerified": False, "receipt": receipt}
        if paths:
            result["paths"] = paths
        return result


INSIDE = ("LATENT_MAPPER points into the LATENT_HUB library folder. Library files load only "
          "through the hub's checks; keep direct mapper checkpoints in a folder of their own.")
LINKED = ("LATENT_MAPPER has more than one hard link, so it may also be a LATENT_HUB library entry; "
          "keep direct mapper checkpoints as a file of their own.")
NOT_ANCHORED = ("LATENT_MAPPER and LATENT_HUB cannot be set together on this system: it cannot open the "
                "checkpoint in a way that proves it is outside the library folder. Set only one of them.")
READ_FLAGS = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
# Opening relative to a folder's descriptor (POSIX) binds the outside-library check to what is opened.
ANCHORED = os.open in os.supports_dir_fd and hasattr(os, "O_DIRECTORY") and hasattr(os, "O_NOFOLLOW")


def _resolved(path):
    """The path with every link followed in traversal order (realpath; never abspath first,
    which would fold `..` before a link is followed)."""
    return os.path.realpath(os.path.expanduser(path))


def _library(folder):
    """The library folder as the store uses it (latent_hub.store._folder: abspath, which folds
    `..` first, then a path the store has checked holds no link), resolved for comparison. Using
    the store's reading keeps both guards on the one folder the hub actually loads from."""
    return os.path.realpath(os.path.abspath(os.path.expanduser(folder)))


def inside_library(path, library):
    """Whether `path` resolves to somewhere inside the `library` folder: links, junctions, `..`
    after a link, and case or short names (by comparing folder identities) are all followed."""
    if not path or not library:
        return False
    target, folder = _resolved(path), _library(library)
    try:
        if os.path.commonpath([os.path.normcase(target), os.path.normcase(folder)]) == os.path.normcase(folder):
            return True
    except ValueError:   # different drives
        pass
    try:
        held = os.stat(folder)
    except OSError:
        return False
    if not held.st_ino:
        return False   # no identities here; the path comparison above is all there is
    parent = os.path.dirname(target)
    while True:
        try:
            info = os.stat(parent)
            if (info.st_dev, info.st_ino) == (held.st_dev, held.st_ino):
                return True
        except OSError:
            pass
        up = os.path.dirname(parent)
        if up == parent:
            return False
        parent = up


def read_checkpoint(path, library):
    """The bytes of the direct mapper checkpoint, read once from its resolved path, after
    checking that it is not inside the library folder. Nothing opens the path again: the
    caller parses these bytes, so a path swapped after the check cannot be read."""
    if inside_library(path, library):
        raise SystemExit(INSIDE)
    target = _resolved(path)
    if library and not ANCHORED:
        raise SystemExit(NOT_ANCHORED)
    handle = _open_anchored(target, library) if library else os.open(target, READ_FLAGS)
    with os.fdopen(handle, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise OSError("not a regular file")
        if library and info.st_nlink != 1:   # a second name could be a library entry
            raise SystemExit(LINKED)
        data = stream.read()
    if _resolved(path) != target or inside_library(target, library):
        raise SystemExit(INSIDE)
    return data


def _open_anchored(target, library):
    """A descriptor on `target` (an absolute, resolved path) opened one component at a time,
    each relative to the folder before it and never through a link (O_NOFOLLOW), refusing if
    any folder on the way is the library folder. What is checked is what is opened: no path
    is looked up twice. POSIX only (ANCHORED)."""
    try:
        held = os.stat(_library(library))
        library_id = (held.st_dev, held.st_ino)
    except OSError:
        library_id = None   # no library folder: the hub refuses to start anyway
    parts = [p for p in target.split(os.sep) if p]
    if not parts:
        raise OSError("the root folder is not a checkpoint file")
    folder = os.open(os.sep, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for name in [None, *parts[:-1]]:
            if name is not None:
                step = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
                os.close(folder)
                folder = step
            info = os.fstat(folder)
            if library_id and (info.st_dev, info.st_ino) == library_id:
                raise SystemExit(INSIDE)
        return os.open(parts[-1], READ_FLAGS, dir_fd=folder)
    finally:
        os.close(folder)


def register_from_env(registry, root, env):
    """LATENT_MAPPER=<checkpoint> loads one trained pair at startup (needs torch).

    It runs on LATENT_MAPPER_DEVICE if set, else on CUDA when available, else on the CPU.
    """
    checkpoint = env.get("LATENT_MAPPER")
    if not checkpoint:
        return None
    from latent_transfer.pair import TransferPair
    import torch
    try:
        data = read_checkpoint(checkpoint, env.get("LATENT_HUB"))   # refuses the library before reading
        state = torch.load(io.BytesIO(data), map_location="cpu", weights_only=True)
        del data
        sender, receiver = state["sender"], state["receiver"]
    except (OSError, RuntimeError, KeyError, TypeError) as error:
        # ascii() escapes control, format and bidi characters in the path and the message
        raise SystemExit(f"LATENT_MAPPER is not a usable mapper checkpoint: {ascii(checkpoint)} "
                         f"({ascii(str(error))})") from None
    if registry.decided(sender, receiver):   # before any model is loaded
        raise SystemExit("LATENT_MAPPER and LATENT_HUB both decide this model pair; set only one of them for it.")
    device = env.get("LATENT_MAPPER_DEVICE") or ("cuda" if torch.cuda.is_available() else "cpu")
    pair = TransferPair(sender, receiver, device=device, checkpoint=state)   # the state read above, not the path
    service = TransferService(root, pair)
    try:
        registry.register(sender, receiver, service, name=f"{sender} -> {receiver} ({pair.checkpoint_id})",
                          exclusive=True)
    except ValueError:
        raise SystemExit("LATENT_MAPPER and LATENT_HUB both decide this model pair; set only one of them for it.") from None
    return service
