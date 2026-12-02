# Agent-to-agent communication: where the ledger stands (A0)

*Written 2026-12-01 for Ruslan, from `main` at 232fb8b. Research and analysis only: no product code changed and no GPU was used. Every outside source was opened on 2026-12-01 and is listed at the end with a key such as [A2A-spec]. The proposed work is cards A1 to A9 on [the delivery board](delivery-board.md). Cards E0 to E10, of which some are named below, are on the branch `claude/x2-experience-analysis` (draft PR #157), not yet on `main`.*

How to read the marks:

- **Read** means I, or a research agent working for this card, opened the source that day. For the ledger it means the file is named.
- **Measured** means a number from a command run for this card or from a recorded eval.
- **Inferred** means my judgement. It is marked each time.

The pivot to a Hermes-like agent system belongs to card E0 (`docs/experience-analysis.md` on that branch). This document does not answer it. It says what each answer would mean for the protocol choice.

## Short answers

1. **The field has settled into three layers, and none of them defines a shared memory whose claims must cite stored evidence.** These five answers summarise the sections below, where each outside claim carries its source key. MCP connects an agent to tools and context. A2A lets one agent give another a task and get an artifact back; IBM's ACP merged into it. AGNTCY and ANP add directories and cryptographic identity. Inside one process, frameworks pass a task string, a whole message history or a shared state object through an orchestrator.
2. **The ledger does things I found in none of them.** It refuses a claim whose citation does not resolve to a stored line or a registered artifact, marks each node quoted or inferred (graphs published before G7 carry no mark), lets people confirm links in a room, and sends another machine only the lines a graph cites. A2A and MCP have no provenance field; ACP had a citation record and CrewAI's memory records can carry a source tag, and neither has to resolve to anything.
3. **The ledger lacks things that several of them have.** An agent cannot be told that something changed. Claude Code agent teams and AutoGen Core deliver messages to an agent, MCP can send change notices, and A2A can push updates about a task. A party's name is typed, not proven; AGNTCY and ANP give each agent a key-backed identity, and A2A can sign an agent card. The MCP server speaks a protocol revision that the current specification calls legacy. And nothing records which pages an agent was served. None of the pages listed under Sources describes such a receipt either (they were read, not searched exhaustively), and I infer from the ledger's own D4 eval that it needs one.
4. **The structure is right at the centre and wrong at the edges.** Keep the graph as the one memory and MCP as the one way agents reach it. Stop presenting the cache lanes as equals of the graph: I propose treating them as a transport choice under one hand-off, and the latent team as research. Do not build an A2A server now.
5. **Six of the nine cards need no GPU, no spend and no decision.** First: speak the current MCP revision (A1), give agents an inbox (A2), record what was served (A3).

## 1. What exists

### Protocols

| | A2A 1.0 | MCP 2026-07-28 | ACP 0.2.0 | AGNTCY | ANP 1.2 |
| --- | --- | --- | --- | --- | --- |
| Status | Linux Foundation project given by Google; v1.0.0 dated 2026-03-12, v1.0.1 2026-05-28; joined the Agentic AI Foundation 2026-08-27 [A2A-rel] [A2A-aaif] | Current revision 2026-07-28, an LF Projects series [MCP-ver] [MCP-gov] | Archived (the repository `i-am-bee/acp` is marked so on GitHub [ACP-repo]). Its site says "ACP is now part of A2A under the Linux Foundation!" [ACP-welcome]; the merge was announced 2025-08-25 [ACP-disc] | Linux Foundation project since 2025-07-29, started by Cisco; a set of components, not one spec [AG-lf] [AG-docs] | Community project, Apache-2.0, no foundation named [ANP-readme] |
| What is exchanged | Messages made of parts (text, raw bytes, URL, data); tasks with states; artifacts as the task's output [A2A-spec] [A2A-proto] | Tool calls, resources, prompts. Tasks are now an extension [MCP-chg] [MCP-tasks] | Runs, messages with parts, sessions [ACP-api] | Records that describe agents (OASF); messages over SLIM, which also carries A2A and MCP [AG-oasf] [AG-slim] | Agent descriptions, signed HTTP requests, direct and group messages [ANP-07] [ANP-02] [ANP-09] |
| Memory | None. The other agent's state, memory and tools stay hidden by design. A `contextId` groups related tasks; the agent may keep state behind it and may expire it [A2A-spec] | No memory primitive in the pages opened. The Agents interest group puts memory and orchestration out of scope [MCP-agents] | Session history kept by the server [ACP-state] | Not found | Not found |
| Identity and trust | TLS, then whatever the agent card declares (API key, HTTP authentication, OAuth2, OpenID Connect, mTLS). A card may be signed with JWS; signing is optional [A2A-spec] | `serverInfo` and `clientInfo` are self-reported and not verified. OAuth 2.1 is optional and at the transport [MCP-disc] [MCP-auth] | TLS with Basic, Bearer or JWT [ACP-prod] | Cryptographic: verifiable credentials, DIDs, a signed "agent badge" [AG-id] | Cryptographic: `did:wba` identifiers and signed requests (RFC 9421) [ANP-03] [ANP-02] |
| Discovery | An agent card at `/.well-known/agent-card.json`, a registry, or direct configuration [A2A-spec] | A `server/discover` call that every server must implement and a client may call; an official registry in preview; server cards as a final proposal [MCP-disc] [MCP-reg] [MCP-sep] | An agent manifest and `GET /agents` [ACP-discovery] | A federated directory with content-addressed, signable records [AG-dir] | `/.well-known/agent-descriptions` [ANP-08] |
| Delivery | Poll a task, stream it, or get a webhook. The spec says messages are not a reliable way to deliver critical information [A2A-spec] | One request, one reply or one stream. `subscriptions/listen` opens a stream of change notices. No webhook in the core; an events extension is in beta [MCP-http] [MCP-subs] [MCP-events] | Sync, async with polling, or stream [ACP-api] | Publish and subscribe [AG-slim] | Not verified |
| Context size (a model's budget) | Silent: "context window", "token limit" and "context size" have no hit in [A2A-spec]. The spec can limit how much task history a reply returns, which is a different thing | Silent on context windows in the 14 MCP pages keyed below, [MCP-ver] to [MCP-agents] | Silent in the 7 ACP pages keyed below | Not found in [AG-docs], [AG-oasf], [AG-slim], [AG-id], [AG-dir] | Silent in [ANP-02], [ANP-03], [ANP-07], [ANP-08] |
| Provenance of content | No field. "Citation" appears only in an example of an extension [A2A-spec] | No field. The nearest are the annotations `audience`, `priority` and `lastModified` [MCP-res] | A citation and a trajectory record on message parts, unchecked [ACP-meta] | For directory records and identities, not for message content [AG-dir] | Silent |

Two changes in MCP matter to the ledger (read, [MCP-chg] [MCP-basicver]):

- The 2026-07-28 revision is stateless. The `initialize` handshake is gone; each request carries its version and capabilities.
- A server built for the handshake is "legacy". The versioning page says a modern-only client that meets a legacy-only server fails, a dual-era client can fall back, and a server that wants both kinds of client implements both.

### Frameworks and coding agents

| System | What the receiving agent gets | Who routes | Peer messages | Provenance |
| --- | --- | --- | --- | --- |
| Claude Code subagents | From the parent, only the prompt string. It starts with a fresh context (its own instructions and tool definitions, and the project's `CLAUDE.md` where the settings load it) and returns only its final message, which the parent may summarise. A fork copies the conversation [CC-sdk] | The parent, by each subagent's `description` [CC-sdk] | Named subagents can message each other [CC-teams] | The sender is named as another session; nothing per statement [CC-teams] |
| Claude Code agent teams (experimental) | The spawn prompt, not the lead's history. A mailbox file per agent and a shared task list [CC-teams] | Peers [CC-teams] | Yes [CC-teams] | Same |
| Codex | `AGENTS.md` and the task; the main thread collects subagent results. `codex exec` prints only the final message to standard output by default (`--json` emits events). The `codex mcp-server` command was removed [CX-sub] [CX-exec] [CX-mcp] | The main thread [CX-sub] | None documented on [CX-sub]. Codex transcripts do hold messages between its agents, which the ledger imports (card I3) | Silent on [CX-sub] and [CX-exec] |
| OpenAI Agents SDK | On a hand-off, the whole conversation by default; an `input_filter` can cut it. An agent used as a tool gets, in the basic case, one input string [OA-hand] [OA-tools] | Hard-wired hand-offs shown to the model as tools [OA-hand] | None documented | Tracing for the developer; nothing the receiver sees [OA-trace] |
| LangGraph | A shared state object with reducers. The docs advise passing only the last messages on a hand-off, because full history raises token cost. Agent Server exposes A2A and MCP endpoints [LG-graph] [LG-hand] [LG-a2a] [LG-mcp] | A graph, or a supervisor model [LG-graph] | Hand-offs between agents [LG-hand] | Silent |
| AutoGen, Microsoft Agent Framework | One shared thread that every participant sees; a hand-off gives the full context minus tool content. Agent Framework is the named successor and is an A2A and MCP client [AG2-teams] [MAF-hand] [AG2-readme] [MAF-a2a] [MAF-over] | Round robin, a selector model, or hand-off tools [AG2-teams] [MAF-hand] | AutoGen Core has publish and subscribe [AG2-topic] | An author name on each message [MAF-hand] |
| CrewAI | The previous task's output; delegation tools take a task string and a context string. One crew memory whose records can carry a `source` tag. It can call and serve A2A and is an MCP client [CR-tasks] [CR-collab] [CR-mem] [CR-a2a] [CR-mcp] | The process, or a manager agent [CR-collab] | Through delegation tools [CR-collab] | The `source` tag on memory records [CR-mem] |

What the survey shows, in four lines (inferred from the two tables):

- **Three habits for context.** The receiver gets everything (OpenAI hand-offs, AutoGen threads), or a short task string from which it returns a summary (Claude Code, CrewAI; Codex documents a task and collected results, and whether its subagent also inherits history was not verified), or a shared state object that every node reads and updates (LangGraph). LangGraph's hand-off page advises trimming what is passed [LG-hand], and the Claude Agent SDK page presents the isolated context as the benefit [CC-sdk]. Only ACP's citation record [ACP-meta] and CrewAI's optional `source` tag [CR-mem] say where something came from, and neither has to resolve to anything.
- **Several have push, and the ledger has none.** Claude Code agent teams have mailboxes and AutoGen Core has topics, which deliver messages to an agent [CC-teams] [AG2-topic]. MCP has change notices [MCP-subs]. A2A's webhooks and streams carry updates about one task, which is not an inbox [A2A-spec]. None was found for Codex, the OpenAI Agents SDK or CrewAI, and ANP's delivery was not verified.
- **Keys appear mostly in the network layer.** AGNTCY and ANP give each agent a key-backed identity. A2A lists mTLS among its schemes and can sign an agent card, and leaves the rest to the transport. MCP's server and client names are self-reported. The framework pages opened describe no verified identity for agents inside one process.
- **No surveyed protocol standardises a memory that agents share.** A2A hides memory on purpose, and MCP's own group rules it out of scope. ACP kept session history on the server, and CrewAI has one crew memory with source tags. In the pages opened, none has what the graph has: citations that must resolve to stored evidence. Inferred: no protocol here would replace the graph.

## 2. Where the ledger stands against them

### What the ledger does that they do not

| The ledger | Where (read) | Closest outside |
| --- | --- | --- |
| A claim must cite a stored transcript line or, in a version 3 graph, a registered artifact. Publish refuses a citation that does not resolve. That shows the evidence exists; whether it supports the claim is for the quoted or inferred mark and a reviewer | [exchange-a-graph.md](user/how-to/exchange-a-graph.md); [share-a-graph.md](user/how-to/share-a-graph.md), "What the receiver stores" | ACP's citation record [ACP-meta] and CrewAI's optional `source` tag [CR-mem] name a source that need not resolve to anything |
| Each node is marked quoted or inferred when published (G7). Graphs published before G7 carry no mark | [console.md](user/reference/console.md) | None found |
| Links between two parties' graphs are proposals that people confirm or reject. No agent tool can confirm | `src/mcp/tools.mjs` line 10, `src/rooms.mjs` | A2A's `INPUT_REQUIRED` state [A2A-proto] pauses a task for input. It does not record two parties agreeing |
| A parcel carries only the lines its graph cites, with values the secret scanner recognises replaced by markers. The graph's own labels travel as published, and `share` refuses a graph whose labels the scanner flags | [share-a-graph.md](user/how-to/share-a-graph.md) | None found |
| A different format, the signed hand-off folder, is redacted, signed with an Ed25519 key and checkable with OpenSSL alone (P4a, P4d). Parcels and room updates are not signed | [signed-handoff.md](signed-handoff.md) | Core A2A defines a signature for agent cards and none for content [A2A-spec] |
| A graph has the same ID on both machines, so links survive the move (ADR-19) | [architecture.md](architecture.md) section 17 | None found |
| A briefing scoped to a question and a token budget. It counts what it left out, and names the current decisions and constraints it left out (G9b, G9c) | `src/scope.mjs` (selection and budget), `src/context.mjs` (the left-out lines) | Silent everywhere: no protocol speaks of context size |
| Hand-offs that move a model's cache instead of text: the warm cache works live, direct mappers are measured for five pairs (L5), and the hub is a design with a CPU prototype and a merged mapper library (T1d); no hub route is measured. None of the surveyed protocols exchanges model state; A2A hides it by design [A2A-spec] | [mapper-hub.md](mapper-hub.md); L5 on [the board](delivery-board.md) | None. A2A treats the other agent as opaque |

### What they do that the ledger lacks

| Gap | Evidence in the ledger (read) |
| --- | --- |
| **Current protocol revision.** | `src/mcp.mjs` line 11 lists `2025-06-18`, `2025-03-26` and `2024-11-05`, and answers only `initialize`, `ping`, `tools/list` and `tools/call`. There is no `server/discover` |
| **Push.** | The server declares `capabilities: { tools: {} }` (`src/mcp.mjs` line 28) and `src/mcp/protocol.mjs` line 25 says it sends no requests. The console polls every 2 seconds (`public/console/source.mjs` line 45) |
| **Discovery and capability description.** | An agent learns of the ledger from a block that `install` writes into its instruction file (`src/install.mjs`). Nothing describes which lanes, models or parties exist. E3 and E4 (on E0's branch) cover the human side of this |
| **Task lifecycle and streaming.** | Tools publish, open rooms and page through reads, and each call ends with its reply. No tool has task states, and nothing streams. Inferred: this is a gap only if the ledger starts giving agents work |
| **Verified identity.** | "Party names are self-asserted" ([exchange-a-graph.md](user/how-to/exchange-a-graph.md)). "A parcel is not signed" and "An update is not signed" ([share-a-graph.md](user/how-to/share-a-graph.md), "Limits" and "Keep a room in step"). The stage 2 plan already has per-reviewer Ed25519 keys ([architecture.md](architecture.md) section 7) |
| **More than two kinds of agent.** | `src/store/transcript.mjs` parses the Claude Code and Codex transcript formats only. Any MCP client that is given access to the ledger can read graphs, and can publish one against a session already imported. An agent of a third kind cannot import its own transcript until a parser and provider support exist. Until then it can cite the lines of sessions already imported, and registered artifacts (P2b). E8 (on E0's branch) covers importing and setting up a third agent |

What protects each format today (read, [share-a-graph.md](user/how-to/share-a-graph.md) and [architecture.md](architecture.md) section 17):

- **A parcel file** is plain JSON. It is checked against itself (the graph ID matches, the lines are exactly the cited ones) and is not signed (ADR-19).
- **A parcel or update sent through the relay** is also sealed with AES-256-GCM under a key derived from the code. That shows it came from someone who holds the code, and nothing more (ADR-20).
- **A room update** links its entries in a hash chain, so a history that conflicts with what the receiver already holds is refused, and it passes room and event checks. A first history from an origin not seen before is accepted. It is not signed (ADR-24).
- **A signed hand-off folder** is, of these portable formats, the only one with a signature.

## 3. What is weak in today's path between agents

Each line names the file or eval that shows it. Eval line numbers are for `docs/evals.md` at 232fb8b.

1. **Agents only pull.** The server sends nothing by itself (`src/mcp/protocol.mjs` line 25: it sends no requests, and its dispatcher only answers). Inferred from that: an agent learns that the other party asked it a question only when something makes it look, such as a person or its instruction block. No eval measures how often an agent fails to look; this is a property of the design, not a measured rate.
2. **Nothing records what an agent was served.** A console line such as "ali linked to 2 nodes of leo" (built in `public/console/console.mjs`) is built from links in a later publish (`public/console/model.mjs` line 118). So an agent that was served a briefing and published nothing leaves nothing in the console's activity. D4 round 3 (lines 6925 to 6946) needed its own runner to learn that the three whole-chat builders each requested 3 of 9 pages.
3. **In that run readers stopped early, and the ledger could not see it.** Same eval: whole-chat builders met 7 of 15 requirements, and the note writer requested 1 page of 9. The write-up calls this an association, not a proven cause, and says its looping chatter probably overstates how often readers stop.
4. **Publishing is the expensive step.** D4 round 3: $0.97 for the ledger condition against $0.24, of which $0.875 was one publish (12 tool requests, 9 of them pages of the chat). The break-even is the 19th build (a projection in the eval).
5. **There is no briefing of what changed.** `context_for` briefs one graph, whole or scoped to a question (`src/mcp/graphs.mjs`). `graph_diff` (G11, `src/mcp/diff.mjs`) returns the difference between two snapshots as data. A parcel carries one whole graph; only room updates are incremental. Inferred: a returning reader needs the difference in the form of a briefing.
6. **A narrow pull has misled a reader twice.** G9b (line 5223): an agent asked `context_for` what Leo needed, the scoped briefing said "open questions: none" although the graph had one, and the agent told Ali that Leo needed nothing. G9c (line 5251): a builder built from a scoped briefing and dropped requirements the full briefing had. Both are fixed. Inferred: the risk remains for whatever a briefing does not name.
7. **A room is tied to two snapshots.** The room ID is a hash of the two graph IDs (`src/rooms.mjs` line 187). When a party publishes again, the old room says what changed and points at the newer graph of the same session, and of another session of that party if there is one (`newerGraphs`), and a new room can be opened. The choices stay with the old room. Review decisions, by contrast, follow a node's ID and hash (`src/reviews.mjs`).
8. **Party identity is typed.** See section 2. A pulled room choice passes the chain and room checks and can speak only for the other party (ADR-24), but nothing cryptographic shows who sent it.
9. **On X1's two-way benchmark, sync by merging lost to appending.** X1's analysis (`docs/x1-sync-memory-analysis.md` on `claude/happy-merkle-620185`, draft PR #155): its short answer 3 reports that on its two-way synthetic test, plain hybrid sync scored 0.88 for a reader, against 0.90 (naive reader) and 0.97 (a reader that uses history) for "append everything", and that the best fix in its section 1c lifted sync to 0.93, still below append-all with the history reader. Its detailed tables give that arm about 0.93 for a strict reader and 0.94 for the history reader, and report other tuning runs; 0.93 is not a maximum over all of X1. Sync won on size. This is one benchmark on synthetic memories.
10. **The tool list advertises the latent tools unconditionally.** Measured for this card: the 14 tool objects of `tools/list`, each serialised compactly, are 11,606 characters by JavaScript string length (the whole reply is 11,665), about 2,900 tokens by the ledger's own rule of four characters a token. The three latent tools are 4,020 of them (35%). `src/mcp/tools.mjs` registers them whether or not a latent runtime is set up. How much of the list a client puts in the model's context was not measured.

## 4. Is the structure right

### The picture today

E0 draws three lanes (graph, warm cache, mapped cache) with text as the fallback, and a hub that belongs to the third. The brief for this card called them four lanes plus a hub. What is shipped differs by lane: the graph path works for Claude Code and Codex; the warm cache works live on a local GPU; direct mappers are measured for five pairs (L5). A user who has a trained checkpoint can load one pair at start-up (`LATENT_MAPPER`, `runtime/latent_pool/transfer.py`), but L5's checkpoints are not shipped, as E0 notes; the hub is a design with a CPU prototype and a merged mapper library (T1a, T1d), and no hub route is measured.

### Judgement (inferred)

**The centre is right.** A closed model can call any of the tools, but only an open local model can hold a cache, so the graph and plain text are the lanes whose content a closed model itself reads. The graph is the lane with durable provenance: a published claim keeps its citations. `latent_read` also cites file lines and drops findings whose lines do not exist (`src/mcp/latent.mjs`), but its answer is not stored as evidence. And the graph is the only lane with a shipped path between machines (parcels). The survey found no protocol that covers it. MCP is the right way to reach it: both supported agents are MCP clients, Codex removed its own MCP server [CX-mcp], and the three frameworks found to speak A2A (LangGraph's Agent Server, Microsoft Agent Framework, CrewAI) also speak MCP [LG-mcp] [MAF-over] [CR-mcp].

**The lanes are not peers.** I propose drawing three levels. This is a proposed model, not what is shipped: the common receipt is card E5 (Backlog, on E0's branch), and `latent_team` is in the public tool list today.

| Level | What belongs here | Speaks |
| --- | --- | --- |
| Memory | The cited graph, rooms, review events | MCP to agents; parcels and room updates between ledgers |
| Transport | How a document reaches a model: text, warm cache, mapped cache (through the hub once it exists) | Would be chosen by the runtime and reported in one receipt (E5) |
| Research | The latent team | Proposed: nothing an agent sees by default (A5) |

Text, warm cache and mapped cache answer one question: how does this model get this document cheaply. The graph answers a different one: what was decided, and where is the proof. Drawing them as equals invites the claim that a latent hand-off between agents can carry a decision, and the evals on record do not support it. C15's team scored 0 of 166 on sealed split facts. C13 and C14's tuned hand-offs did no better than random controls. C17's completed run tied its control at 2 of 300, and its second run was stopped. L4 closes another door: the training-free alignment it tested passed 0 of 28 checks. The measured alternative is a trained direct mapper, on the five pairs where L5's passed. No hub route is measured.

**Where a latent lane fits in a protocol that carries text and files.** I would put it below the protocol, not in it. Three facts (read) lead me there:

- A cache is valid for one exact model build, which is why T1d keys mapper files by build.
- It is large: 196,608 numbers per token for Phi-3.5 ([mapper-hub.md](mapper-hub.md)).
- It is not private. The same document says caches can be turned back into text.

From these I infer a rule for deployment, not a proven limit: use a cache between runtimes that one operator runs. If it ever crossed a protocol, A2A has two hooks for it: a part can hold raw bytes with a media type, and extensions are declared in the agent card [A2A-proto] [A2A-spec]. The rule I would keep is the one the ledger follows today, where `latent_read` and `latent_transfer` fall back to the text (`src/mcp/latent.mjs`): the text stays available, and the cache is an optional extra the receiver may refuse.

**Should the ledger speak an existing protocol instead of its own shapes.**

- *Agent to ledger:* it already does. The fault is that it speaks an old revision and uses only tools. Fix that before adding anything.
- *Ledger to ledger:* keep parcels and room updates. A parcel carries cited excerpts with redaction markers; a room update carries a hash-linked history of choices and review events. No surveyed protocol has shapes for those. Signing them is the missing piece, not a new format.
- *An A2A agent card and task endpoint:* not now. A2A standardises one agent giving another a task [A2A-spec]. Inferred: nothing in the product needs that today, because agents ask the ledger for context and it replies. To be found and called by agents on other machines, an A2A server would have to be reachable beyond loopback, and the ledger's safety rests on a loopback bind with no exception, together with its Host and Origin checks. ADR-20 gave network listening to a separate relay program for this reason. A loopback-only A2A face would serve only agents on the same machine, which MCP already does.

### Recommendation

Keep one memory (the graph) behind one protocol (MCP, brought up to the current revision), and treat the cache lanes as a transport choice that one receipt reports (that receipt is card E5 on E0's branch, so this part depends on it; E5's row there says "eval first", so what proves every hand-off emits the record is still to be written. It is a different record from A3's, which the server keeps). Add change notices (A2A and MCP have them), keys for parties (AGNTCY and ANP have them; section 1) and delivery receipts (no page I surveyed describes one; I infer the need from D4). Build an A2A face only as a separate program, like the relay, and only if Ruslan decides that the ledger will hand tasks to agents.

### What I would cut

Two are cards:

- `latent_team` from the default tool list (A5). No card showed a significant accuracy gain from it over one agent or over random thoughts. C15 found it cheaper than a text team with no measurable difference in accuracy, and C17's trained thoughts were no better than random. W2's card already says its callers must be the operator's own agents.
- `latent_read` and `latent_transfer` from the list when no runtime is configured (A5).

Three are design principles, not cards:

- **Lanes as equals, in how the product is described.** One memory, one hand-off, a transport chosen for you. This is input to E0's first decision (the one sentence that describes the product), which is Ruslan's.
- **Merging two agents' memories into one (X1's bridge, draft PR #155).** On X1's two-way synthetic benchmark, appending served a reader that uses history better; on its one-way test the two were close and sync was smaller. So this holds for that reader and that test. This says nothing against R3's room sync, which already replicates each machine's own events and never merges state (ADR-24).
- **A registry or discovery scheme of the ledger's own.** A2A, MCP, AGNTCY and ANP each define discovery already (section 1).

### The strongest argument against this

If Ruslan chooses the Hermes-like system, the ledger stops being a store that agents read and becomes the thing that gives agents work. Task states, streaming and push are then the core of the product, and A2A is the standard for exactly that, with LangGraph's Agent Server, Microsoft Agent Framework and CrewAI already speaking it [LG-a2a] [MAF-a2a] [CR-a2a]. Staying MCP-only would then mean building delegation on a protocol where tasks are an extension [MCP-tasks]. There is a second weakness: MCP's change notices help only if Claude Code and Codex act on them, and I did not verify that either client does. If they do not, "push over MCP" is a feature on paper. An A2A webhook would not fix that by itself, since it reports on a task for which push was set up; a mailbox outside MCP, as agent teams use, is the other option I see.

My answer to it: the cost of being wrong is small if the order below is kept. A1 to A4 are needed under either choice, and A9 is a small test (my estimate: about a week) that measures one part of the argument: what a briefing loses when it is mapped to an A2A artifact.

## 5. How to optimise the whole structure

In order. Each is a Backlog card, eval first.

| Card | Change | Needs | The eval that shows it worked |
| --- | --- | --- | --- |
| **A1 Both MCP eras on stdio** | Keep the `initialize` handshake for legacy clients. For modern ones add `server/discover` (supported versions, capabilities, identity) and read the protocol version and client capabilities each request carries, as the 2026-07-28 versioning page describes [MCP-basicver]. Tools only; no new capability is advertised | Nothing | Protocol fixtures: a legacy exchange and a modern one against one server, each listing and calling a tool, and a modern request for an unknown version answered with the specified `UnsupportedProtocolVersionError` and its supported-version data. The modern fixture also asserts the fields the revision requires on results (`resultType`; `ttlMs` and `cacheScope` on `server/discover` and `tools/list`) and that `ping`, which the revision removes, is not offered to a modern client; legacy results stay byte for byte as they are [MCP-chg]. Separately, a check that the installed Claude Code and Codex still list every tool the server is set to offer, recording which era each used |
| **A2 Inbox** | One tool, `ledger_inbox`: for a party and a cursor, the open questions whose `to` names that party (version 2 and 3 questions carry `to`; one without it is listed for nobody), new links to its graph, changed room proposals and newer graphs. The instruction block says to call it first. A second step, after A1, adds notices: the core `subscriptions/listen` carries tool, prompt and resource notices only [MCP-subs], and a new question changes none of today's lists, so the inbox must first become a resource a client can subscribe to | The tool needs nothing. The notices need A1 | The tool: on a seeded ledger (questions to this party, to the other party and to nobody; links; changed proposals; newer graphs; each kind on both sides of the cursor), the inbox returns exactly this party's items after the cursor. Then a two-agent rehearsal of 10 sessions with the instruction line and 10 without: it passes if the second agent finds the new question unprompted in at least 8 of the 10 with it and in at least 3 more than without it. The notices: a real inbox change makes Claude Code or Codex fetch the inbox; if neither does, the step is dropped and recorded |
| **A3 Delivery receipts** | Record each `context_for`, `graph_read` and `session_read`: the tool, the kind of target (graph or session) and its ID, the arguments that select the view (a briefing's `question` and `budget`), and the page ranges returned, under an agent label. A receipt is complete only when one view was served whole. This shows what the ledger served, not what the model read. The label is new: `install` would pass each agent's name to its MCP server, as it passes `CONTEXT_LEDGER_DB` when that is set (`src/install.mjs`). Show what was served in the console from receipts, not from links | Nothing. The label is self-asserted and the user docs must say so | For a graph and for a session: a reader served page 1 of 3 shows as partial; a reader served pages 1 and 3 of 3 also shows as partial; a reader served all three shows as complete. Pages of a full briefing and of a scoped one never add up to a complete receipt. D4's runner reads coverage from the ledger, and on a replayed fixture it equals the runner's own log |
| **A4 Briefing of what changed** | `context_for` takes `since: <graph ID>` and returns the added, changed, replaced and removed nodes, with the G9c "left out" lines. A node that is gone without a replacement is named as removed | Nothing; builds on `graph_diff` | On fixture graphs that include a node withdrawn without a replacement, the briefing names every added, changed, replaced and removed node and nothing else, and when fewer than a quarter of the nodes changed it is at most half the size of the full briefing. Then 10 questions to a live reader about changed and withdrawn facts: as many right as from the full briefing |
| **A5 Tool list by what is configured** | List `latent_read` and `latent_transfer` only when a runtime is set; `latent_team` only when a flag is also set. The card must first name the signal: the tool list is built once in the MCP process, while the runtime settings are read by the ledger server on each request, so the MCP process has to ask the ledger at start or take an explicit flag | Nothing | Three cases. No runtime: 11 tools, about 7,600 characters against 11,606. Runtime, flag off: 13 tools. Runtime and flag: 14 tools, the list as it is today. A runtime that starts after the MCP server: the card says whether a restart is needed, and the test shows it |
| **A6 Rooms follow the graph** | When a party publishes again, carry each choice to the new room if both end nodes kept their hash (version 3 graphs). A carried choice keeps its party. A choice that was pulled from another machine stays a pulled choice, so it still cannot confirm for this machine's own party | Nothing | Republish with one changed node: unchanged proposals keep their choices and the changed one starts again. A republished version 2 graph, which has no node hashes, carries no choice, and the old room keeps them. In R3's two-ledger tests: a carried pulled choice is still marked as pulled, and a proposal is agreed only after a confirmation in this machine's browser |
| **A7 Keys for parties** | Sign parcels and room updates with the P4a key. A party name is bound to the first key seen for it, and a different key is shown as a different signer. Once a party has a key here, an unsigned file that claims that party is refused | **Ruslan's yes and a human security review** (signing). A new ADR, numbered 25 or higher | A changed parcel is refused. A changed room update is refused. A changed file with its signature stripped is refused for a party that already has a key. A known party under a new key is flagged, never merged silently. An unsigned file from a party with no key here is accepted with an "unsigned" label |
| **A8 Cheaper publish** | Publish from where the last one stopped. Each graph stores the transcript position its publisher processed through (the last cited line is evidence, not that position). The next publish gets the prior graph and the lines after that position | **Ruslan's yes to spend** on a D4 rerun (no GPU) | D4 round 3 again with non-repeating chatter. It passes if the publish costs at most half of $0.875 and the builders still meet at least 14 of 15 requirements on average, and if a late correction that refers back to an earlier line is still applied |
| **A9 A2A face, as a test** | A separate program on loopback that serves an agent card with one skill, "brief", and returns a `context_for` briefing as an artifact with its citations in metadata. A long briefing is sent as streamed artifact chunks, which A2A defines [A2A-proto]; the ledger's own paging is not exposed | **Only if Ruslan decides the ledger will hand tasks to agents** (the question E0 holds). If it stays a store, A9 is closed unbuilt | An unmodified A2A client receives a briefing longer than one ledger page, whole, by streaming. It passes only if every citation of the whole briefing arrives in the artifact's metadata. The write-up lists what the mapping lost (marks, left-out lines) |

Not cards here, because they exist: one receipt for every hand-off (E5), agent profiles for a third agent (E8) and the routes page (E4), all on E0's branch; and the hub's own order: T1b and T1c need the GPU, and T1e is on the board.

**Recommended first PRs:** A1, A2 and A3. They need no GPU, no spend and no decision.

## Decisions that are Ruslan's

1. Whether the ledger will hand tasks to agents (the pivot). A yes opens A9; a no closes it unbuilt. Nothing else here depends on it.
2. Signing parcels and room updates (A7).
3. Spend for a D4 rerun (A8).

## Limits of this analysis

- **How the outside pages were read.** The protocol pages (A2A, MCP, ACP, AGNTCY, ANP) were downloaded and searched as text. The pages for Claude Code agent teams, the Claude Agent SDK and Microsoft Agent Framework were read as raw text. The pages for Codex, the OpenAI Agents SDK, LangGraph, AutoGen and CrewAI came through a fetch tool that summarises, so check their wording against the live page before relying on a detail. Only the ACP sentence is quoted at length; single words from a source are in quotation marks, and the rest is paraphrase.
- **Version labels** come from each project's own files: A2A from its releases, MCP from its versioning page, ACP 0.2.0 from its OpenAPI file [ACP-api], ANP 1.2 from its README.
- **Not verified:** whether Claude Code or Codex already send modern MCP requests or act on change notices; ANP's delivery model; whether a Codex subagent inherits its parent's history; AutoGen's exact status wording (its README names Agent Framework as successor); the normative texts of the MCP tasks and events extensions (their status here comes from the changelog and each extension's overview page); the published A2A v1.0.1 text (the main branch was read).
- **The A2A release date.** GitHub shows v1.0.1 on 2026-05-28 while the spec page still names 1.0.0, so the table says "1.0".
- **The tool-list measurement is the only product measurement made for this card.** The documentation checks were run separately and are in the eval log. Sections 4 and 5 are argument, not results.
- **Review.** The Codex review rounds are recorded in [the eval log](evals.md) under A0.

## Sources

All opened 2026-12-01.

**A2A**

- [A2A-spec] <https://raw.githubusercontent.com/a2aproject/A2A/main/docs/specification.md>, also <https://a2a-protocol.org/latest/specification/>
- [A2A-proto] <https://raw.githubusercontent.com/a2aproject/A2A/main/specification/a2a.proto>
- [A2A-rel] <https://api.github.com/repos/a2aproject/A2A/releases>
- [A2A-aaif] <https://a2a-protocol.org/latest/blog/2026/08/27/a-new-chapter-for-a2a-joining-the-agentic-ai-foundation/>

**MCP**

- [MCP-ver] <https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning.md>
- [MCP-chg] <https://modelcontextprotocol.io/specification/2026-07-28/changelog.md>
- [MCP-basicver] <https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning.md>
- [MCP-disc] <https://modelcontextprotocol.io/specification/2026-07-28/server/discover.md>
- [MCP-auth] <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/index.md>
- [MCP-http] <https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md>
- [MCP-subs] <https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions.md>
- [MCP-res] <https://modelcontextprotocol.io/specification/2026-07-28/server/resources.md>
- [MCP-tasks] <https://modelcontextprotocol.io/extensions/tasks/overview.md>
- [MCP-events] <https://modelcontextprotocol.io/extensions/events/overview.md>
- [MCP-reg] <https://modelcontextprotocol.io/registry/about.md>
- [MCP-sep] <https://modelcontextprotocol.io/seps/2127-mcp-server-cards.md>
- [MCP-gov] <https://modelcontextprotocol.io/community/governance.md>
- [MCP-agents] <https://modelcontextprotocol.io/community/interest-groups/agents.md>

**ACP**

- [ACP-welcome] <https://agentcommunicationprotocol.dev/introduction/welcome.md>
- [ACP-disc] <https://github.com/orgs/i-am-bee/discussions/5>
- [ACP-api] <https://agentcommunicationprotocol.dev/spec/openapi.yaml>
- [ACP-state] <https://agentcommunicationprotocol.dev/core-concepts/stateful-agents.md>
- [ACP-prod] <https://agentcommunicationprotocol.dev/core-concepts/production-grade.md>
- [ACP-discovery] <https://agentcommunicationprotocol.dev/core-concepts/agent-discovery.md>
- [ACP-meta] <https://agentcommunicationprotocol.dev/core-concepts/message-metadata.md>
- [ACP-repo] <https://api.github.com/repos/i-am-bee/acp>

**AGNTCY**

- [AG-lf] <https://www.linuxfoundation.org/press/linux-foundation-welcomes-the-agntcy-project-to-standardize-open-multi-agent-system-infrastructure-and-break-down-ai-agent-silos>
- [AG-docs] <https://docs.agntcy.org/>
- [AG-oasf] <https://docs.agntcy.org/oasf/open-agentic-schema-framework/>
- [AG-slim] <https://slim.agntcy.org/latest/>
- [AG-id] <https://spec.identity.agntcy.org/docs/intro>, <https://spec.identity.agntcy.org/docs/vc/intro>, <https://spec.identity.agntcy.org/docs/vc/agent-badge>
- [AG-dir] <https://dir.agntcy.org/latest/>

**ANP**

- [ANP-readme] <https://github.com/agent-network-protocol/AgentNetworkProtocol/blob/main/README.md>
- [ANP-02] <https://github.com/agent-network-protocol/AgentNetworkProtocol/blob/main/02-anp-did-authentication-protocol-specification.md>
- [ANP-03] <https://github.com/agent-network-protocol/AgentNetworkProtocol/blob/main/03-did-wba-method-design-specification.md>
- [ANP-07] <https://github.com/agent-network-protocol/AgentNetworkProtocol/blob/main/07-anp-agent-description-protocol-specification.md>
- [ANP-08] <https://github.com/agent-network-protocol/AgentNetworkProtocol/blob/main/08-ANP-Agent-Discovery-Protocol-Specification.md>
- [ANP-09] <https://github.com/agent-network-protocol/AgentNetworkProtocol/blob/main/09-ANP-end-to-end-instant-messaging-protocol-specification.md> (overview only)

**Claude Code and Codex**

- [CC-sdk] <https://code.claude.com/docs/en/agent-sdk/subagents>
- [CC-teams] <https://code.claude.com/docs/en/agent-teams>
- [CX-sub] <https://learn.chatgpt.com/docs/agent-configuration/subagents> (redirected from `developers.openai.com/codex`)
- [CX-mcp] <https://learn.chatgpt.com/docs/mcp-server>
- [CX-exec] <https://learn.chatgpt.com/docs/non-interactive-mode>

**Frameworks**

- [OA-hand] <https://openai.github.io/openai-agents-python/handoffs/>
- [OA-tools] <https://openai.github.io/openai-agents-python/tools/>
- [OA-trace] <https://openai.github.io/openai-agents-python/tracing/>
- [LG-graph] <https://docs.langchain.com/oss/python/langgraph/graph-api>
- [LG-hand] <https://docs.langchain.com/oss/python/langchain/multi-agent/handoffs>
- [LG-a2a] <https://docs.langchain.com/langsmith/server-a2a>
- [LG-mcp] <https://docs.langchain.com/langsmith/server-mcp>
- [AG2-teams] <https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/teams.html>
- [AG2-topic] <https://microsoft.github.io/autogen/stable/user-guide/core-user-guide/core-concepts/topic-and-subscription.html>
- [AG2-readme] <https://github.com/microsoft/autogen>
- [MAF-hand] <https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/handoff>
- [MAF-a2a] <https://learn.microsoft.com/en-us/agent-framework/integrations/by-component/agent-services/a2a>
- [MAF-over] <https://learn.microsoft.com/en-us/agent-framework/overview/agent-framework-overview>
- [CR-tasks] <https://docs.crewai.com/en/concepts/tasks>
- [CR-collab] <https://docs.crewai.com/en/concepts/collaboration>
- [CR-mem] <https://docs.crewai.com/en/concepts/memory>
- [CR-a2a] <https://docs.crewai.com/en/learn/a2a-agent-delegation>
- [CR-mcp] <https://docs.crewai.com/en/mcp/overview>
