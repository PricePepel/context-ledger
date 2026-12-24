## Current checkpoint — O1b why the bridge loses, and what to do instead (2026-12-24)

Branch `claude/o1b-bridge-controls`. The definition in [the O1b eval](../evals/O1b.md) was committed before any run. **Nothing has been measured yet:** the GPU and most of the computer's memory were in use by another program.

- New arms in `runtime/latent_bench/arms.py`: `chunk15`, `chunk15_one`, `bridge_one` (which half of the bridge loses the facts), and `pick15`, `lex15`, `bridge_pick` in `pick.py` (records chosen by the 3B or by shared words, read by the 1.5B as text).
- `runtime/latent_bench/probe.py` measures exact copying over 1 to 16 chunks and sorts wrong answers into another record's value, a damaged value, or neither.
- Grading in `evals/openbench/` compares the new arms. O1's stored rows still give O1's published tables.

Next owner:
1. In WSL, run the tests that need torch first: `python -m unittest tests.latent_bench.test_arms_tiny`. They skip on Windows and have not run anywhere.
2. Take the GPU lock. Rerun one O1 context for `text15` and `bridge`. If the replies match O1's stored rows, run only the new arms on the 11 contexts; otherwise rerun both on all of them.
3. Run the probe: `python -m latent_bench.probe --out probe.jsonl`.
4. Read the decision table in the eval, then define part C2 or start card O1c.
