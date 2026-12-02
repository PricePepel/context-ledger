## Current checkpoint — P2a project scope (2026-11-21)

PR #58, branch `claude/p2a-project-scope`. P2 is split into P2a–P2c on the board; the user's wave 2 decisions are ADR-7a to 7d in [the architecture](../architecture.md) §12. Read the P2a section of [the eval log](../evals/P2a.md).

- A graph's project is the project of the session it cites. Links and rooms across projects are refused; a session with no project matches nothing.
- Graph and room list rows name the project, and the HTTP lists and MCP `session_search`, `graph_list` and `room_list` take `project`. The MCP tools refuse rows a ledger from before P2a did not filter.
- A room opened across projects before P2a stays readable but takes no choices (`takesChoices: false`); the browser shows its choices without buttons.
- **Next owner:** P2b (version 3 citations) is stacked on this branch; P2c follows it.
