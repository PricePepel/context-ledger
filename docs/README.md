# Docs map

Two halves: what a person needs to install and use Context Ledger, and what a contributor or coding agent needs to change it. The user half is grouped the [Diátaxis](https://diataxis.fr/) way: tutorials to learn by doing, how-to guides for one task, reference to look things up, explanation to understand why. The [README](../README.md) is the entry point for users.

## For users

Start with [Install](../README.md#install) in the README.

### Tutorials

- [Two-agent demo](user/tutorials/two-agent-demo.md): Leo on Claude Code and Ali on Codex share context through one ledger, with the synthetic transcripts in `demo/`. `node demo/rehearse.mjs` runs the whole flow with both CLIs.
- [Swarm demo](user/tutorials/swarm-demo.md): `/swarm/` runs up to 200 agents on local open models, checks each quote against its source and combines the answers; without a model server it offers a labelled simulation.

### How-to guides

- [Run from a checkout of the repository](user/how-to/run-from-source.md): sign in, import (also files over 8 MiB and T3 Code threads), search, projects, hand-offs, signing and review chains from `npm` scripts.
- [Exchange a semantic graph](user/how-to/exchange-a-graph.md): version 1 packets, version 2 parties and links, version 3 citations and artifacts, approving nodes, graph context and the savings meter.
- [Negotiation room](../README.md#negotiation-room): two people confirm or reject the links between their agents' graphs.
- [Share a graph with another machine](user/how-to/share-a-graph.md): parcels, by file or through a relay.
- [Sign a hand-off](signed-handoff.md): a folder the receiver can check with the ledger or with OpenSSL alone.
- [Put decisions beside code with Graphify](user/how-to/graphify.md).
- [Ask about files with a local model](user/how-to/local-model.md) (`latent_read`, M2a).
- [Context Ledger in T3 Code](integrations/t3code.md), [importing T3 Code threads](integrations/t3code-import.md) and [Context Ledger in Capy](integrations/capy.md).

### Reference

- [Connect an agent over MCP](../README.md#connect-an-agent-over-mcp): setup by `install` or by hand.
- [MCP server](user/reference/mcp.md): the tools, paging of long results, and what `install` changes.
- [Console](user/reference/console.md): every feature of `/console/`, in the user's words. The machine-readable list is [features.json](features.json).
- [Benchmarks](../BENCHMARKS.md): the handoff benchmark, transcript against graph.

### Explanation

- [Your data, sign-in and the access token](user/explanation/data-and-security.md): where the data lives, who can reach the server, and what the token does and does not protect.
- [For judges](user/explanation/for-judges.md): what was built at the 2026-11-07 hackathon and what the latent features measured.

## For contributors and agents

Read [AGENTS.md](../AGENTS.md) first. `node scripts/project-context.mjs` maps the three large process files below by card. `node scripts/doc-links.mjs` checks every relative link in the Markdown files. To run the Node and Playwright suites:

```sh
npx playwright install chromium
npm test
```

Playwright uses synthetic records and a separate test database. See [the handoff notes](handoff.md) and [eval log](evals.md) for decisions and checkpoints.

### Process

- [Delivery board](delivery-board.md): who owns which card, built from one file per card in `cards/` by `node scripts/docs-index.mjs`.
- [Eval log](evals.md): the index; each card's acceptance eval, results and review rounds are in `evals/<ID>.md`.
- [Handoff](handoff.md): each card's newest checkpoint; a card's checkpoints and what the next owner should do are in `handoff/<ID>.md`.
- [Semantic graph delivery board](graph-delivery.md): the board of the 2026-11 semantic graph wave.
- [G6 product and eval review](reviews/g6-2026-11-17.md).

Since card H17 each card has three files: its board row in `cards/<ID>.md`, its eval in `evals/<ID>.md` and its checkpoints in `handoff/<ID>.md`; the board, the eval log and the handoff above are built from them. Card H23's second half then moves the process files into `docs/contributing/`.

### Architecture and contracts

- [Architecture](architecture.md): the target architecture and the ADRs.
- [Latent read contract](latent-read.md) (M2a), [cross-family latent transfer](m2b-transfer.md) (M2b) and [the latent agent team](m2c-latent-team.md) (M2c).
- [Mapper hub](mapper-hub.md) (T1a).
- [Watchdogs for the latent team](watchdog-security.md).
- [Orchestration panel](orchestration-panel.md) (U13): the console preview on simulated data, and an unbuilt design for dispatching Claude Code and Codex workers.
- [Runtime](../runtime/README.md): the Python side of the latent features.

### Research and direction

- [Many agents on one small GPU](latent-gpu-plan.md).
- [Stack research (2026-11)](stack-research-2026-11.md): whether Node and JavaScript fit, and the options for typing, storage, runtimes and Python tooling. The evidence for ADR-21 (P1g).
- [Watchdog research report](watchdog-research.md) and [watchdogs compared with two reels](watchdog-vs-reels.md).
- [Product direction: the console](product-direction-console.md) and [Murmur fit report](murmur-fit-report.md).
- [Graph sync and shared memory (X1 analysis)](x1-sync-memory-analysis.md), with its [research notes](x1-sync-memory-analysis/research.md) and [graph format research](x1-sync-memory-analysis/research-graph-format.md).
- [Agent-to-agent communication](a2a-communication.md) (A0): a survey of A2A, MCP, ACP, AGNTCY, ANP, two coding agents and four agent frameworks, where the ledger stands against them, and cards A1 to A9.
- [Experience analysis: one memory, three lanes](experience-analysis.md) (E0): what a new user meets, what the evidence supports, and cards E1 to E9.
- [Weights for the harness loop](harness-weights.md) (V0): what "weights" can mean for card E10 (weighting traces and memories, or changing a local model's weights), what the ledger already stores, the risks, and cards V1 to V6.
- [Workflow integration analysis](workflow-integration-analysis-2026-12-05.md): how the Anthropic skills talk, Lauren Tan's workflow, Context Ledger, hop and graphify fit together; the source of cards F1 to F7.
- Competitive research: [FlashDrive](competitive-flashdrive.md), [Linger](competitive-linger.md), [Mem0](competitive-mem0.md), [RADSuite](competitive-radsuite.md), [T3 Code and Capy](competitive-t3code-capy.md).

### Brand and video

- [CTM brand](brand/brand.md): palette, type and Pip. The console serves `brand/tokens.css`, the logo and the fonts from this folder.
- [The 60-second demo script](video/u3-script.md).

### Moved pages

These old paths keep a stub that links to the new page: `docs/demo.md`, `docs/swarm-demo.md`, `docs/parcels.md` and `docs/feature-map.md`.
