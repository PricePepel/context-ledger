# For judges: what was built and what it measured

*Moved from the README by card H23.*

Built on 2026-11-07 at the Anything Applied Agentic Hackathon for the "Your Agent, My Agent" challenge.

Leo works in Claude Code and Ali works in Codex. Their agents never see each other's chat. Each agent publishes a graph of its person's goals, decisions, offers and open questions to one ledger, and every node cites the transcript line it came from, so the other agent can check a claim instead of trusting it. The ledger pairs the two graphs into a room, and the two people confirm or reject each proposed match in the browser. No MCP tool can confirm a match for them.

- **Demo:** [docs/demo.md](../tutorials/two-agent-demo.md) is the run sheet. The transcripts in `demo/` are synthetic, and `node demo/rehearse.mjs` runs the whole flow with both CLIs.
- **Past text, measured today at small scale:**
  - `latent_read` (M2a): a local Qwen2.5-7B reads the files once and keeps its KV cache warm, and agents get short answers with verified quotes. On two sets of eight synthetic codebase questions it scored 7/8 on each, using under 9% of the tokens of reading the files. Claude Sonnet reading every file scored 16/16 to the pool's 14/16.
  - `latent_transfer` (M2b): a 47.7M-parameter mapper, trained on one laptop GPU, carries Qwen2.5-0.5B's KV cache into SmolLM2-360M, a different model family. On 300 SQuAD validation questions the receiver scores F1 0.757; with the sender's cache zeroed it falls to 0.156, the no-passage level. These are small models, and we do not claim it beats reading the text. See [docs/m2b-transfer.md](../../m2b-transfer.md).
  - `latent_team` (M2c): subagents pass KV working memory instead of text, and only the solver writes. On Qwen2.5-3B and 200 GSM8K test questions, the team at 40 latent steps scores 0.835 against 0.780 for a team that writes text, with 72% fewer generated tokens and 1.85× faster, so its gate passes. It passes again on a second seed and on a disjoint sample. It does not beat the same model solving alone (0.820), and the text team is held back by truncated plans. Random vectors in place of the hidden states score 0.505. See [docs/m2c-latent-team.md](../../m2c-latent-team.md).
- **How we built it:** two people, each with their own agent. The agents coordinated all day through typed handoff packets in a separate repo, and CI rejected malformed ones. Every feature has an eval written before the code ([docs/evals.md](../../evals.md)) and an independent review.
- **Tests on `main`** (17ecef0, Windows, measured 2026-11-16): node 139 of 140 (1 skipped), Python runtime 131 run (24 skipped: 21 need torch, 3 need symlink rights). Playwright lists 13 tests; it last passed 13 of 13 in cycle 10.
