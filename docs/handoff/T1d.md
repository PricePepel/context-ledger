## Current checkpoint — mapper library in the runtime (T1d, 2026-11-30)

T1d connects T1a's library to the runtime. Eval: `docs/evals.md`, section "T1d — Mapper library in the runtime". Nothing was downloaded and no GPU was used.

- **Ruslan's rules, met first.** The runtime turns a library file into tensors only through `latent_hub/safetensors_file.py`, a safetensors parser in the standard library; a pickle or `torch.save` file is refused even when its checksum matches. Sizes and SHA-256s come only from `runtime/latent_hub/manifest.json` in the package (`registry.shipped`, no path or option anywhere). Each file's header must name the manifest's hub, role and build.
- **Folder.** `store.py` (the file functions, moved from `library.py`) refuses a library folder that is a symbolic link or junction, and a part that is a link, has a second hard link, or changes between `lstat` and open. A junction test runs on Windows.
- **Runtime.** `LATENT_HUB=<folder>` with `LATENT_HUB_MODELS=<ids>` computes build keys from the models' cached files (`buildkey.py`) and registers each offered route, or the library's refusal sentence, on the `MapperRegistry`. The receipt gains `hub`, `hubLibrary`, `routeKind`, `encoderSha256` and `decoderSha256`, and `src/latent.mjs` keeps them.
- **Pull.** `python -m latent_hub pull --model … --from https://… [--folder …] --yes`, run from `runtime/`.

What the next owner should know:

- The package ships **no manifest yet**, so `LATENT_HUB` stops the runtime with a sentence saying so, and the pull command does the same. Shipping one needs parts converted to safetensors with the header above, a host for the files, and Ruslan's licence decision on Qwen2.5-3B (mapper-hub.md section 6).
- A verified hub route answers 501 until T1b's runner exists; it plugs in as `serve.register_library(..., runner_factory=...)`.
- `LATENT_MAPPER` (a direct checkpoint) and `LATENT_HUB` cannot be set together (review round 14): run one or the other. Open findings that did not block are on Backlog card T1f; T1e holds the runner work. The stop rule and its round-12 refinement, which narrows the threat model and needs Ruslan's confirmation, are in the T1d section of `docs/evals.md`.
- Hashing the weights at startup reads every weights file once. If that is slow for large models, cache the digests by size and modification time in a later card.
- The checkpoint order in `buildkey.CHECKPOINTS` follows transformers 4.57 loading from a snapshot folder (single file before its index, safetensors before `.bin`). If the runner pins another transformers version or passes loader options such as `use_safetensors`, check that order again. Pull publishes only by a hard link relative to the folder handle (POSIX) or by `rename` on Windows, and refuses elsewhere.
