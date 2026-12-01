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
answers 501 saying so; `runner_factory(route, parts)` is where it plugs in. A hub route's
receipt carries the hub id, the library, the route's kind and both parts' SHA-256.
"""
from latent_pool import ApiError

from . import buildkey, registry as shipped_registry
from .library import NAME, LibraryError, NotCovered
from .store import check_folder, load_part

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


def register_library(registry, library, folder, loaded, runner_factory=None):
    """Register every ordered pair of `loaded` ({model id: build key or None}) on `registry`,
    as a route or as a refusal. Returns the (sender, receiver) pairs registered as routes."""
    folder = check_folder(folder)
    served, loaded_parts = [], {}   # each part is read and checked once, however many routes use it
    for sender in sorted(loaded):
        for receiver in sorted(loaded):
            if sender == receiver:
                continue
            missing = next((model for model in (sender, receiver) if loaded[model] is None), None)
            if missing is not None:
                registry.refuse(sender, receiver, NOT_CACHED.format(model=missing))
                continue
            try:
                route = library.route(loaded[sender], loaded[receiver], sender, receiver)
            except NotCovered as refusal:
                registry.refuse(sender, receiver, refusal.message)
                continue
            parts = {}
            try:
                for role in ("encoder", "decoder"):
                    if route[role] is not None:
                        digest = route[role]["sha256"]
                        if digest not in loaded_parts:
                            loaded_parts[digest] = load_part(folder, route[role], route["hub"])
                        parts[role] = loaded_parts[digest]
            except LibraryError as error:
                registry.refuse(sender, receiver, f"{library.label} cannot use its {role} for this hand-off: {error}")
                continue
            runner = runner_factory(route, parts) if runner_factory else None
            registry.register(sender, receiver, HubRoute(library, route, sender, receiver, parts, runner),
                              name=f"{sender} -> {receiver} (hub {route['hub']}, {route['kind']})")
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
    models = models_from_env(env)
    try:
        library = library or shipped_registry.shipped()
        check_folder(folder)
    except LibraryError as error:
        raise SystemExit(f"LATENT_HUB is set, but: {error}") from None
    loaded = {model: buildkey.key_of(model, env) for model in models}
    return register_library(registry, library, folder, loaded, runner_factory)
