## T1d — Mapper library in the runtime (defined 2026-11-30, before the code)

Card: T1d on the delivery board. It connects T1a's library (`runtime/latent_hub/library.py`, PR #111) to the runtime. Design: `docs/mapper-hub.md` section 5. This card and its tests download no model and no mapper. The pull command is for the user to run.

### What is built

- **Ruslan's rule 1, safetensors only** (`latent_hub/safetensors_file.py`, standard library). The runtime turns a library file into tensors only through a parser of the safetensors format written here. The parser expects:
  - an 8-byte header length;
  - a JSON header with no repeated keys;
  - tensors whose offsets cover the data exactly, with no gap or overlap;
  - metadata made only of strings.

  A pickle, a `torch.save` archive or anything else is refused by name, even when its SHA-256 matches the manifest. Nothing in `latent_hub` calls `torch.load`, `pickle` or `numpy.load`. Tensors are made with `torch.frombuffer` from the checked bytes, so the `safetensors` package is not needed.
- **Ruslan's rule 2, our own checksums** (`latent_hub/registry.py`). The runtime and the pull command use one manifest only: `runtime/latent_hub/manifest.json`, shipped inside the `latent_hub` package.
  - Neither takes a manifest path, address or option.
  - The server that hosts the files is asked only for the files themselves, never for a manifest or a checksum file. Pull follows https redirects (never to anything else); whatever a redirect returns is only candidate bytes for that part, checked against the shipped manifest and the header, and never a checksum (round 11).
  - The loader reads no checksum from a file's own header.
  - Until parts are published, the package ships no manifest. The runtime (with `LATENT_HUB` set) and the pull command both stop with a sentence saying so.
- **File header** (T1a's Codex finding 12). Each file's safetensors metadata holds exactly `format` (`context-ledger-mapper`), `hub` (the hub id), `role` and `build` (the build key), plus an optional `config`. The loader refuses a file whose values differ from the manifest's part and hub, and a file with other keys.
- **Hardened library folder** (`latent_hub/store.py` for reads, `latent_hub/download.py` for downloads; T1a's Codex finding 2). The file functions move here from `library.py`.
  - The folder is refused when it is a symbolic link, a junction (any reparse point on Windows) or not a folder.
  - A stored part is refused when it is a link or a junction, is not a regular file, or has more than one hard link.
  - A part is also refused when the file opened is not the file `lstat` checked.
  - On POSIX a part is opened with `O_NOFOLLOW`, and the folder is created private to the user.
- **Build keys from the loaded models** (`latent_hub/buildkey.py`, standard library). A model's key is computed from the files `from_pretrained` loads from the local Hugging Face cache (`HF_HUB_CACHE`, else `HF_HOME/hub`, else `~/.cache/huggingface/hub`):
  - the revision, from `refs/main`;
  - the SHA-256 of every weights file and tokenizer file;
  - the shape, from `config.json`;
  - the quantisation, from its `quantization_config`, else `bf16` (the dtype the runtime loads with);
  - the cache type, `bf16`.

  A model that is not in the cache gets no key, and its routes are refused by name. So does a snapshot whose weights the loader would resolve from elsewhere: one with `adapter_config.json` (an adapter that names a base model) or a config with `transformers_weights` (added after review round 7) or `configuration_files` (round 8), or a checkpoint name in another case, which a case-insensitive volume would let the loader open (round 9), or a `tokenizer_config.json` with any explicit file setting (`*_file`, `*_files`), which transformers opens as given (rounds 12 and 13), or any file the loader opens held under another case (round 13), or a `fast_tokenizer_files` field at all, or an `additional_chat_templates` folder (round 14).
- **The registry on `Library`** (`latent_hub/serve.py`). The runtime is started with `LATENT_HUB=<library folder>` and `LATENT_HUB_MODELS=<model ids>`.
  - It computes the keys and asks the library about every ordered pair of two different models (a model handing off to itself needs no mapper).
  - It registers each offered route on the existing `MapperRegistry`, after loading both parts through the checks above.
  - A pair the library refuses is registered as a refusal. `POST /latent/transfer` then answers 501 with the library's own sentence, which names the model and the reason, instead of the generic one.
  - `GET /latent/mappers` lists the routes and the refusals.
- **The receipt.** A hub route's receipt gains `hub`, `hubLibrary`, `routeKind`, `encoderSha256` and `decoderSha256` (null where the pivot stands). The ledger's `cleanTransferReceipt` checks their form and keeps them, so they reach the `latent_transfer` tool's result.
- **The pull command** (`python -m latent_hub pull`, run from `runtime/`). It takes:
  - the models, with `--model` (repeated);
  - the https base address the files are served from, with `--from`;
  - the folder, with `--folder` (default `LATENT_HUB`).

  It prints the files it would fetch, with their sizes and the total, and downloads only with `--yes`. Each file is checked against the shipped manifest, then as safetensors with its header, before it is moved into place. A download that fails before it is moved into place leaves nothing behind, except a `.fetch-` staging file it can no longer confirm as its own or cannot remove, which is left for the user to delete. One that fails the read-back after it was moved into place is reported and its entry is left for the user to remove. A part already in the folder is reported and left alone.

### Threat model (added after review round 4, refined after rounds 5 and 6)

The library folder can be changed by more than the user's own runtime: a sync tool, another account that shares the folder, or a program running as the user. Some of these cannot edit the package or the code, so no guarantee here assumes they can. This card makes two kinds of guarantee, and they differ in strength.

**Integrity of what loads.** This guarantee holds against anyone who can change the folder. From round 12 (the stop rule's refinement) a race that needs another same-user process to change files while the load runs is a non-blocking T1f item, pending Ruslan's confirmation of that narrowing.
- Every load reads a part once and checks it against the shipped manifest (size and SHA-256) and the format (safetensors, header), then uses only those bytes.
- A change in the folder can make a load fail. It never makes other bytes load.
- The server is asked only for bytes. It never decides what is valid.
- The direct `LATENT_MAPPER` checkpoint is trusted configuration outside these rules, and it may not point into the library folder: such a path is refused before it is read (round 9). It is resolved with every link followed in order, read once, and only those bytes are parsed; nothing opens the path again (round 10). Since round 14, `LATENT_MAPPER` and `LATENT_HUB` set together are refused on every system before the checkpoint is opened: rounds 9 to 14 each found a new way (links, `..`, case, races, hard links, a bind mount) for a library file to pose as the direct checkpoint.

**What the pull command writes and removes.** This guarantee is best effort against a folder that changes while the command runs.
- Downloads go to a private staging file and are published without replacing anything: a hard link on POSIX, `rename` on Windows, and both fail if the name exists. Where neither is available, pull refuses before it downloads.
- A part that is already there, valid or not, and any file that appears meanwhile are reported and left alone.
- The command removes only its own staging file, after checking that it is still that file.
- On POSIX, staging, publication, the read-back after publication, and cleanup all go through one open handle on the checked folder.
- On Windows the standard library has no handle-relative calls. The folder's identity is checked again before staging, before publication and before cleanup, and a folder that changed is left untouched.
- Left open: the moment between such a Windows check and the call that follows it, and on POSIX the moment between checking that the staging name still holds this download and removing that name. A writer that swaps an entry in at exactly that moment can have it removed. Neither gap lets a writer choose the bytes the runtime accepts.
- A failure after publication (the read-back fails) leaves the published entry in place and says so: it is no longer only the download's own file.
- Cleanup recognises its staging file by identity. On POSIX the staging file stays open until cleanup, so a replacement cannot reuse its inode; NTFS file IDs change on reuse. On a file system that reports no identity, nothing is removed.
- Left open: publication is by name, so an entry swapped in at the staging name just before the link or rename is what gets published. The check right after publication reports it and leaves it. Every later load checks it independently against the manifest and header, so a tampered entry is refused and a byte-identical one is accepted (rounds 8 and 9).
- A pull reports success only if the published part passes every load check in the same folder.

### What is tested and the expected result

The tests are in `runtime/tests/latent_hub/` and use the standard library only; torch checks skip without torch. They use safetensors files they write themselves, a fake opener in place of a server, and synthetic Hugging Face cache folders.

- E1 (rule 1).
  - A pickle file and a `torch.save`-style zip whose size and SHA-256 are in the manifest are refused at load, with a sentence naming the format.
  - These are also refused: a truncated header, a header length past the end of the file, repeated JSON keys, overlapping or gapped offsets, a shape that does not match its bytes, an unknown dtype, and metadata that is not strings.
  - A source scan finds no `torch.load`, `pickle` or `numpy.load` in `latent_hub`.
  - With torch, a loaded file gives tensors equal to what was written.
- E2 (rule 2).
  - The pull command's parser has no option that takes a manifest.
  - A fake server serves other bytes, plus a `manifest.json` and a `.sha256` file that agree with those bytes. The download is refused, and the server's log shows only the part's own address was requested.
  - A `manifest.json` placed in the library folder is ignored: registration still uses the shipped manifest.
  - `registry.shipped()` reads only the file in the package folder. Without that file, the runtime and the pull command stop with the fixed sentence.
- E3 (header). A file is refused, even when its checksum is in the manifest, if its `hub`, `role` or `build` differs from the manifest, if it lacks one of them, or if it has an extra key.
- E4 (folder).
  - Load and pull refuse the folder when it is a symbolic link (where the OS lets the test make one) or a junction (Windows, `mklink /J`, no admin needed).
  - A part that is a symbolic link, or that has a second hard link, is refused.
  - A part swapped between `lstat` and open is refused.
- E5 (build keys).
  - A synthetic cache gives the same key as `library.build_key` on the same values.
  - Changing one weights byte, one tokenizer byte, the revision or the quantisation changes the key.
  - A model missing from the cache gives no key.
- E6 (registry and receipt). Set-up: a synthetic library and two loaded builds.
  - The offered route is registered. The transfer's receipt carries the hub id, the kind and both SHA-256s.
  - The other direction, which nobody measured, answers 501 with the library's sentence naming the model.
  - A stored part that fails any check at startup leaves its route refused, not served.
  - `tests/latent-transfer.test.mjs`: the ledger keeps the five fields when they are well formed and turns malformed ones to null.
- E7 (pull).
  - Without `--yes`, nothing is downloaded.
  - With `--yes`, the parts of the named models are fetched and stored under their SHA-256.
  - A part that matches its checksum but fails the header check is never moved into place, and no temporary file is left (changed after review round 2: it was checked after publication and then deleted).
- E8. Every earlier test passes, including `runtime/tests/test_latent_hub.py` against the moved file functions.

Clarifications (Ruslan was not asked; the recommended answer was taken for each):
- Q: Which package is "the package" the manifest ships in? → A: The `latent_hub` Python package in the repository (`runtime/latent_hub/manifest.json`). The runtime is not in the npm package, so the checkout's git history covers the manifest.
- Q: Ship a manifest now, for L5's mappers? → A: No, for three reasons:
  - their files are `torch.save` checkpoints;
  - they are not hosted anywhere;
  - the Qwen2.5-3B licence question (mapper-hub.md section 6) is open.

  The package ships no manifest until a card publishes parts in safetensors.
- Q: Does this card run a hub route on the models? → A: No. Running the parts on loaded models is T1b's runner (GPU). Here a verified route is registered with a runner factory. Without one, the route answers 501, saying its parts are verified and the runner is not built yet. The receipt tests use a fake runner.
- Q: Where do the files come from? → A: The user gives the https base address with `--from`. No host is built in, because none has been decided. The host is untrusted either way.
- Q: Check every folder above the library folder for links too? → A: No. Some links on those paths were not made by the user, such as `/var` on macOS or Windows short names in CI. Only the library folder and its files are checked.

### T1d review, round 1 (2026-11-30, a fresh Claude security-reviewer subagent, read-only, of aa27ea9)

The brief asked for Codex, but Codex had hit its usage limit (it resets 2026-12-01 00:21), so an independent Claude subagent did this round from the same brief: the eval, the diff and the walkthrough, with no chat history. A Codex round on the final diff follows (round 2).

Verdict: no high or medium finding. Both of Ruslan's rules hold in the code. None of the findings repeats one from an earlier review in this file.

Fixed, each with a regression test in `runtime/tests/latent_hub/`:

1. *(low)* The test that ignores a hostile `manifest.json` in the folder passed a library argument, so it never reached `registry.shipped()`. It now runs the production path, with `shipped_path` pointed at a package manifest, and keeps the control that shows the hostile manifest would have served the route.
2. *(low)* `GET /latent/mappers` listing refusals, and the call from `server.main`, were not tested through the server. A test now drives `LatentServer` (routes, refusals and a transfer receipt), and another checks that `main` calls the registration.
3. *(low)* The source scan missed `from pickle import`, `torch.jit.load`, `marshal`, `dill`, `shelve`, `joblib` and `cloudpickle`. It now bans all of them.
4. *(low)* A header nested about 100k deep raised `RecursionError`, not a refusal. It is now a refusal; the test nests 200k deep.
5. *(low)* Each ordered pair re-read and re-hashed its parts, so a part was held once per route, and `tensors` copied each tensor twice. Parts are now read once per startup and shared, and the extra copy is gone. The test has three models: two parts that serve two routes each are read once.
6. *(low)* A library folder under OneDrive or Dropbox (any reparse point) was refused with a message about links only. It is still refused, which is the safe choice, and the message now names cloud-sync placeholders.
7. *(low)* `pull` expanded `~` in the folder and the runtime did not. `check_folder` now expands it for both; there is a test.

Not fixed here, and why:

8. *(low)* `buildkey` takes `bf16` for the weights and the cache. That is what the transformers path the runtime runs today uses. T1b's runner must give the real dtypes, for example an FP8 cache, before a route is served. This is added to the T1b card.

FYI, logged: the key comes from the snapshot `refs/main` names, which is the snapshot `from_pretrained` loads by default (T1b should bind it to the loaded revision); a folder swapped between the folder check and the open cannot pass rule 2, because the bytes are checked against the manifest; the download has a per-read timeout and no overall deadline, and it does not block redirects to private addresses, which is acceptable for a command the user runs; zero-size tensors with large shapes are accepted and harmless. Nit: the ledger's hub-name pattern allows `_`, which is looser than Python's and never drops a valid value.

### T1d review, round 2 (2026-12-01, Codex, read-only, of 925bfbc)

Verdict: request changes. There were 7 medium and 4 low findings and no high one. Codex confirmed that the production paths load only safetensors and take checksums only from the package manifest. None of the findings repeats one from an earlier review in this file.

The regression tests are in `runtime/tests/latent_hub/test_review2.py`, unless another file is named.

1. *(medium)* Reads were not bound to the folder that was checked. Fixed in `store.py`:
   - On POSIX the folder is now opened once with `O_NOFOLLOW`, and its parts are stat-ed, opened and moved relative to that handle.
   - On every system the folder's identity is checked again after the part is opened, so a folder swapped for a link or for another folder is refused.
   - Parts are opened with `O_NONBLOCK`, so a FIFO cannot block the open.

   Tests: the folder is swapped for a junction (Windows) or a symbolic link (POSIX) at the moment the part is opened, and the read is refused. The FIFO case runs on POSIX.
2. *(medium)* A download was published before its format was checked, and cleanup acted by name. Fixed:
   - The temporary file is read back through its own handle, hashed again, and checked as safetensors with the right header before anything is moved into place.
   - The move is anchored to the folder, and the file in place afterwards must be the checked one.
   - Cleanup removes the temporary file only while it is still this download's file.

   Tests: a file with a bad header is never published and leaves nothing behind. A temporary file another writer replaced is refused and not deleted.
3. *(medium)* Two part records could share one digest, and the part cache then skipped the second record's header check. A manifest now refuses a shared SHA-256 (`library.py`): one file is one part, and its header names one role and build. There is a test.
4. *(medium)* A build key could describe a different snapshot from the one loaded, and some loaded files were not in the key. Fixed in `buildkey.py`:
   - The key now covers every top-level file the loader may read: shard indexes, `config.json`, `generation_config.json`, chat templates and all tokenizer files. Documentation, licences and weights in skipped formats are left out.
   - `pin_of` returns the snapshot folder that was hashed. `runner_factory(route, parts, pins)` gets both ends' pins and must load from those folders, never by model id.

   Tests in `test_buildkey.py`: each such file changes the key, a moved `refs/main` leaves the pin on the hashed snapshot, and the factory receives the pins.
5. *(medium)* A `dtype` given as a list or an object raised `TypeError`, which crashed startup. `dtype` is now type-checked, and any other exception a malformed file could raise becomes a refusal. Tests: through the parser, and through registration, where the route is refused and the runtime does not crash.
6. *(medium)* Shapes and memory were unbounded. Fixed:
   - Rank is capped at 8 and each dimension at 2^40.
   - The element count stops growing once it passes the data size.
   - Without a runner, no part bytes are kept.
   - With a runner, the parts held together are capped (8 GiB by default), and a route that would pass the cap is refused by name.

   There are tests for each.
7. *(medium)* `LATENT_MAPPER` could silently replace a hub route, or hide a hub refusal. A pair now has one source. `MapperRegistry.register(..., exclusive=True)`, used by both sources, refuses a pair that already has a route or a refusal, and so does `refuse` for a pair that has a route. The runtime then stops with a sentence that names both settings. Tests: both orders, and a route as well as a refusal.
8. *(low)* A cache file that vanished while it was hashed crashed startup. It now leaves that model without a key, so the model is refused by name. Test in `test_buildkey.py`.
9. *(low)* argparse echoed rejected arguments without escaping them. Its messages now pass through `visible()`. There is a test with an ESC character.
10. *(low)* A malformed address raised `ValueError` (an unmatched IPv6 bracket), and an invalid port passed the check. Both are now refusals, made before any download. There is a test.
11. *(low)* The startup test only searched the source text. It now runs `server.main()` with a fake server, the real environment handling and a package manifest, and checks the routes and refusals on the server's registry.

FYI, logged: design section 5's canary after the first load is not run here. It belongs to the runner (T1b) and is added to card T1e.

### T1d review, round 3 (2026-12-01, Codex, read-only, of ac217f8)

Verdict: request changes, with 5 medium and 6 low findings and no high one. Codex checked that both of Ruslan's rules hold on the production path, and that the round-2 tests tell the fixed behaviour from the old one. None of the findings repeats a finding from an earlier review: each one narrows a round-2 fix. Regression tests are in `runtime/tests/latent_hub/test_review3.py`. Every `latent_hub` test was also run on Linux (WSL, Python 3.12) as well as on Windows.

1. *(medium)* The POSIX directory-handle path never ran, because CPython lists `os.rename` in `supports_dir_fd`, not `os.replace`. The check now uses `os.rename` (both are `renameat`). A POSIX-only test checks that a part is opened by its bare name relative to the folder's handle. On Windows, which has no relative calls, reads are bound by the folder-identity checks instead.
2. *(medium)* Changes in the folder after publication were not caught. After a part is moved into place, the pull now reads it back with every load check. Changed bytes or an added hard link fail the pull, and the file is left alone because it is no longer this download's. Tests cover both cases.

   Not fixed, and why: another program running as the same user can always change the folder after any check. No handle-based protection gets around that on Windows, and refusing to publish there would make pull unusable. The guarantee this card relies on is the load: every load reads a part once, checks it against the shipped manifest and the format, and uses only those bytes. `store.py` now says so. A change between uses makes a load fail, and it never makes other bytes load.
3. *(medium)* A snapshot path did not bind the runner to the bytes that were hashed. Changes:
   - A shard index that names a shard not among the hashed top-level files (nested or missing) now leaves the model without a key.
   - `buildkey.verify_pin` recomputes the key from the pinned folder. A runner calls it right before loading and must not load when it is false.
   - Tests cover a nested shard, a missing shard, and content replaced under the same revision.

   Making the loader read exactly the bytes that were hashed belongs to the runner. Card T1e now says so.
4. *(medium)* A shape could pass the parser yet overflow torch's strides, and `[2, 0]` was refused. The element count is now exact. The product of the non-zero dimensions, which is the largest stride, must fit a signed 64-bit integer. The round-2 shape cases failed for unrelated reasons, so they move to `test_review3.Shapes`. Each case now has a valid payload and varies one condition, next to a control that passes.
5. *(medium)* A refused route could keep its first part charged to the byte limit. A route's new parts are now checked against the limit first, loaded provisionally, and charged only once the route is registered. Test: a route with a missing decoder, then a valid route that fits only if the first route holds nothing.
6. *(low)* Same-model pairs were skipped, though the eval said every ordered pair. The eval now says every ordered pair of two different models: a model handing off to itself needs no mapper. That pair gets the runtime's usual "no mapper" answer.
7. *(low)* Section 5 of `docs/mapper-hub.md` placed the manifest in the npm package and described a canary that T1d does not run. Both now match this card: the manifest is in the `latent_hub` package, and the canary belongs to the runner (T1e).
8. *(low)* A `refs/main` with extra bytes, or a `config.json` nested too deeply, could slip through or crash. Both now leave the model without a key, and there are tests for each.
9. *(low)* A response that broke off (`IncompleteRead`) escaped as a traceback. It is now a refusal for that part. The pull goes on to the other parts and leaves no temporary file. There is a test.
10. *(low)* argparse kept a line break from a rejected argument, so user text could start a new line. The whole message is now escaped, line breaks included, and a test covers a forged `error:` line.
11. *(low)* The precedence test searched the source text. It now runs `transfer.register_from_env` with a fake torch and a fake pair, after a hub route and after a hub refusal. Startup stops both times, and the hub's decision stays.

FYI, logged: a FIFO swapped in at the very moment of the open is not tested. The `O_NONBLOCK` flag, and the refusal of a FIFO that is already there, are tested.

### T1d review, round 4 (2026-12-01, Codex, read-only, of 9a73429)

Verdict: request changes, with 4 medium and 7 low findings and no high one. Codex again checked that both of Ruslan's rules hold on the production path, and that each round-3 test tells the fixed behaviour from the old one. It also ran the shape test against the parent commit. Regression tests are in `runtime/tests/latent_hub/test_review4.py`. Every runtime test passes on Windows and on Linux (WSL).

1. *(medium, repeat of round 2 item 2 and round 3 item 2)* Publication and cleanup could act on a replacement entry. On POSIX, staging is now created relative to the folder's handle (`O_CREAT|O_EXCL|O_NOFOLLOW`, private), and publication, the read-back and cleanup go through the same handle. On Windows they go by path, with the folder's identity checked around each step. Cleanup removes only the staging file this download created, after checking its identity. The tests from rounds 2 and 3 cover a replaced staging file and changes after publication.

   This is a repeat. AGENTS.md section 4 asks for a `scripts/check.mjs` rule or an API change, or a reason why neither is practical. No text pattern can detect a race between two programs. The API change made here is the narrowest available: one staging, publish and cleanup path, all bound to the folder handle where the OS has one. The remaining window needs another program running as the same user. Such a program can already rewrite the shipped manifest and the code, so the eval now states this threat model, and the load-time guarantee against it holds. Windows has no handle-relative rename in the standard library. A `ctypes` route through `SetFileInformationByHandle` would add native code for a case the threat model leaves out.
2. *(medium)* A link or a hard link that appeared while a part was read went unseen. After the read, the opened file's link count, and what now stands under the name, are checked again. A change there refuses the bytes. Tests: a hard link made during the read (all systems), and the name replaced by a symbolic link during the read (POSIX; on Windows an open file cannot be renamed).
3. *(medium)* A shard index that was not an object crashed startup, and one without `weight_map` passed as empty. An index must now be an object with a non-empty `weight_map`. Otherwise the model has no key and is refused by name. There are tests through `pin_of` and through startup registration.
4. *(medium)* A FIFO at `refs/main` or `config.json` could block startup on POSIX. Every cache file is now read through one function, which opens without blocking and reads only a regular file. Hugging Face's links to its blob files are still followed. There is a POSIX test for each file.
5. *(low)* A ref with surrounding spaces passed, because of `strip()`. A ref must now be exactly 40 hex digits plus at most one line ending. The tests are split, and include cases the parent commit accepted.
6. *(low)* Memory peaked with two full copies of a part. The pull drops its staged bytes before the read-back, and registration without a runner drops each part's bytes as soon as the part is checked. No test was added: a check needs either a part near the 1 GiB limit, or a memory probe that differs between systems. The test that no bytes are kept without a runner (round 2) still holds.
7. *(low)* Ordinary filesystem errors escaped as tracebacks. A folder beneath a file, a folder that cannot be made, and a read error after the open are now refusals. Tests: pull preflight, and a refused route at startup.
8. *(low)* A conflicting `LATENT_MAPPER` loaded its models before the conflict check. The check now runs right after the checkpoint's metadata is read. The test fails if the pair constructor is called at all.
9. *(low)* `NaN` and `Infinity` passed in a part's config. They are now refused. There is a test.
10. *(low)* The receipt test never kept a non-null decoder digest. It now covers a split route with two different digests and a pivot route with a null one.
11. *(low)* The eval and the design said a file that fails is deleted. Both now say exactly what happens: a failed download leaves nothing behind, and a part already in the folder is reported and left alone. A test covers a part already in the folder that matches its checksum but fails the header check.

### T1d review, round 5 (2026-12-01, Codex, read-only, of e56d262)

Verdict: request changes. There were 3 medium and 4 low findings and no high one. Codex checked that both of Ruslan's rules hold, that the round-4 tests distinguish their fixes, and that the threat model is reasonable for byte integrity. It found the model too broad about who can change the folder, so the eval's threat model now separates the integrity of what loads (which holds against anyone) from what pull writes and removes (best effort). The download half of `store.py` moved to `latent_hub/download.py`, which keeps both files under H18's 400-line budget. Regression tests are in `runtime/tests/latent_hub/test_review5.py`. Every runtime test passes on Windows and on Linux (WSL).

1. *(medium)* Pull replaced a part that was already in the folder whenever that part failed verification. It also replaced an entry that appeared during the download.
   - An entry already there is no longer treated as missing. If it fails a check, pull reports it and leaves it alone, and the user removes it to download it again.
   - Publication can no longer replace anything: it uses a hard link relative to the folder's handle on POSIX, and `rename` on Windows. Both fail if the name exists.
   - Tests: a part with a wrong digest and one with a hard link, both preserved without contacting the server, and a file that appears during the download, which is kept while the staging file is removed. T1a's test, which expected an automatic replacement, moves to `test_review5.py`. It now expects a refusal, then a download once the file is removed, and `runtime/tests/test_latent_hub.py` stays under its H18 baseline.
2. *(medium)* The read-back after publication resolved the folder by name again, and Windows staging and cleanup did not check the folder.
   - The read-back now runs while the folder's handle is still open, and it requires the folder's original identity (`read_verified(..., expect=...)`).
   - On Windows, staging and cleanup check the folder's identity first, and a folder that changed is left untouched.
   - Test: the folder is replaced right after publication by a junction (Windows) or a symbolic link (POSIX) to a folder holding an identical valid part. The pull fails.
3. *(medium)* The build key could miss the checkpoint the loader picks.
   - Weights are now chosen in transformers' order: safetensors index, `model.safetensors`, `.bin` index, `pytorch_model.bin`. An index must name only top-level shards and never itself.
   - Every other weights-like file, such as an adapter, is hashed into the key, never skipped.
   - A snapshot with no known checkpoint has no key.
   - Tests: `.bin` weights next to an adapter, an index that names itself, and an unknown layout.
4. *(low)* A failed inspection of an opened part escaped as `OSError`, and a failure while staging could leave its file behind.
   - Both are now refusals, and staging removes what it made until it hands the file over.
   - Tests cover each case.
5. *(low)* A shipped manifest that is nested too deep, or cannot be read, raised a traceback. Both are now the fixed `LibraryError`, which the runtime and pull report as a sentence. There is a test through each entry point.
6. *(low)* A number that overflows to infinity (`1e999`) passed in a config. Non-finite numbers are now refused.
7. *(low)* Several round-4 tests did not tell the fix from the parent commit.
   - Added: tests for the folder boundaries (item 2), the lifetime of the part bytes in pull and in registration, and preservation of a part with a bad digest.
   - The FIFO test now runs with a deadline in a daemon thread, so a missing `O_NONBLOCK` fails it instead of hanging it.
   - The decoder-digest receipt test stays: it guards behaviour the parent commit already had.

### T1d review, round 6 (2026-12-01, Codex, read-only, of 38b558f)

Verdict: request changes. There were 3 medium and 5 low findings and no high one. Codex confirmed that both of Ruslan's rules hold on the production path and that the threat model's split between the integrity of what loads and best-effort writes is sound. Regression tests are in `runtime/tests/latent_hub/test_review6.py`. Every runtime test passes on Windows (859, 195 skipped) and on Linux in WSL (859, 186 skipped).

1. *(medium, repeat of round 4 item 1, itself a repeat of rounds 2 and 3)* On POSIX, publication removed the staging name unconditionally after the hard link, so an entry swapped in under that name could be deleted. The error cleanup in staging did the same.
   - Publication no longer removes anything. The staging name is removed only by `_discard`, after checking that it still holds this download, and staging's own error path uses the same check.
   - The remaining gap between that check and the removal is now stated in the threat model.
   - Repeat rule (AGENTS.md section 4): the API changed so the mistake cannot be written. `_unlink`, the only helper that removed a name without an identity check, is gone, and the one remaining removal (`_discard`) takes the identity it must match. No `scripts/check.mjs` rule can tell a checked removal from an unchecked one reliably.
   - Test: an entry put under the staging name right after publication survives the pull.
2. *(medium)* The POSIX fallback without directory-relative links checked for the target and then renamed, which could replace an entry created in between. A POSIX system without those calls also reached the plain rename meant for Windows.
   - Publication now has exactly two forms: a hard link relative to the folder's handle, or `rename` on Windows (which refuses an existing name). Without either, pull refuses before it downloads anything, and `_publish` refuses again if the capabilities are missing.
   - Tests: no safe primitive is a refusal with nothing written or downloaded, and losing the primitive after staging still publishes nothing.
3. *(medium)* The checkpoint order put the shard index before the single file. Transformers 4.57, loading from a snapshot folder, picks the single file first in each format: `model.safetensors`, its index, `pytorch_model.bin`, its index. A snapshot with a usable `model.safetensors` and a stale index got no key. The order now matches, and a stale index beside the chosen file is hashed as another input.
   - Tests: a single file beside a stale index, in both formats, gets a key that follows the file; safetensors wins over a `.bin` index. The round 3 to 5 index tests now remove `model.safetensors` first, so they still test the index path.
4. *(low)* The read-back opened a second folder handle, and the round-5 swap test could pass without the identity check. The read-back now opens the part through the download's own handle (`read_verified(..., anchor=...)`). New tests: a plain replacement folder holding an identical valid part fails the pull on every system, and a folder swapped before staging or before cleanup is left untouched.
5. *(low)* The eval and the design said a failed download leaves nothing behind. That holds before publication. After publication a failed read-back leaves the entry, and the docs now say so. Test: both outcomes.
6. *(low)* `fetch` could publish bytes without the safetensors and header checks if a caller left out the validator. It is now the private `_fetch`, and `pull_part` is documented as the checked entry point. Runtime loads refuse such bytes in any case.
7. *(low)* The part-inspection test failed every `os.fstat`, so it could stop at the folder. It now fails only the part's descriptor and checks that it did.
8. *(low)* The direct-mapper startup error printed the checkpoint path and the exception verbatim. Both are now escaped with `ascii()`. Test: a path with ESC, a line break and a bidi override prints as printable ASCII.

### T1d review, round 7 (2026-12-01, Codex, read-only, of 42a35ab)

Verdict: request changes. There were 2 medium and 3 low findings and no high one. Codex confirmed that both of Ruslan's rules hold on the production path and that the threat model's split is sound. Regression tests are in `runtime/tests/latent_hub/test_review7.py`. Every runtime test passes on Windows. Linux runs in CI; WSL could not start on this machine during this round.

1. *(medium, repeat of round 5 item 3)* The build key could miss weights the loader resolves from elsewhere: an adapter whose `adapter_config.json` names a base model (PEFT), or a config with `transformers_weights`. A snapshot with either now has no key, so its routes are refused by name. Repeat rule: the API changed so a partial key cannot be produced. `_describe_folder` refuses any layout listed in `INDIRECT_FILES` or `INDIRECT_KEYS` rather than hashing what it can see, and a new indirect layout is one entry in those lists. No `scripts/check.mjs` rule can know which layouts transformers resolves. Test: both layouts give no key.
2. *(medium, repeat of round 6 item 1)* Cleanup compared a stored device and inode after the staging file was closed, so on POSIX a replacement could reuse the inode and be deleted. On POSIX the staging file now stays open until cleanup has checked and removed it, so its inode cannot be reused meanwhile. On Windows it must be closed to be renamed; NTFS file IDs carry a sequence number that changes on reuse. The threat model says so. Repeat rule: no `scripts/check.mjs` rule can see a file's lifetime across calls; the fix is in the one place that stages and cleans up (`_stage` and `fetch`), and the test below fails if the file is closed early. Test: the staging file is open when cleanup checks it (POSIX), and closed before the rename (Windows).
3. *(low)* A staging file whose `fstat` fails is left behind. That is the conservative choice and stays. The eval and the design now say that such a file, or one cleanup cannot remove, is left for the user to delete. Test: the pull fails, one `.fetch-` file remains and no part is published.
4. *(low)* A failure inside `_publish` after the link or rename succeeded was reported as "it was not kept". It is now reported as moved into place but not checked, and the entry is left. Test: the first inspection of the target after publication fails.
5. *(low)* Several round-6 tests did not tell the fix from the parent. Added: a replacement injected right after `os.link` (POSIX) or `os.rename` (Windows), a replacement during a staging failure (POSIX), a check that the read-back does not open the folder again (POSIX), and an escaping test that finds the escaped path in both places.

### T1d review, round 8 (2026-12-01, Codex, read-only, of 3dcf2fa)

Verdict: request changes. There were 2 medium and 4 low findings and no high one. Both of Ruslan's rules hold on the production path. Regression tests are in `runtime/tests/latent_hub/test_review8.py`. Every runtime test passes on Windows; Linux runs in CI.

1. *(medium, repeat of round 7 item 1)* A config with `configuration_files` makes transformers pick a versioned config, whose shape or quantisation can differ from `config.json`'s, so the key could describe settings the loader does not use. `configuration_files` is now in `INDIRECT_KEYS`, so such a snapshot has no key. Repeat rule: the same API (round 7) takes the new layout as one more entry; no `scripts/check.mjs` rule can know transformers' resolution rules. Tests: each indirect layout alone gives no key, and a versioned config that disagrees gives no key.
2. *(medium)* On POSIX publication links the staging file by name, so an entry swapped in at that name just before `os.link` (or before `rename` on Windows) is what gets published. The check right after publication sees a different file, reports it and leaves the entry, and every load refuses it, so the integrity of what loads holds. This residual race is now stated in the threat model, and a later pull reports the entry until the user removes it. Binding publication to the open descriptor would need `linkat` with `AT_EMPTY_PATH` or `/proc/self/fd`, which the standard library does not offer portably. Test: the swap fails the pull, leaves the entry, and `load_part` refuses it.
3. *(low)* Cleanup trusted file identities on any file system. A staging file whose identity is unavailable (`st_ino` 0) is now never removed, and the threat model limits the reuse guarantee to file systems that report identities. Test: no identity means no removal.
4. *(low)* On Windows a close that failed while flushing could skip cleanup and hide the first error. The close is now suppressed in cleanup, which always runs. Test: a failing download followed by a failing close keeps the first error and leaves no staging file.
5. *(low)* The pull command's docstring said a file that fails is deleted. It now matches the eval.
6. *(low)* Some round-7 tests did not tell the fix from the parent. Added: independent cases for each indirect layout, the staging file closed at the rename call (Windows), the descriptor still open when a staging failure cleans up (POSIX), and the platform outcome of a replacement right after publication.

### T1d stop rule (from round 9; coordinator, 2026-12-01)

T1d goes to Ruslan's own review whatever the rounds find, so from round 9 only these block:
- any high finding;
- a medium that weakens one of Ruslan's two rules (safetensors only; checksums only from the shipped registry), lets a wrong or tampered file load, or breaks the header or build-key check.

Other mediums go to the Backlog card T1f, each with its example. T1e stays as it is. Lows go to T1f as well.

**Refinement from round 12 (coordinator, 2026-12-01).** Rounds 9 to 11 kept finding races on the direct `LATENT_MAPPER` path while the file opens. From round 12:
- **Not blocking:** a finding that needs another process, running as the same user, to change files while the load runs. It goes to T1f with its example input and a note that it is outside the refined threat model.
- **Still blocking:** anything a static file layout or a malicious download can trigger alone.

This narrows the threat model above, which so far claimed the integrity of what loads against anyone who can change the folder, including a program running as the user. Against a static layout and a malicious server or download the guarantee is unchanged. Against a concurrent same-user process, the defences already in place (rounds 4 to 11: one read of the checked bytes, identity checks, the anchored open on POSIX) stay, but a race they miss is not a blocker. Ruslan confirms or rejects this narrowing in his review.

Findings per round (high / medium / low):

| Round | Reviewer | Commit | High | Medium | Low |
|---|---|---|---|---|---|
| 1 | Claude subagent | aa27ea9 | 0 | 0 | 8 |
| 2 | Codex | 925bfbc | 0 | 7 | 4 |
| 3 | Codex | ac217f8 | 0 | 5 | 6 |
| 4 | Codex | 9a73429 | 0 | 4 | 7 |
| 5 | Codex | e56d262 | 0 | 3 | 4 |
| 6 | Codex | 38b558f | 0 | 3 | 5 |
| 7 | Codex | 42a35ab | 0 | 2 | 3 |
| 8 | Codex | 3dcf2fa | 0 | 2 | 4 |
| 9 | Codex | a601074 | 0 | 2 (both block, fixed) | 3 |
| 10 | Codex | 958b226 | 0 | 3 (2 block, fixed; 1 to T1f) | 2 (1 to T1f) |
| 11 | Codex | 00ee55a | 0 | 2 (both block, fixed) | 3 (2 to T1f) |
| 12 | Codex | fd0427e | 0 | 3 (all static, block, fixed) | 2 (1 to T1f) |
| 13 | Codex | e077bc1 | 0 | 3 (all static, block, fixed) | 1 (fixed) |
| 14 | Codex | 2674532 | 0 | 4 (3 block, fixed; 1 to T1f) | 4 (1 to T1f) |
| 15 | Codex | 3dea8ff | 0 | 1 (to T1e; Ruslan to confirm) | 4 (to T1f) |

### T1d review, round 9 (2026-12-01, Codex, read-only, of a601074; first round under the stop rule)

Verdict: request changes. There were 2 medium and 3 low findings and no high one. Both mediums block under the stop rule, and both are fixed. Regression tests are in `runtime/tests/latent_hub/test_review9.py`. Every runtime test passes on Windows; Linux runs in CI.

1. *(medium, blocks: breaks the build-key check; repeat of round 8 item 1)* The checkpoint was chosen by exact name, but transformers probes the canonical paths, which a case-insensitive volume (Windows) resolves to a name in another case. A snapshot with `MODEL.SAFETENSORS.INDEX.JSON` and `pytorch_model.bin` was keyed as a `.bin` build while the loader would pick the index and its (possibly nested) shards. A snapshot holding any checkpoint name in another case now has no key. Repeat rule: the API refuses what it cannot mirror (as in rounds 7 and 8), in the one function that picks the checkpoint; no `scripts/check.mjs` rule can see file-system case behaviour. Test: two aliases each give no key.
2. *(medium, blocks: bypasses both rules)* `LATENT_MAPPER` pointed into the `LATENT_HUB` folder would have passed a library file to `torch.load`, without the shipped digest or the safetensors header check. The direct-mapper startup now refuses a checkpoint that resolves inside the library folder (links, `..` and case followed) before anything reads it. Test: four spellings of a path inside the folder are refused with `torch.load` never called; a path elsewhere is read.
3. *(low)* The round-8 zero-identity test passed with the guard removed. It now gives both observations of the staging file no identity, fails early, and checks that nothing named `.fetch-` is unlinked.
4. *(low)* The threat model said every load refuses an entry swapped in before publication. A load verifies such an entry independently against the manifest and header: a tampered one is refused, and a byte-identical one is accepted. The wording now says so.
5. *(low)* With no manifest shipped, `LATENT_HUB` without `LATENT_HUB_MODELS` gave the model-list error first. The manifest is now checked first, as the eval says. Test: the fixed sentence comes first.

### T1d review, round 10 (2026-12-01, Codex, read-only, of 958b226)

Verdict: request changes. There were 3 medium and 2 low findings and no high one. Two mediums block under the stop rule, and both are fixed. The third medium and one low go to the Backlog card T1f; the other low is fixed. Regression tests are in `runtime/tests/latent_hub/test_review10.py`. Every runtime test passes on Windows; Linux runs in CI, and the link test runs there (this Windows account cannot make symbolic links).

1. *(medium, blocks: bypasses both rules; repeat of round 9 item 2)* The library check folded `..` with `abspath` before following links, then `torch.load` opened the original spelling. On POSIX, `link/../mapper.pt` with `link` pointing to `lib/sub` was checked outside the library and opened inside it. The path is now resolved with `realpath` alone, which follows each link before the `..` after it, and the folder is also matched by identity (so case and short names cannot hide it). Repeat rule: the API changed so the mistake cannot be written. `read_checkpoint` is the only reader of the direct checkpoint: it checks, opens the resolved path once and returns bytes, and nothing else gets the path. No `scripts/check.mjs` rule can tell a checked path from an unchecked one. Test: a link into the library followed by `..` is refused with nothing read (POSIX, in CI).
2. *(medium, blocks: bypasses both rules; repeat of round 9 item 2)* The checkpoint was checked once and opened twice: by `torch.load` at startup, and again by `TransferPair` after the models loaded. Now `read_checkpoint` reads it once from the resolved path (`O_NOFOLLOW` where the OS has it), checks again after the read that the path still resolves to the same place outside the library, `torch.load` parses those bytes, and `TransferPair` receives the loaded state instead of the path. Tests: the pair gets the state and `torch.load` gets bytes, not a path; a path that resolves into the library after the read is refused.
3. *(medium, does not block: no owner rule, load or check is weakened)* On a file system that reports no file identity (`st_ino` 0), the identity comparisons in reads and publication can treat two different objects as the same. Differing bytes still fail SHA-256, so only folder and entry binding is weakened. To T1f.
4. *(low)* Windows `lstat` resolves some reparse tags (provider placeholders) before `_linked` sees them; the eval's "any reparse point" is stronger than the code guarantees. To T1f.
5. *(low)* The missing-manifest test checked only a prefix. It now points the shipped path at a missing file and checks the whole sentence. Test: the fixed sentence with its prefix.

### T1d review, round 11 (2026-12-01, Codex, read-only, of 00ee55a)

Verdict: request changes. There were 2 medium and 3 low findings and no high one. Both mediums block under the stop rule, and both are fixed. One low is fixed in the eval text, and two go to T1f. Regression tests are in `runtime/tests/latent_hub/test_review11.py`. Every runtime test passes on Windows; the POSIX tests run in CI (WSL could not start on this machine). CI on 00ee55a also showed that the round-10 link test does not apply on Windows, where `..` is folded before a link is followed, so the path never reaches the library; it is now skipped there.

1. *(medium, blocks: bypasses both rules; repeat of round 10 items 1 and 2)* `read_checkpoint` checked the path before and after reading, but a change that lasted only while the file was opened could hand it a library file with both checks passing. On POSIX the checkpoint is now opened one component at a time, each relative to the folder before it with `O_NOFOLLOW`, and each folder on the way is compared with the library folder by identity, so what is checked is what is opened. Where the OS has no such calls (Windows), `LATENT_MAPPER` and `LATENT_HUB` set together are refused before anything is read. Repeat rule: the API changed (rounds 10 and 11) so the only way to the direct checkpoint's bytes is `read_checkpoint`, which can no longer look a path up twice; no `scripts/check.mjs` rule can see path lookups across calls. Tests: a link on the way that both path observations miss is never followed; the library folder on the way is refused by identity; every component after the root is opened relative and without following links (all POSIX); both settings together are refused on Windows.
2. *(medium, blocks: bypasses both rules)* A checkpoint outside the library could have a second hard link inside it. With `LATENT_HUB` set, a checkpoint with more than one link is now refused. Tests: an outside checkpoint with a library alias is refused (POSIX); without a library, a hard-linked checkpoint still loads.
3. *(low)* Pull follows https redirects, so the server can make it request another https address. The eval now says so: the response is still only candidate bytes for that part, checked against the shipped manifest and the header, and never a checksum. A test of a redirect goes to T1f.
4. *(low)* The read-once test used a fake `TransferPair`, so reverting only the constructor change would pass it. To T1f (a torch-gated test of the real constructor with model loading stubbed).
5. *(low)* The missing-manifest test takes its expected sentence from the code. To T1f (an independent expected string at both the startup and pull boundaries).

### T1d review, round 12 (2026-12-01, Codex, read-only, of fd0427e; first round under the refined stop rule)

Verdict: request changes. There were 3 medium and 2 low findings and no high one. None of the three mediums needs a concurrent process: each comes from a static layout or a malicious file, so all three block under the refined rule, and all three are fixed. One low is fixed and one goes to T1f. Regression tests are in `runtime/tests/latent_hub/test_review12.py`. Every runtime test passes on Windows; CI on fc61a32 was green for the runtime on Ubuntu and Windows, so the round-11 POSIX tests pass there.

1. *(medium, blocks: static layout; bypasses both rules; repeat of rounds 9 to 11, path resolution)* The store reads `LATENT_HUB` with `abspath` (folding `..` first), while the direct guard resolved it with `realpath`. With `LATENT_HUB=/work/link/../lib` and `link` pointing elsewhere, the guard compared against another folder, and a single-link checkpoint in the real library reached `torch.load`. The guard now reads the setting exactly as the store does (`_library`), so both look at the one folder the hub loads from. Repeat rule: the API changed: `_library` is the only way the direct guard reads the setting, and it is documented as the store's reading; no `scripts/check.mjs` rule can tell two path readings apart. Test: a static link and `..` in the library setting, with `torch.load` never reached (POSIX, in CI).
2. *(medium, blocks: static layout; breaks the build-key check; repeat of rounds 7 to 9, inputs the loader reads)* `tokenizer_config.json` can name a `tokenizer_file` (or another `*_file`) outside the snapshot, and transformers opens it, so two layouts with the same snapshot bytes could tokenize differently under one key. A snapshot whose tokenizer config names a file that is not one of its own top-level files now has no key. Repeat rule: the same refuse-what-cannot-be-mirrored API as rounds 7 to 9. Tests: an absolute path, `..`, a missing name and a non-string give no key; `null` and a top-level name keep it; `vocab_file` is checked too.
3. *(medium, blocks: malicious file; weakens the safetensors rule and the header check)* Python's JSON decoder accepts an escaped lone surrogate, which the reference safetensors decoder refuses. The header and the config inside it must now be valid Unicode throughout (`strict_text`). Tests: surrogates in the config, anywhere in the header, and a manifest-matching part refused before publication and at load.
4. *(low)* A server that sends a byte just before each socket timeout can keep a pull waiting; the size and digest checks still refuse other bytes. To T1f (a whole-download deadline).
5. *(low)* The Windows test of both settings together did not prove the refusal comes before reading. It now checks that the checkpoint is never opened.

### T1d review, round 13 (2026-12-01, Codex, read-only, of e077bc1)

Verdict: request changes. There were 3 medium and 1 low finding and no high one. All three mediums come from a static layout, so they block under the refined rule, and all three are fixed; the low is fixed too. Codex found no path from a malicious download alone to an accepted mapper with another digest, and no route through the hub to `torch.load`. Regression tests are in `runtime/tests/latent_hub/test_review13.py`. Every runtime test passes on Windows; CI on e077bc1 was green for the runtime on Ubuntu and Windows, so the round-12 POSIX test passes there.

1. *(medium, blocks: static layout; breaks the build-key check; repeat of round 12 item 2)* Round 12 accepted `"tokenizer_file": "tokenizer.json"` because that name is in the snapshot, but transformers opens the setting as given, relative to the process's working folder. Any explicit, non-null file setting in `tokenizer_config.json` now gives no key.
2. *(medium, blocks: static layout; breaks the build-key check; repeat of round 9 item 1)* `TOKENIZER_CONFIG.JSON` was hashed but not checked, while a case-insensitive volume opens it as `tokenizer_config.json`. The case-alias refusal now covers every name the loader opens by its canonical spelling (`LOADER_NAMES`: checkpoints, configs, chat templates and tokenizer files), not only checkpoints.
3. *(medium, blocks: static layout; breaks the build-key check)* `fast_tokenizer_files` can select a nested tokenizer file the key never hashes. Settings ending in `_files` are refused like those ending in `_file`.
4. *(low)* `LATENT_MAPPER=/` raised `IndexError`. The root folder is now refused as not a checkpoint file.

Repeat rule (items 1 and 2): the API refuses what it cannot mirror, in one place each (`_tokenizer_files_inside` and the `LOADER_NAMES` check in `_split`), as in rounds 7 to 12, and a new loader input is one entry there. No `scripts/check.mjs` rule can know which files transformers opens. Tests: each explicit file setting (relative name, nested `fast_tokenizer_files`, an empty list, `vocab_file`) gives no key, null settings keep it, case aliases of three loader files give no key, and `/` is a clean refusal (POSIX).

### T1d review, round 14 (2026-12-01, Codex, read-only, of 2674532)

Verdict: request changes. There were 4 medium and 4 low findings and no high one. Three mediums come from a static layout or a static part and block; all three are fixed. The fourth medium is availability only and goes to T1f. Three lows are fixed and one goes to T1f. Codex again found no way for a malicious download alone to change the expected digest or reach `torch.load`. Regression tests are in `runtime/tests/latent_hub/test_review14.py` and the rewritten `test_review11.py`. Every runtime test passes on Windows; CI on 2674532 was green for the runtime on Ubuntu and Windows.

1. *(medium, blocks: static layout; breaks the build-key check; repeat of round 13, inputs the loader reads)* transformers 4.57 reads `additional_chat_templates/*.jinja` from the snapshot, which the top-level key never hashed. A snapshot with that folder (in any case) now has no key (`NESTED_INPUTS`). Test: a nested default template, in two spellings.
2. *(medium, blocks: static layout; bypasses both rules; repeat of rounds 9 to 12, direct checkpoint separation)* A Linux bind mount can make a library file appear outside the library with one link, so the anchored walk and the hard-link check both pass. Rounds 9 to 14 each found a new way for a library file to pose as the direct checkpoint (links, `..`, case, races, hard links, mounts). `LATENT_MAPPER` and `LATENT_HUB` set together are now refused on every system before the checkpoint is opened, as Windows already did, and the anchored-open code is removed. A path that points into the library keeps its own message. Repeat rule: the API changed so the case cannot arise: with a library configured there is no direct checkpoint to separate. Tests: both settings together are refused before anything is opened, including for an outside checkpoint with a library alias; without a library a checkpoint still loads.
3. *(medium, blocks: static part; weakens rule 1 and the header check)* Python reads `-0` as the integer 0, while the reference safetensors decoder refuses it for offsets and dimensions. The outer header now admits only unsigned integers: signed, fractional and exponent forms are refused. Tests: `-0`, `1.0`, `0e0` and `1E0` refused; a manifest-matching part with `-0` refused before publication and at load.
4. *(medium, does not block: availability only)* A part is read whole (up to the manifest's 1 GiB) before parsing; on a small host `MemoryError` aborts startup instead of refusing the route. To T1f.
5. *(low)* `fast_tokenizer_files: null` kept a key, but transformers iterates the field when present. Any `*_files` field now gives no key, null or not. Test.
6. *(low)* The round-13 `vocab_file` case passed against the parent, because the fixture had no `vocab.json`. The new test adds it and checks the baseline keeps its key first.
7. *(low)* A refusal for a bad or missing part named the library and the part file but not the two models. It now names `sender -> receiver`. Test.
8. *(low)* A staging file whose identity cannot be checked is left behind without telling the user what to remove. To T1f.

### T1d review, round 15 (2026-12-01, Codex, read-only, of 3dea8ff; the last round, on the final code)

Verdict: request changes, for 1 medium; 4 low findings; no high one. Codex checked every round-14 fix against its parent, found no way for a malicious download alone to choose the expected digest or reach `torch.load`, and agreed with the refined threat model. CI on 3dea8ff is green for the runtime on Ubuntu and Windows. No code changed after this round; the edits after it only record the outcome and the follow-up cards.

1. *(medium; static snapshot; breaks the build-key guarantee; moved to T1e, not fixed here)* A checkpoint that omits a learned parameter (for example `k_proj.weight`) gets a stable key, but transformers initialises the missing parameter at load time, so two loads under one key can give different caches. No key computed from file bytes can see this: it shows only when the model is loaded, in transformers' `missing_keys`. T1d loads no model and serves no route (a verified route answers 501 until T1b's runner exists), so nothing can run under such a key in T1d. The requirement is now on T1e: the runner loads with loading information and refuses, before serving, any model with missing or unexpected parameters (tied weights allowed), with a test on a tiny incomplete checkpoint. **This is a judgement call for Ruslan's review**: whether the build-key guarantee may rely on the runner's strict load, as recorded here, or must block T1d.
2. *(low)* E2's hostile-server fixture differs in size, so it stops at the size check before SHA-256. To T1f.
3. *(low)* With both settings set, a runtime without torch can fail on an optional import before printing the refusal (nothing is opened). To T1f.
4. *(low)* A second pull prints the same line for a part already present as for a new download. To T1f.
5. *(low)* On POSIX, `abspath` folds `..` in the library setting before a link is followed, so pull can use another folder than the path traverses to. To T1f.

### T1d outcome (2026-12-01)

Ruslan reviewed PR #140 and approved it ("Approve and merge"). It merged as 79b3736, with all 16 checks green on 6af79b6. He approved the three decisions the review left to him:
1. **Missing weights move to T1e.** The build key is computed from file bytes, so it cannot see a checkpoint that omits a learned weight (round 15). The runner (T1e) refuses a model with missing or unexpected parameters before it serves a route.
2. **The narrowed threat model.** From round 12, a race that needs another process running as the same user to change files while the load runs does not block; static layouts and malicious downloads stay in scope. The defences from rounds 4 to 11 stay.
3. **The two settings are exclusive.** `LATENT_MAPPER` and `LATENT_HUB` set together are refused on every system before the checkpoint is opened (round 14).
