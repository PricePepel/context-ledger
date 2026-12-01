# MCP server: tools, paging and what install changes

*Moved from the README section [Connect an agent over MCP](../../../README.md#connect-an-agent-over-mcp) by card H23, which keeps the setup steps. Commands use a checkout of the repository, where `npm start` and `npm run ledger -- …` stand in for `context-ledger start` and `context-ledger …` of an installed command.*

## The server and its tools

`src/mcp.mjs` is a stdio MCP server that forwards to the running ledger. Start the ledger with `npm start` first; the MCP server reads `PORT` (default 4317) to find it, and reads the ledger's access token for that port from the file next to `CONTEXT_LEDGER_DB` (default: `.context-ledger/ledger.sqlite` in this repository) on each call. It offers `session_search` and `session_read` (find an imported session and read its numbered turns, the line numbers a graph must cite), `graph_schema`, `graph_publish`, `graph_read`, `context_for` (with an optional `question` and token `budget`, it returns only the matching nodes and their neighbours), `room_open` and `room_read`, `graph_list` and `room_list` (find graphs and rooms without being given an ID, newest first; like `session_search` they take an optional `project` slug, and the HTTP lists take `?project=`), `graph_diff` (what changed between two snapshots of one party's graph; also `GET /api/graphs/NEW/diff?from=OLD`), and the latent tools. Agents can open and read rooms. The MCP server has no tool to confirm proposals: people do that in the browser, though the ledger does not verify who sent a decision (see Negotiation room).

## Paging

Every tool result is at most 40,000 characters of escaped text, because agents cut longer results without saying so. Agents cap tokens, so digits and punctuation count as two characters and characters outside ASCII as four: a page of code, JSON or Han script is smaller, at about the same token count as 40,000 characters of English. A longer result comes in pages and says how to get the rest: a JSON result has `more` as its first key (`more.fromItem` for `graph_read` and `room_read`, `more.after` for the lists), and a partial text result starts with a line `[Partial result: ...]` and ends with the same note, which names the arguments to send next (`fromLine`, `fromOffset`, `fromPath`). Only that first line marks a text result partial: data can end a result but never starts one. A result that fits is exactly what it was before paging. `GET /api/graphs` and `GET /api/rooms` back the two lists and take `limit` (1 to 100, default 20), `after` and the filters `sessionId`, `graphId` and `party`. `GET /api/sessions` pages only when it gets `limit` or `after`, so the browser and the CLI still get every match. The ledger file carries a schema version (`PRAGMA user_version`) and upgrades an older file in place; graphs and rooms stored before that list with `createdAt: null`.

## What install changes

One command connects both agents:

```sh
npm run ledger -- install            # add --dry-run to see the changes first
npm run ledger -- uninstall          # take the instruction blocks out again
```

`install` registers the server with each agent's own CLI at user scope (`claude mcp add --scope user` and `codex mcp add`), and adds a short marked block to each agent's user instruction file: `~/.claude/CLAUDE.md` and `AGENTS.md` in `CODEX_HOME` (default `~/.codex`). The block tells the agent to check the ledger before asking you to repeat context. A server already registered under the name `context-ledger` is left as it is. Running it again replaces the block rather than adding another. `--agent claude` or `--agent codex` limits it to one agent, and `CONTEXT_LEDGER_CLAUDE_BIN` or `CONTEXT_LEDGER_CODEX_BIN` names a CLI that is not on `PATH`. A `PORT` other than 4317 is passed on to both servers, and so is `CONTEXT_LEDGER_DB` when it is set (as an absolute path, so the agents find the token of a ledger on that database). A server already registered by an earlier install keeps its old settings, so after changing `PORT` or `CONTEXT_LEDGER_DB`, remove it (`claude mcp remove --scope user context-ledger`, `codex mcp remove context-ledger`) and run `install` again. `uninstall` removes the blocks and prints the commands that remove the two registrations, for you to run: neither CLI shows an entry exactly enough for the ledger to be sure it is the one install made.
