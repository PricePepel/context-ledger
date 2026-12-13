# Ask about files with a local model (M2a, warm latent pool)

*Moved from the README by card H23. Commands use a checkout of the repository, where `npm start` and `npm run --silent ledger -- …` stand in for `context-ledger start` and `context-ledger …` of an installed command.*

`latent_read` lets Claude or Codex ask about local files without reading them. A local open model reads the files once, and its KV cache for that prefix stays warm in vLLM. Worker calls answer sub-questions from the shared cache, and the agent receives a short answer with findings that cite file lines. The ledger drops any finding that cites a line that doesn't exist. The contract is in [docs/latent-read.md](../../latent-read.md). The runtime is Ali's side, in `runtime/`.

Start the ledger with the folder the model may read:

```sh
LATENT_ROOT=/path/to/project LATENT_URL=http://127.0.0.1:4320 npm start
```

Agents call the `latent_read` MCP tool with `paths` relative to that folder and a `question`. The MCP server lists `latent_read` and `latent_transfer` only while the runtime answers, and `latent_team` only when `CONTEXT_LEDGER_LATENT_TEAM=1` is also set in the MCP server's environment; a runtime started later is picked up within 30 seconds (card A5, see [the MCP reference](../reference/mcp.md#latent-tools-listed-only-when-they-can-work)). If the runtime stops, the tool returns the numbered file text instead, so the agent can still read the files itself.
