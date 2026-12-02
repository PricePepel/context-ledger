## Current checkpoint — P5b install passes the database path (2026-11-20)

PR #57, branch `claude/p5b-install-db`. `ledger install` passes `CONTEXT_LEDGER_DB` (absolute) to both agents' MCP servers beside `PORT`, so agents find the P1e token of a ledger on a custom database. Read the P5b section of [the eval log](../evals/P5b.md).

- Dry run and install refuse alike a path cmd.exe cannot take (`%`, `"`) on Windows; uninstall ignores the value.
- **Next owner:** a person checks one real install with a custom database against Claude Code and Codex (the tests use stub CLIs). Users who ran install before this card must remove the old registration and install again; the README says how.
