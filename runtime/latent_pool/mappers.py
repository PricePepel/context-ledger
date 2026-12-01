"""M2b: a registry of trained latent mappers between model pairs.

A mapper carries a sender model's KV cache into a receiver model of a different
family. The registry keys mappers by (sender model hash, receiver model hash) and
backs GET /latent/mappers and POST /latent/transfer. It starts empty. When the
runtime starts with LATENT_MAPPER=<checkpoint>, transfer.register_from_env loads
that one trained pair and registers its TransferService here. One pair is trained
so far (Qwen2.5-0.5B to SmolLM2-360M, docs/m2b-transfer.md).

/latent/transfer answers 501 when no mapper is registered for the requested
sender and receiver, for example when LATENT_MAPPER is not set. T1d: with LATENT_HUB the
mapper library registers its routes here, and a pair the library refuses is kept as a
refusal, so the 501 carries the library's own sentence (it names the model and the reason).
"""

import hashlib
import threading

from . import ApiError

NO_MAPPER = "No trained mapper for this model pair."


def model_hash(model_id):
    """sha256 hex of the model id string, e.g. "Qwen/Qwen2.5-7B-Instruct-AWQ"."""
    return hashlib.sha256(model_id.encode("utf-8")).hexdigest()


class MapperRegistry:
    """Mappers keyed by (sender model hash, receiver model hash)."""

    def __init__(self):
        self._pairs = {}
        self._refused = {}
        self._lock = threading.Lock()

    def register(self, sender_model, receiver_model, mapper, name=None, exclusive=False):
        """mapper is a callable taking the transfer request body and returning a dict. With
        exclusive, a pair that already has a mapper or a refusal raises ValueError instead of
        being replaced, so two sources (LATENT_HUB, LATENT_MAPPER) never silently override."""
        key = (model_hash(sender_model), model_hash(receiver_model))
        with self._lock:
            if exclusive and (key in self._pairs or key in self._refused):
                raise ValueError(f"{sender_model} -> {receiver_model} is already decided by another mapper source.")
            self._pairs[key] = {"mapper": mapper, "name": name or f"{sender_model} -> {receiver_model}"}

    def refuse(self, sender_model, receiver_model, message):
        """Keep why a pair is not served; transfer answers 501 with this message. A pair that
        already has a mapper raises ValueError: a refusal never hides behind another source."""
        key = (model_hash(sender_model), model_hash(receiver_model))
        with self._lock:
            if key in self._pairs:
                raise ValueError(f"{sender_model} -> {receiver_model} is already decided by another mapper source.")
            self._refused[key] = {"sender": sender_model, "receiver": receiver_model, "reason": message}

    def decided(self, sender_model, receiver_model):
        """Whether the pair already has a mapper or a refusal."""
        key = (model_hash(sender_model), model_hash(receiver_model))
        with self._lock:
            return key in self._pairs or key in self._refused

    def listing(self):
        """GET /latent/mappers: the served pairs, and the refused ones when there are any."""
        with self._lock:
            refused = [dict(entry) for key, entry in sorted(self._refused.items()) if key not in self._pairs]
        return {"pairs": self.pairs(), **({"refused": refused} if refused else {})}

    def lookup(self, sender_model, receiver_model):
        with self._lock:
            entry = self._pairs.get((model_hash(sender_model), model_hash(receiver_model)))
        return entry["mapper"] if entry else None

    def pairs(self):
        with self._lock:
            return [
                {"sender": sender, "receiver": receiver, "name": entry["name"]}
                for (sender, receiver), entry in sorted(self._pairs.items())
            ]

    def transfer(self, body):
        sender, receiver = body.get("sender"), body.get("receiver")
        if not isinstance(sender, str) or not sender or not isinstance(receiver, str) or not receiver:
            raise ApiError(400, "sender and receiver must be model id strings.")
        mapper = self.lookup(sender, receiver)
        if mapper is None:
            with self._lock:
                refused = self._refused.get((model_hash(sender), model_hash(receiver)))
            raise ApiError(501, refused["reason"] if refused else NO_MAPPER)
        return mapper(body)
