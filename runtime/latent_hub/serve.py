"""The mapper library in the runtime: its routes on the MapperRegistry. Standard library.

At startup, with
  LATENT_HUB=<library folder>         where the pull command stored the parts
  LATENT_HUB_MODELS=<id>,<id>[,...]   the models the runtime loads
the runtime computes each model's build key from its files (buildkey.key_of), asks the
shipped library (registry.shipped, never a manifest from elsewhere) about every ordered
pair, and loads both parts of each offered route through every check in store.load_part
(folder, file, size and SHA-256 from the manifest, safetensors only, header). A route
whose parts pass is registered; a pair the library refuses, or whose parts fail, is kept
as a refusal, so POST /latent/transfer answers 501 with a sentence that names the model
and the reason. Nothing is downloaded here: that is the pull command, which the user runs.

Running the parts on the loaded models is T1b's runner. Until it exists a verified route
answers 501 saying so; `runner_factory(route, parts, pins)` is where it plugs in, and it
must load each model from its pinned snapshot folder. A pair the hub decides (a route or a
refusal) cannot also be served by LATENT_MAPPER: the runtime stops and says so. A hub route's
receipt carries the hub id, the library, the route's kind and both parts' SHA-256.
"""
from latent_pool import ApiError

from . import buildkey, registry as shipped_registry
from .library import NAME, LibraryError, NotCovered
from .store import check_folder, load_part

MAX_LOADED_BYTES = 8 << 30   # mapper parts held in memory at once, for every route together
NOT_BUILT = ("The mapper parts for {pair} are in the library folder and verified, but this runtime cannot "
             "run hub routes yet (T1b builds the runner).")
NOT_CACHED = ("{model} is not in the local model cache, so its build is unknown and the mapper library "
              "offers no route for it.")


class HubRoute:
    """One offered route: its verified parts, the runner that uses them, the receipt fields."""

    def __init__(self, library, route, sender, receiver, parts, runner=None):
        self.sender, self.receiver, self.parts, self.runner = sender, receiver, parts, runner
        self.fields = {
            "hub": route["hub"], "hubLibrary": library.label, "routeKind": route["kind"],
            "encoderSha256": route["encoder"]["sha256"] if route["encoder"] else None,
            "decoderSha256": route["decoder"]["sha256"] if route["decoder"] else None,
        }

    def __call__(self, body):
        if self.runner is None:
            raise ApiError(501, NOT_BUILT.format(pair=f"{self.sender} to {self.receiver}"))
        result = dict(self.runner(body))
        receipt = dict(result.get("receipt") or {})
        receipt.update({"sender": self.sender, "receiver": self.receiver, **self.fields})
        result["receipt"] = receipt
        return result


def _pin(value):
    """A loaded model's pin: {"key", "revision", "snapshot"} (buildkey.pin_of), from a pin or a bare key."""
    if value is None or isinstance(value, dict):
        return value
    return {"key": value, "revision": None, "snapshot": None}


def register_library(registry, library, folder, loaded, runner_factory=None, max_bytes=None):
    """Register every ordered pair of `loaded` ({model id: pin, key or None}) on `registry`, as a
    route or as a refusal, and return the (sender, receiver) pairs registered as routes.

    Each part is read and checked once, however many routes use it. Without a runner the
    checked bytes are not kept (only the header and tensor index are). With one, the parts
    held together may not pass `max_bytes` (MAX_LOADED_BYTES); a route that would is refused
    by name. `runner_factory(route, parts, pins)` gets each end's pin and must load the models
    from their pinned snapshot folders, so the files that run are the files the keys came from.
    """
    folder = check_folder(folder)
    limit = MAX_LOADED_BYTES if max_bytes is None else max_bytes
    pins = {model: _pin(value) for model, value in loaded.items()}
    served, checked, held = [], {}, 0
    for sender in sorted(pins):
        for receiver in sorted(pins):
            if sender == receiver:
                continue
            missing = next((model for model in (sender, receiver) if pins[model] is None), None)
            if missing is not None:
                registry.refuse(sender, receiver, NOT_CACHED.format(model=missing))
                continue
            try:
                route = library.route(pins[sender]["key"], pins[receiver]["key"], sender, receiver)
            except NotCovered as refusal:
                registry.refuse(sender, receiver, refusal.message)
                continue
            # The parts this route would add are checked first and charged to the limit only once
            # the route is registered, so a refused route never holds memory or budget.
            needed = [(role, route[role]) for role in ("encoder", "decoder") if route[role] is not None]
            new = {part["sha256"]: part["bytes"] for _, part in needed if part["sha256"] not in checked}
            parts, fresh, role = {}, {}, None
            try:
                if runner_factory and held + sum(new.values()) > limit:
                    role = next(role for role, part in needed if part["sha256"] in new)
                    raise LibraryError(f"holding it would pass the runtime's limit of {limit} bytes of mapper parts")
                for role, part in needed:
                    digest = part["sha256"]
                    if digest not in checked and digest not in fresh:
                        metadata, index, data = load_part(folder, part, route["hub"])
                        fresh[digest] = (metadata, index, data if runner_factory else None)
                        data = None   # without a runner the bytes go now, not at the next part
                    parts[role] = checked.get(digest) or fresh[digest]
            except LibraryError as error:
                registry.refuse(sender, receiver,
                                f"{library.label} cannot use its {role} for {sender} -> {receiver}: {error}")
                continue
            checked.update(fresh)
            held += sum(new.values()) if runner_factory else 0
            ends = {"sender": pins[sender], "receiver": pins[receiver]}
            runner = runner_factory(route, parts, ends) if runner_factory else None
            registry.register(sender, receiver, HubRoute(library, route, sender, receiver, parts, runner),
                              name=f"{sender} -> {receiver} (hub {route['hub']}, {route['kind']})", exclusive=True)
            served.append((sender, receiver))
    return served


def models_from_env(env):
    models = [model.strip() for model in env.get("LATENT_HUB_MODELS", "").split(",") if model.strip()]
    if len(set(models)) < 2:
        raise SystemExit("LATENT_HUB_MODELS must name at least two different model ids, separated by commas.")
    if not all(NAME.fullmatch(model) for model in models):
        raise SystemExit("LATENT_HUB_MODELS holds a name that is not a model id such as org/name.")
    return sorted(set(models))


def register_hub_from_env(registry, env, library=None, runner_factory=None):
    """LATENT_HUB=<folder> registers the shipped library's routes for LATENT_HUB_MODELS.
    `library` is for tests only; the runtime always uses registry.shipped()."""
    folder = env.get("LATENT_HUB")
    if not folder:
        return None
    try:
        library = library or shipped_registry.shipped()   # first: a missing manifest is the first thing said
        check_folder(folder)
    except LibraryError as error:
        raise SystemExit(f"LATENT_HUB is set, but: {error}") from None
    models = models_from_env(env)
    loaded = {model: buildkey.pin_of(model, env) for model in models}
    try:
        return register_library(registry, library, folder, loaded, runner_factory)
    except ValueError:
        raise SystemExit("LATENT_MAPPER and LATENT_HUB both decide a model pair; set only one of them for it.") from None
