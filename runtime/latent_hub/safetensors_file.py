"""Ruslan's rule 1: a library file reaches the runtime only as safetensors. Standard library.

The safetensors format is an 8-byte little-endian header length, a JSON header and the
raw tensor bytes. It holds no code, so loading it runs nothing. This module checks the
whole layout itself, from bytes that store.read_verified already matched against the
shipped manifest, and only then are tensors made (with torch.frombuffer, see `tensors`).
A pickle or a `torch.save` archive is refused by name even when its checksum matches:
the checksum says the bytes are the ones we listed, not that they are safe to unpickle.

Each file also names what it is for. Its metadata holds exactly:
  format  "context-ledger-mapper"
  hub     the hub id of the manifest
  role    "encoder" or "decoder"
  build   the build key of the model it belongs to
and optionally `config`, a JSON string the module is built from. The loader refuses a
file whose header does not match the manifest's part, so parts of two hubs never mix.
"""
import json
import struct

from .library import LibraryError

FORMAT = "context-ledger-mapper"
HEADER_KEYS = ("format", "hub", "role", "build")
OPTIONAL_KEYS = ("config",)
MAX_HEADER_BYTES = 16 << 20
MAX_TENSORS = 4096
MAX_NAME = 256
MAX_RANK = 8
MAX_DIM = 1 << 40
MAX_ELEMENTS = (1 << 62) - 1
# dtype -> (bytes per element, torch attribute name)
DTYPES = {"F64": (8, "float64"), "F32": (4, "float32"), "F16": (2, "float16"), "BF16": (2, "bfloat16"),
          "I64": (8, "int64"), "I32": (4, "int32"), "I16": (2, "int16"), "I8": (1, "int8"),
          "U8": (1, "uint8"), "BOOL": (1, "bool")}


def _kind(data):
    """What a refused file looks like, for the message: the usual unsafe formats by name."""
    if data[:2] in (b"\x80\x02", b"\x80\x03", b"\x80\x04", b"\x80\x05"):
        return "a pickle"
    if data[:4] == b"PK\x03\x04":
        return "a zip archive (what torch.save writes)"
    return "not safetensors"


def _refuse(name, data, why):
    kind = _kind(data)
    if kind != "not safetensors":
        raise LibraryError(f"{name} is {kind}; the runtime loads only safetensors files.")
    raise LibraryError(f"{name} is not a safetensors file: {why}. The runtime loads only safetensors files.")


def _finite(text):
    value = float(text)
    if value != value or value in (float("inf"), float("-inf")):   # 1e999 decodes to infinity
        raise ValueError(f"{text} is not a finite number")
    return value


def _no_constant(name):
    raise ValueError(f"{name} is not JSON")


def _no_repeats(pairs):
    seen = {}
    for key, value in pairs:
        if key in seen:
            raise ValueError("a key is repeated")
        seen[key] = value
    return seen


def _elements(shape):
    """The element count of `shape`, or None when torch could not lay it out: the product of
    its non-zero dimensions (its largest stride) must fit a signed 64-bit integer. Rank and
    dimensions are bounded before this runs, so the arithmetic is small."""
    strides = 1
    for n in shape:
        strides *= max(n, 1)
    if strides > MAX_ELEMENTS:
        return None
    count = 1
    for n in shape:
        count *= n
    return count


def parse(data, name="The file"):
    """(metadata, index) of a safetensors file, or LibraryError. index maps each tensor name
    to (dtype, shape, start, end), offsets into the data that follows the header. Anything
    else a malformed file could raise is turned into a refusal, never a crash."""
    try:
        return _parse(data, name)
    except LibraryError:
        raise
    except (TypeError, ValueError, OverflowError, RecursionError, MemoryError, struct.error):
        raise LibraryError(f"{name} is not a safetensors file this runtime reads.") from None


def _parse(data, name):
    if not isinstance(data, (bytes, bytearray, memoryview)):
        raise LibraryError(f"{name} must be bytes.")
    data = bytes(data)
    if len(data) < 8:
        _refuse(name, data, "it is shorter than its header length")
    (size,) = struct.unpack("<Q", data[:8])
    if size < 2 or size > MAX_HEADER_BYTES or 8 + size > len(data):
        _refuse(name, data, "its header length does not fit the file")
    raw = data[8:8 + size]
    if raw[:1] != b"{":
        _refuse(name, data, "its header is not a JSON object")
    try:
        header = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_repeats, parse_int=_unsigned,
                            parse_float=_no_float, parse_constant=_no_constant)
    except (UnicodeDecodeError, ValueError, RecursionError):   # RecursionError: JSON nested too deep
        _refuse(name, data, "its header is not JSON without repeated keys")
    if not isinstance(header, dict):
        _refuse(name, data, "its header is not a JSON object")
    if not strict_text(header):
        _refuse(name, data, "its header holds text that is not valid Unicode (an escaped lone surrogate)")
    metadata = header.pop("__metadata__", {})
    if not isinstance(metadata, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in metadata.items()):
        _refuse(name, data, "its metadata is not text")
    if len(header) > MAX_TENSORS:
        _refuse(name, data, "it lists too many tensors")
    body = len(data) - 8 - size
    index, spans = {}, []
    for key, entry in header.items():
        if not (0 < len(key) <= MAX_NAME and key.isascii() and key.isprintable()):
            _refuse(name, data, "a tensor name is not short printable ASCII")
        if not isinstance(entry, dict) or set(entry) != {"dtype", "shape", "data_offsets"}:
            _refuse(name, data, "a tensor entry is not dtype, shape and data_offsets")
        dtype, shape, offsets = entry["dtype"], entry["shape"], entry["data_offsets"]
        if not isinstance(dtype, str) or dtype not in DTYPES:
            _refuse(name, data, "a tensor has a dtype this runtime does not read")
        if (not isinstance(shape, list) or len(shape) > MAX_RANK
                or not all(type(n) is int and 0 <= n <= MAX_DIM for n in shape)):
            _refuse(name, data, "a tensor shape is not a short list of counts")
        if (not isinstance(offsets, list) or len(offsets) != 2
                or not all(type(n) is int for n in offsets) or not 0 <= offsets[0] <= offsets[1] <= body):
            _refuse(name, data, "a tensor's offsets are outside the data")
        elements = _elements(shape)
        if elements is None or offsets[1] - offsets[0] != elements * DTYPES[dtype][0]:
            _refuse(name, data, "a tensor's size does not match its shape")
        index[key] = (dtype, tuple(shape), offsets[0], offsets[1])
        spans.append((offsets[0], offsets[1]))
    at = 0
    for start, end in sorted(spans):
        if start != at:
            _refuse(name, data, "its tensors overlap or leave a gap")
        at = end
    if at != body:
        _refuse(name, data, "its tensors do not cover the data exactly")
    return metadata, index


def check_header(metadata, part, hub_id, name="The file"):
    """Raise unless a file's metadata names this hub, this part's role and its build."""
    extra = set(metadata) - set(HEADER_KEYS) - set(OPTIONAL_KEYS)
    missing = [key for key in HEADER_KEYS if key not in metadata]
    if missing or extra:
        raise LibraryError(f"{name} has a header without {', '.join(missing) or 'the expected keys'}"
                           + (" or with unknown keys" if extra else "") + "; it is not loaded.")
    expected = {"format": FORMAT, "hub": hub_id, "role": part["role"], "build": part["build"]}
    wrong = [key for key in HEADER_KEYS if metadata[key] != expected[key]]
    if wrong:
        raise LibraryError(f"{name} says it is for another {', '.join(wrong)} than the manifest gives; "
                           "it is not loaded.")
    if "config" in metadata:
        try:
            config = json.loads(metadata["config"], object_pairs_hook=_no_repeats, parse_constant=_no_constant,
                                parse_float=_finite)
        except (ValueError, RecursionError):
            config = None
        if not isinstance(config, dict) or not strict_text(config):
            raise LibraryError(f"{name} has a config that is not a JSON object of valid text; it is not loaded.")


def _unsigned(token):
    """An integer token of the outer header, which holds only offsets and dimensions: unsigned,
    as the reference decoder reads them. `-0` decodes to 0 in Python but is refused there."""
    if token.startswith("-"):
        raise ValueError("a signed number in a safetensors header")
    return int(token)


def _no_float(token):
    raise ValueError("a fractional number in a safetensors header")


def strict_text(value):
    """Whether every key and string in a decoded JSON value is valid Unicode. Python's JSON
    decoder accepts an escaped lone surrogate (\\ud800), which the reference safetensors decoder
    refuses; such a string cannot be encoded as UTF-8. Walked without recursion."""
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            stack.extend(item.keys())
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
        elif isinstance(item, str):
            try:
                item.encode("utf-8")
            except UnicodeEncodeError:
                return False
    return True


def write(tensors, metadata):
    """The bytes of a safetensors file. tensors: {name: (dtype, shape, raw bytes)}.
    Used to make files (and by the tests); the output always passes `parse`."""
    header, offset, blobs = {}, 0, []
    for key in sorted(tensors):
        dtype, shape, raw = tensors[key]
        header[key] = {"dtype": dtype, "shape": list(shape), "data_offsets": [offset, offset + len(raw)]}
        offset += len(raw)
        blobs.append(bytes(raw))
    if metadata:
        header["__metadata__"] = dict(metadata)
    text = json.dumps(header, separators=(",", ":"), sort_keys=True).encode("utf-8")
    text += b" " * (-len(text) % 8)   # the format aligns the data to 8 bytes
    return struct.pack("<Q", len(text)) + text + b"".join(blobs)


def tensors(data, index):
    """{name: torch tensor} from bytes `parse` accepted. Needs torch; copies the bytes."""
    import torch
    body = memoryview(bytes(data))[8 + struct.unpack("<Q", bytes(data[:8]))[0]:]
    out = {}
    for key, (dtype, shape, start, end) in index.items():
        kind = getattr(torch, DTYPES[dtype][1])
        if end == start:
            out[key] = torch.empty(shape, dtype=kind)
        else:
            # bytearray already copies the bytes, so the tensor owns its memory without a clone.
            out[key] = torch.frombuffer(bytearray(body[start:end]), dtype=kind).reshape(shape)
    return out
