# runtime/ — rules for agents

The rules in the [root AGENTS.md](../AGENTS.md) apply here in full: cards, eval first, independent review, data and secrets. This file adds only what is specific to the Python runtime.

## Tests

- Run them from `runtime/`: `python -m unittest discover -s tests -t .` (all) or `python -m unittest discover -s tests/<package> -t .` (one package).
- Tests live in `tests/<package>/`, named after the package under `runtime/` they test, each folder with an `__init__.py` (discovery skips a folder without one). Shared fakes stay one level up: `tests/helpers.py`, `tests/grade.py`, `tests/chat_template_fixtures.py`. `tests/test_layout.py` checks this.
- Tests use the standard library only: no pip install, no test framework beyond `unittest`.
- torch and transformers are optional. A test that needs them skips with a reason when they are missing, so the suite passes on Windows without torch. A test that needs CUDA goes in `tests/gpu/` and skips without it.
- Quote the `Ran N tests` and `OK (skipped=M)` lines in the PR, from a run after your last change.

## GPU runs

Before any GPU run (vLLM, the latent pool, latent evals):

1. Put an empty file named after your session in `~/.context-ledger-gpu.queue/`, and wait while a session ahead of you in the coordinator's order has a file there.
2. Take the lock with `mkdir ~/.context-ledger-gpu.lock` and write an `owner` file inside it with your session name and the start time.
3. When the run ends, including on failure: stop your servers, delete `owner`, remove the lock folder and your queue file.

## Data

- Synthetic data only in tests, fixtures and reviews. Model weights, caches and run outputs stay out of git.
- From runs on real transcripts, commit only aggregate numbers (counts, rates, timings), never transcript text.
