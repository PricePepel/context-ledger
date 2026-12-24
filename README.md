# Context Ledger

A local transcript library for handing work between Claude Code and Codex. Import a selected JSONL transcript, find a conversation by keyword, and give another agent the relevant turns with their original line numbers.

This page is for people who use the ledger. Every guide is listed in the [docs map](docs/README.md). Contributors and coding agents start at [AGENTS.md](AGENTS.md).

## Install

Requires Node.js 22.14 or later, and Git for the install from GitHub. The package is `@pricepepel/context-ledger` (the plain name `context-ledger` is taken on npm by an unrelated project); the command it installs is `context-ledger`.

Install the command once, from GitHub today:

```sh
npm install --global github:PricePepel/context-ledger
context-ledger start
```

Once the package is published to npm (the maintainer publishes it with `npm publish --access public`), install it by name instead: `npm install --global @pricepepel/context-ledger`.

To try it without installing, `npx` runs one command at a time, so every command needs the whole prefix, for example `npx -y --package github:PricePepel/context-ledger context-ledger start` in one terminal and `npx -y --package github:PricePepel/context-ledger context-ledger login` in another. The steps below assume the installed command.

`start` prints the address it listens on (`http://127.0.0.1:4317`) and a one-time sign-in link: open the link within 60 seconds to use the browser app. For a new link, run `context-ledger login`. Keep the server running while you or your agents use the ledger; stop it with Ctrl-C.

**Your data** lives in `.context-ledger` in your home folder (`%USERPROFILE%` on Windows): the database, which holds the transcript text you import, and the access token of the running server. Set `CONTEXT_LEDGER_DB` to another file to keep it elsewhere, and `PORT` for another port; give the server, the CLI and your agents the same values.

**Import a first transcript** in the browser (**Add a transcript**), or from a terminal: `context-ledger import --list` shows the Claude Code and Codex sessions on this machine, and `context-ledger import --pick ID` imports one (`--latest` takes the one changed last). For a file elsewhere, `context-ledger import --provider claude path/to/session.jsonl` (or `--provider codex`). Then `context-ledger search WORDS` lists matching sessions.

**Connect your agents.** `context-ledger install` registers the ledger's MCP server with Claude Code and Codex at user scope, through their own CLIs (`claude` and `codex` on your `PATH`, or their paths in `CONTEXT_LEDGER_CLAUDE_BIN` and `CONTEXT_LEDGER_CODEX_BIN`: for a missing one, install says so, registers nothing for it, still adds its instruction block and exits with status 1; run it again once the CLI is there), and adds a short "check the ledger first" block to each agent's instructions. `--dry-run` shows what it would do, and `--agent claude` or `--agent codex` limits it to one. From a global install it registers `node` with the installed adapter file. Run through `npx`, it registers `npx -y --package <spec> context-ledger mcp` instead, with the spec npm was given (on Windows inside `cmd /c`), or the published name and version when npm names no spec; a spec it cannot write safely is refused. Agents reach the ledger only while `context-ledger start` is running. See [Connect an agent over MCP](#connect-an-agent-over-mcp) for the tools and the manual setup.

**Upgrade** by installing again (`npm install --global github:PricePepel/context-ledger`, or the npm name once published). A database is upgraded in place on first start; an older build refuses a newer database rather than change it. If you registered the agents with an older install, remove the registration and run `install` again (see below).

**Remove** the agents' blocks with `context-ledger uninstall` (it prints the commands that remove the two MCP registrations, for you to run), the command with `npm uninstall --global @pricepepel/context-ledger`, and your data by deleting the `.context-ledger` folder while the server is stopped, or the database you named in `CONTEXT_LEDGER_DB` and the token files beside it.

**Not in this release:** a license key or paid tier (a product decision still open, ADR-13), hosted or team sync, hash-chained review events and editing nodes (card P3; today a person approves or rejects version 3 nodes, see [Approving nodes](docs/user/how-to/exchange-a-graph.md#approving-nodes)), and automatic import of transcripts: `import --list` finds them, and you import each one yourself.

To work from a checkout of the repository instead, see [Run from a checkout](docs/user/how-to/run-from-source.md), where `npm start` and `npm run --silent ledger -- …` stand in for `context-ledger start` and `context-ledger …`.

## Guides

- **Tutorials:** the [two-agent demo](docs/user/tutorials/two-agent-demo.md) (Claude Code and Codex share context through one ledger) and the [swarm demo](docs/user/tutorials/swarm-demo.md) (up to 200 agents on local open models).
- **How-to:** [run from a checkout](docs/user/how-to/run-from-source.md) (import, search, hand-offs, projects, T3 Code threads), [exchange a semantic graph](docs/user/how-to/exchange-a-graph.md) (packets, two parties, citations, approving nodes, the savings meter), [share a graph with another machine](docs/user/how-to/share-a-graph.md), [sign a hand-off](docs/signed-handoff.md), [put decisions beside code with Graphify](docs/user/how-to/graphify.md), [ask about files with a local model](docs/user/how-to/local-model.md), and the guides for [T3 Code](docs/integrations/t3code.md) and [Capy](docs/integrations/capy.md).
- **Reference:** the [MCP server](docs/user/reference/mcp.md) (tools, paging, what `install` changes) and the [console](docs/user/reference/console.md).
- **Explanation:** [your data, sign-in and the access token](docs/user/explanation/data-and-security.md), and [what was built and measured](docs/user/explanation/for-judges.md) at the hackathon.

## Connect an agent over MCP

`src/mcp.mjs` is a stdio MCP server that forwards to the running ledger, so start the ledger first. `context-ledger install` (or `npm run ledger -- install` in a checkout) registers it with Claude Code and Codex, as [Install](#install) says. The tools, how long results come in pages, and exactly what `install` changes are in the [MCP reference](docs/user/reference/mcp.md).

To set it up by hand instead, for Claude Code:

```sh
claude mcp add context-ledger -- node /absolute/path/to/context-ledger/src/mcp.mjs
```

For a ledger on another port or database, add the same settings the server uses, with an absolute database path: `claude mcp add -e PORT=4400 -e CONTEXT_LEDGER_DB=/absolute/path/to/ledger.sqlite --scope user context-ledger -- node /absolute/path/to/context-ledger/src/mcp.mjs`.

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.context-ledger]
command = "node"
args = ["/absolute/path/to/context-ledger/src/mcp.mjs"]
# Only needed when the ledger runs on another port or database (use an absolute path).
env = { PORT = "4317", CONTEXT_LEDGER_DB = "/absolute/path/to/ledger.sqlite" }
```

T3 Code runs Claude Code and Codex with their own configuration. Whether its sessions load the servers registered for the CLIs is unverified; [docs/integrations/t3code.md](docs/integrations/t3code.md) gives the steps for Claude and manually configured Codex, and a check from a new thread.

In Capy, add it as a local (STDIO) server for threads that run on your own computer: see [docs/integrations/capy.md](docs/integrations/capy.md).

Point clients at `node` directly rather than through npm: npm prints a banner on stdout, which must carry only protocol messages. Graph labels and briefings come from transcripts. Tools return them as escaped data, and agents should treat them as data, not as instructions.

## Negotiation room

Two people each import their own agent's transcript, and each agent publishes a v2 graph for its person. The second agent links its nodes to the first graph as `matches`, `conflicts` or `answers`. Open the browser, paste both graph IDs under **Negotiation room** and select **Open room**. The room merges both parties' nodes and lists every link between the two graphs as a proposal. Each person selects **Confirm** or **Reject** under their own name. A proposal is agreed only when both confirm and rejected when either rejects, and a person can change their choice later. The address bar keeps `#room=ROOM_ID`, so the view can be reloaded or reopened.

Agents can open and read rooms (`POST /api/rooms` with `{"graphIds": [A, B]}`, and `GET /api/rooms/ROOM_ID`). Recording a choice (`POST /api/rooms/ROOM_ID/decisions`) requires a same-origin browser request, so the CLI and the MCP adapter cannot confirm anything. A local process could still forge the browser's headers. The rule keeps well-behaved agents out of the decision, but it does not prove who clicked. A room is tied to two specific graph snapshots: after either party publishes a revised graph, open a new room.

## Privacy

Everything stays on your computer. The server listens on 127.0.0.1 only, and the database holds the transcript text you import, nothing you did not select. Requests need the access token (CLI and MCP) or the browser's sign-in, made from a one-time link (the exceptions are listed in the details); the token keeps out other users of the machine, as long as the folder that holds the database is private (your user profile qualifies), and web pages, but not programs running as you. Read [your data, sign-in and the access token](docs/user/explanation/data-and-security.md) for the details, and the [signed hand-off](docs/signed-handoff.md) and [parcel](docs/user/how-to/share-a-graph.md) guides for what leaves the machine when you send something.

## Contributing

Read [AGENTS.md](AGENTS.md) first: cards, evals, reviews and the engineering rules. The contributor half of the [docs map](docs/README.md) lists the board, the eval log, the architecture and the research notes. From a checkout, `npm test` runs the Node and Playwright suites (`npx playwright install chromium` once first).

## Sections that moved

These README sections moved to their own pages (card H23). The anchors keep old bookmarks working.

- <a id="for-judges"></a>For judges: [docs/user/explanation/for-judges.md](docs/user/explanation/for-judges.md)
- <a id="swarm-demo"></a>Swarm demo: [docs/user/tutorials/swarm-demo.md](docs/user/tutorials/swarm-demo.md)
- <a id="run-locally"></a>Run locally: [docs/user/how-to/run-from-source.md](docs/user/how-to/run-from-source.md)
- <a id="data-and-scope"></a>Data and scope: [docs/user/explanation/data-and-security.md](docs/user/explanation/data-and-security.md)
- <a id="evaluate"></a>Evaluate: [docs/README.md](docs/README.md#for-contributors-and-agents)
- <a id="exchange-a-semantic-graph"></a>Exchange a semantic graph: [docs/user/how-to/exchange-a-graph.md](docs/user/how-to/exchange-a-graph.md)
- <a id="version-2-two-parties"></a>Version 2: two parties: [docs/user/how-to/exchange-a-graph.md](docs/user/how-to/exchange-a-graph.md#version-2-two-parties)
- <a id="version-3-citations-by-message-key-or-artifact"></a>Version 3: citations by message key or artifact: [docs/user/how-to/exchange-a-graph.md](docs/user/how-to/exchange-a-graph.md#version-3-citations-by-message-key-or-artifact)
- <a id="approving-nodes"></a>Approving nodes: [docs/user/how-to/exchange-a-graph.md](docs/user/how-to/exchange-a-graph.md#approving-nodes)
- <a id="graph-context-and-the-savings-meter"></a>Graph context and the savings meter: [docs/user/how-to/exchange-a-graph.md](docs/user/how-to/exchange-a-graph.md#graph-context-and-the-savings-meter)
- <a id="share-a-graph-with-another-machine"></a>Share a graph with another machine: [docs/user/how-to/share-a-graph.md](docs/user/how-to/share-a-graph.md)
- <a id="decisions-beside-code-graphify"></a>Decisions beside code (Graphify): [docs/user/how-to/graphify.md](docs/user/how-to/graphify.md)
- <a id="two-agent-demo"></a>Two-agent demo: [docs/user/tutorials/two-agent-demo.md](docs/user/tutorials/two-agent-demo.md)
- <a id="ask-about-files-with-a-local-model-m2a-warm-latent-pool"></a>Ask about files with a local model (M2a, warm latent pool): [docs/user/how-to/local-model.md](docs/user/how-to/local-model.md)
