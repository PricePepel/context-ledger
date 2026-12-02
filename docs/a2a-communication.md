# Agent-to-agent communication: where the ledger stands (A0)

*Written 2026-12-01 for Ruslan, from `main` at 232fb8b. Research and analysis only: no product code changed and no GPU was used. Every outside source was opened on 2026-12-01 and is listed at the end with a key such as [A2A-spec]. The proposed work is cards A1 to A9 on [the delivery board](delivery-board.md).*

How to read the marks:

- **Read** means I, or a research agent working for this card, opened the source that day. For the ledger it means the file is named.
- **Measured** means a number from a command run for this card or from a recorded eval.
- **Inferred** means my judgement. It is marked each time.

The pivot to a Hermes-like agent system belongs to card E0 (`docs/experience-analysis.md` on `claude/x2-experience-analysis`, draft PR #157). This document does not answer it. It says what each answer would mean for the protocol choice.

## Short answers

1. **The field has settled into three layers, and none of them is shared memory.** MCP connects an agent to tools and context. A2A lets one agent give another a task and get an artifact back; IBM's ACP merged into it. AGNTCY and ANP add directories and cryptographic identity. Inside one process, frameworks pass a task string, a whole message history or a shared state object through an orchestrator.
2. **The ledger does things none of them do.** It checks at publish time that every claim cites a stored line, marks each claim quoted or inferred, lets people confirm links in a room, and redacts what leaves the machine. A2A and MCP have no provenance field at all.
3. **The ledger lacks what all of them have.** An agent cannot be told that something changed. Nothing says who read what. A party's name is typed, not proven. And the MCP server speaks a protocol revision that the current specification calls legacy.
4. **The structure is right at the centre and wrong at the edges.** Keep the graph as the one memory and MCP as the one way agents reach it. Stop presenting four lanes as equals: the two cache lanes are a transport choice under one hand-off, and the latent team is research. Do not build an A2A server now.
5. **Six of the nine cards need no GPU, no spend and no decision.** First: speak the current MCP revision (A1), give agents an inbox (A2), record reads (A3).

## 1. What exists

### Protocols

| | A2A 1.0 | MCP 2026-07-28 | ACP 0.2.0 | AGNTCY | ANP 1.2 |
| --- | --- | --- | --- | --- | --- |
| Status | Linux Foundation project given by Google; v1.0.0 dated 2026-03-12, v1.0.1 2026-05-28; joined the Agentic AI Foundation 2026-08-27 [A2A-rel] [A2A-aaif] | Current revision 2026-07-28, an LF Projects series [MCP-ver] [MCP-gov] | Archived. Its site says "ACP is now part of A2A under the Linux Foundation!" [ACP-welcome]; the merge was announced 2025-08-25 [ACP-disc] | Linux Foundation project since 2025-07-29, started by Cisco; a set of components, not one spec [AG-lf] [AG-docs] | Community project, Apache-2.0, no foundation named [ANP-readme] |
| What is exchanged | Messages made of parts (text, raw bytes, URL, data); tasks with states; artifacts as the task's output [A2A-spec] [A2A-proto] | Tool calls, resources, prompts. Tasks are now an extension [MCP-chg] [MCP-tasks] | Runs, messages with parts, sessions [ACP-api] | Records that describe agents (OASF); messages over SLIM, which also carries A2A and MCP [AG-oasf] [AG-slim] | Agent descriptions, signed HTTP requests, direct and group messages [ANP-07] [ANP-09] |
| Memory | None. The other agent's state, memory and tools stay hidden by design. A `contextId` groups related tasks; the agent may keep state behind it and may expire it [A2A-spec] | No memory primitive in the pages opened. The Agents interest group puts memory and orchestration out of scope [MCP-agents] | Session history kept by the server [ACP-state] | Not found | Not found |
| Identity and trust | TLS, then whatever the agent card declares (API key, OAuth2, OpenID Connect, mTLS). A card may be signed with JWS; signing is optional [A2A-spec] | `serverInfo` and `clientInfo` are self-reported and not verified. OAuth 2.1 is optional and at the transport [MCP-disc] [MCP-auth] | TLS with Basic, Bearer or JWT [ACP-prod] | Cryptographic: verifiable credentials, DIDs, a signed "agent badge" [AG-id] | Cryptographic: `did:wba` identifiers and signed requests (RFC 9421) [ANP-03] [ANP-02] |
| Discovery | An agent card at `/.well-known/agent-card.json`, a registry, or direct configuration [A2A-spec] | A mandatory `server/discover` call; an official registry in preview; server cards as a final proposal [MCP-disc] [MCP-reg] [MCP-sep] | An agent manifest and `GET /agents` [ACP-discovery] | A federated directory with content-addressed, signable records [AG-dir] | `/.well-known/agent-descriptions` [ANP-08] |
| Delivery | Poll a task, stream it, or get a webhook. The spec says messages are not a reliable way to deliver critical information [A2A-spec] | One request, one reply or one stream. `subscriptions/listen` opens a stream of change notices. No webhook in the core; an events extension is in beta [MCP-http] [MCP-subs] [MCP-events] | Sync, async with polling, or stream [ACP-api] | Publish and subscribe [AG-slim] | Not verified |
| Context size | Silent (searched "context window", "token limit", "context size": no hit) | Silent on context windows | Silent | Not found | Silent |
| Provenance of content | No field. "Citation" appears once, in an example of an extension [A2A-spec] | No field. The nearest are the annotations `audience`, `priority` and `lastModified` [MCP-res] | A citation and a trajectory record on message parts, unchecked [ACP-meta] | For directory records and identities, not for message content [AG-dir] | Silent |

Two changes in MCP matter to the ledger (read, [MCP-chg] [MCP-basicver]):

- The 2026-07-28 revision is stateless. The `initialize` handshake is gone; each request carries its version and capabilities.
- A server built for the handshake is "legacy". The spec says a modern client that meets a legacy server fails, and that servers wanting both must implement both.

### Frameworks and coding agents

| System | What the receiving agent gets | Who routes | Peer messages | Provenance |
| --- | --- | --- | --- | --- |
| Claude Code subagents | Only the prompt string. It starts with a fresh context and returns only its final message, which the parent may summarise. A fork copies the conversation [CC-sdk] | The parent, by each subagent's `description` [CC-sdk] | Named subagents can message each other [CC-teams] | The sender is named as another session; nothing per statement |
| Claude Code agent teams (experimental) | The spawn prompt, not the lead's history. A mailbox file per agent and a shared task list [CC-teams] | Peers | Yes | Same |
| Codex | `AGENTS.md` and the task; the main thread collects subagent results. `codex exec` prints only the final message. The `codex mcp-server` command was removed [CX-sub] [CX-exec] [CX-mcp] | The main thread | None documented | Silent |
| OpenAI Agents SDK | On a hand-off, the whole conversation by default; an `input_filter` can cut it. An agent used as a tool gets one input string [OA-hand] [OA-tools] | Hard-wired hand-offs shown to the model as tools | No | Tracing for the developer; nothing the receiver sees [OA-trace] |
| LangGraph | A shared state object with reducers. The docs advise passing only the last messages on a hand-off, because full history raises token cost. Agent Server exposes A2A and MCP endpoints [LG-graph] [LG-hand] [LG-a2a] [LG-mcp] | A graph, or a supervisor model | Swarm hand-offs only | Silent |
| AutoGen, Microsoft Agent Framework | One shared thread that every participant sees; a hand-off gives the full context minus tool content. Agent Framework is the named successor and is an A2A and MCP client [AG2-teams] [MAF-hand] [AG2-readme] [MAF-a2a] | Round robin, a selector model, or hand-off tools | AutoGen Core has publish and subscribe [AG2-topic] | An author name on each message |
| CrewAI | The previous task's output; delegation tools take a task string and a context string. One crew memory whose records carry a `source` tag [CR-tasks] [CR-collab] [CR-mem] | The process, or a manager agent | Through delegation tools, synchronously | The `source` tag on memory records |

What the survey shows, in four lines (inferred from the two tables):

- **Two habits for context.** Either the receiver gets everything (OpenAI hand-offs, AutoGen threads) or it gets a short task string and returns a summary (Claude Code, Codex, CrewAI). The docs that discuss cost recommend the second. Neither says where a statement came from.
- **Push exists everywhere except in the ledger.** A2A has webhooks and streams, MCP has change notices, agent teams have mailboxes, AutoGen has topics.
- **Identity is real only in the network layer.** AGNTCY and ANP verify it with keys. A2A leaves it to the transport. MCP and every framework take a name on trust.
- **Nobody standardises memory.** A2A hides it on purpose, and MCP's own group rules it out of scope. The ledger's graph is outside what these protocols describe, so no protocol would replace it.

## 2. Where the ledger stands against them

### What the ledger does that they do not

| The ledger | Where (read) | Closest outside |
| --- | --- | --- |
| A claim must cite a stored transcript line or a registered artifact, and publish refuses one that does not resolve | [exchange-a-graph.md](user/how-to/exchange-a-graph.md) | ACP's citation record and CrewAI's `source` tag name a source and check nothing |
| Each node is marked quoted or inferred when published (G7) | [console.md](user/reference/console.md) | None found |
| Links between two parties' graphs are proposals that people confirm or reject. No agent tool can confirm | `src/mcp/tools.mjs` line 10, `src/rooms.mjs` | A2A's `INPUT_REQUIRED` state pauses a task for input. It does not record two parties agreeing |
| What leaves the machine is cut to the cited lines and passed through a secret scanner. A hand-off folder can be signed and checked with OpenSSL alone (P4a, P4d) | [share-a-graph.md](user/how-to/share-a-graph.md), [signed-handoff.md](signed-handoff.md) | A2A signs agent cards, not content |
| A graph has the same ID on both machines, so links survive the move (ADR-19) | [architecture.md](architecture.md) section 17 | None found |
| A briefing under a token budget that names what it left out (G9b, G9c) | `src/scope.mjs` | Silent everywhere: no protocol speaks of context size |
| Two lanes that move a model's cache instead of text | [mapper-hub.md](mapper-hub.md) | None. A2A treats the other agent as opaque |

### What they do that the ledger lacks

| Gap | Evidence in the ledger (read) |
| --- | --- |
| **Current protocol revision.** | `src/mcp.mjs` line 11 lists `2025-06-18`, `2025-03-26` and `2024-11-05`, and answers only `initialize`, `ping`, `tools/list` and `tools/call`. There is no `server/discover` |
| **Push.** | The server declares `capabilities: { tools: {} }` (line 28) and `src/mcp/protocol.mjs` line 25 says it sends no requests. The console polls every 2 seconds (`public/console/source.mjs` line 45) |
| **Discovery and capability description.** | An agent learns of the ledger from a block that `install` writes into its instruction file. There is no card that says which lanes, models or parties exist. E3 and E4 on the board cover the human side of this |
| **Task lifecycle and streaming.** | No tool is long-running by contract. The ledger performs no task for an agent, so this is a gap only if it becomes an orchestrator |
| **Verified identity.** | "Party names are self-asserted" ([exchange-a-graph.md](user/how-to/exchange-a-graph.md)). "A parcel is not signed" and "An update is not signed" ([share-a-graph.md](user/how-to/share-a-graph.md)). The stage 2 plan already has per-reviewer Ed25519 keys ([architecture.md](architecture.md) section 7) |
| **More than two kinds of agent.** | `src/store/transcript.mjs` parses `claude` and `codex` only, and a graph must cite an imported session. So another MCP client can read graphs and cannot publish one. E8 covers this |

A correction to a common summary: the relay and room sync are sometimes described as signed. They are sealed (AES-256-GCM, key in the code) and chained, and ADR-19, ADR-20 and ADR-24 each say "not signed".

## 3. What is weak in today's path between agents

Each line names the file or eval that shows it. Eval line numbers are for `docs/evals.md` at 232fb8b.

1. **Agents only pull.** An agent learns that the other party asked it a question only if a person tells it to look, or its instruction block reminds it. The G9b eval (line 5223) records the result of a missed look: a live agent told Ali that Leo needed nothing from him.
2. **Nothing records a read.** The console's "ali linked to 2 nodes of leo" comes from links in a later publish (`public/console/model.mjs` line 118). An agent that read a briefing and published nothing left no trace. D4 round 3 (lines 6925 to 6946) needed its own runner to learn that three builders read 3 of 9 pages.
3. **Readers stop early, and the ledger cannot see it.** Same eval: whole-chat builders met 7 of 15 requirements and the note writer read 1 page of 9. The write-up calls this an association, not a proven cause.
4. **Publishing is the expensive step.** D4 round 3: $0.97 for the ledger condition against $0.24, of which $0.875 was one publish that read the chat in 12 requests. The break-even is the 19th build (a projection in the eval).
5. **A hand-off is a whole snapshot.** `context_for` briefs one graph. `graph_diff` exists (G11) and returns a diff, not a briefing an agent can work from. A parcel carries one whole graph.
6. **Scoped briefings lost requirements twice.** G9b fixed a briefing that said "open questions: none"; G9c (line 5251) fixed builders that built from a narrow briefing and dropped requirements. Both are fixed. The pattern remains: a narrow pull hides what the reader did not ask about.
7. **A room is tied to two snapshots.** The room ID is a hash of the two graph IDs (`src/rooms.mjs` line 187). When a party publishes again, the room only points at the newer graph (`newerGraphs`). Choices do not carry over, unlike review decisions, which follow a node's hash.
8. **Party identity is typed.** See section 2. A pulled room choice is trusted to speak for the other party because the file says so.
9. **Sync by merging loses to appending.** X1's analysis (`docs/x1-sync-memory-analysis.md` on `claude/happy-merkle-620185`, draft PR #155): on a two-way test, hybrid sync scored 0.88 for a reader against 0.90 to 0.97 for "append everything". The best fix reached 0.93. Sync won only on size.
10. **The tool list spends context on lanes most sessions cannot use.** Measured for this card: `tools/list` is 14 tools and 11,606 characters, about 2,900 tokens by the ledger's own rule of four characters a token. The three latent tools are 4,020 of them (35%). They are listed whether or not a latent runtime is set up.

## 4. Is the structure right

### The picture today

Four lanes side by side (graph, warm cache, mapped cache, text), plus a hub for the third. E0 draws it the same way.

### Judgement (inferred)

**The centre is right.** The graph is the only lane a closed model can use, the only one with provenance, and the only one that crosses machines. The survey found no protocol that covers it. MCP is the right way to reach it: both supported agents are MCP clients, Codex removed its own MCP server, and the frameworks that speak A2A also speak MCP.

**The lanes are not peers.** They sit at three different levels:

| Level | What belongs here | Speaks |
| --- | --- | --- |
| Memory | The cited graph, rooms, review events | MCP to agents; parcels and room updates between ledgers |
| Transport | How a document reaches a model: text, warm cache, mapped cache through the hub | Chosen by the runtime, reported in a receipt (E5) |
| Research | The latent team | Nothing a user sees |

Text, warm cache and mapped cache answer one question: how does this model get this document cheaply. The graph answers a different one: what was decided, and where is the proof. Drawing them as four equal lanes invites the claim that a cache can carry a decision, and C13, C14, C15 and C17 measured that latent hand-offs between agents carry no facts.

**Where a latent lane fits in a protocol that carries text and files.** It fits below the protocol, not in it. Three facts decide this (read):

- A cache is valid for one exact model build, which is why T1d keys mapper files by build.
- It is large: 196,608 numbers per token for Phi-3.5 ([mapper-hub.md](mapper-hub.md)).
- It is not private. The same document says caches can be turned back into text.

So a cache is a local speed-up between runtimes that one operator runs. If it ever crossed a protocol, A2A has the two hooks for it: a part can hold raw bytes with a media type, and extensions are declared in the agent card [A2A-proto] [A2A-spec]. The rule would be the one the ledger already follows: text always travels, and the cache is an optional extra the receiver may refuse.

**Should the ledger speak an existing protocol instead of its own shapes.**

- *Agent to ledger:* it already does. The fault is that it speaks an old revision and uses only tools. Fix that before adding anything.
- *Ledger to ledger:* keep parcels and room updates. They carry cited excerpts, redaction markers and a hash chain, and no protocol has shapes for those. Signing them is the missing piece, not a new format.
- *An A2A agent card and task endpoint:* not now. A2A is for asking an agent to do work. The ledger does no work for an agent; it answers reads in one call. An A2A server must also listen on the network, and the ledger's safety rests on a loopback bind with no exception (ADR-20 gave that job to a separate relay program for this reason).

### Recommendation

Keep one memory (the graph) behind one protocol (MCP, brought up to the current revision), and treat the cache lanes as a transport choice that a receipt reports. Add what the survey shows everyone else has: change notices, read receipts and keys. Build an A2A face only as a separate program, like the relay, and only once the pivot decision says the ledger will hand tasks to agents.

### What I would cut

- `latent_team` from the default tool list (four cards of negative results; W2's card already says its callers must be the operator's own agents).
- `latent_read` and `latent_transfer` from the list when no runtime is configured.
- "Four lanes" as the way the product is drawn. One memory, one hand-off, a transport that is chosen for you.
- Merge-style sync between two memories (X1). Append with history, and let the reader take the newest.
- Any plan for the ledger's own registry or discovery. A2A, MCP, AGNTCY and ANP each already have one.

### The strongest argument against this

If Ruslan chooses the Hermes-like system, the ledger stops being a store that agents read and becomes the thing that gives agents work. Task states, streaming and push are then the core of the product, and A2A is the standard for exactly that, with LangGraph, Microsoft Agent Framework and CrewAI already speaking it. Staying MCP-only would leave the ledger as a passive tool that agents may not call, and section 3 shows they often do not. There is a second weakness: MCP's change notices help only if Claude Code and Codex act on them, and I did not verify that either client does. If they do not, "push over MCP" is a feature on paper, and a mailbox outside MCP (as agent teams use) or an A2A webhook would be the only real push.

My answer to it: the cost of being wrong is small if the order below is kept. A1 to A4 are needed under either choice, and A9 is a one-week test that turns the argument into a measurement.

## 5. How to optimise the whole structure

In order. Each is a Backlog card, eval first.

| Card | Change | Needs | The eval that shows it worked |
| --- | --- | --- | --- |
| **A1 Current MCP revision** | Answer both eras: keep the `initialize` handshake and add `server/discover` and per-request version handling of 2026-07-28 | Nothing | Protocol tests for a legacy and a modern client against one server; both CLIs still list 14 tools |
| **A2 Inbox** | One tool, `ledger_inbox`: for a party and a cursor, the open questions addressed to it, new links to its graph, changed room proposals and newer graphs. The instruction block says to call it first. Change notices over `subscriptions/listen` where a client acts on them | A1 for the notices; the tool needs nothing | Two-agent rehearsal: the share of sessions in which the second agent finds a new question without being told; first measure whether either CLI acts on a notice |
| **A3 Read receipts** | Record each `context_for`, `graph_read` and `session_read`: which graph, which pages, whether the end was reached, under the agent label `install` sets. Show reads in the console from receipts, not from links | Nothing. The label is self-asserted and the doc says so | A reader that stops at page 1 of 3 shows as partial; D4's runner reads coverage from the ledger instead of its own log |
| **A4 Briefing of what changed** | `context_for` takes `since: <graph ID>` and returns only added, changed and replaced nodes, with the G9c "left out" lines | Nothing; builds on `graph_diff` | A returning reader answers questions about changed facts as well as from the full briefing, at a recorded fraction of its tokens |
| **A5 Tool list by what is configured** | List latent tools only when a runtime is set; `latent_team` only behind a flag | Nothing | `tools/list` without a runtime drops from 11,606 to about 7,600 characters; with one, unchanged |
| **A6 Rooms follow the graph** | When a party publishes again, carry each choice to the new room if both end nodes kept their hash (version 3 graphs) | Nothing | Republish with one changed node: unchanged proposals keep their choices, the changed one starts again |
| **A7 Keys for parties** | Sign parcels and room updates with the P4a key. A party name is bound to the first key seen for it, and a different key is shown as a different signer | **Ruslan's yes and a human security review** (signing). A new ADR, numbered 25 or higher | A changed parcel is refused; a known party under a new key is flagged, never merged silently |
| **A8 Cheaper publish** | Publish from where the last graph stopped: the publisher reads only lines after the last cited one and republishes | **Ruslan's yes to spend** on a D4 rerun (no GPU) | D4 round 3 again with non-repeating chatter: publish cost and requirements met, against $0.875 and 14.7 of 15 |
| **A9 A2A face, as a test** | A separate program on loopback that serves an agent card with one skill, "brief", and returns a `context_for` briefing as an artifact with its citations in metadata | **The pivot decision** (E0). Not before | An unmodified A2A client fetches a briefing; the write-up counts what the mapping lost (marks, left-out lines, paging) |

Not cards here, because the board has them: one receipt for every hand-off (E5), agent profiles for a third agent (E8), the routes page (E4), and the hub's own order (T1b, T1c, T1e), which needs the GPU.

**Recommended first PRs:** A1, A2 and A3. They need no GPU, no spend and no decision.

## Decisions that are Ruslan's

1. Whether the ledger will hand tasks to agents (the pivot). It gates A9 and nothing else here.
2. Signing parcels and room updates (A7).
3. Spend for a D4 rerun (A8).

## Limits of this analysis

- **Quotes.** Only the ACP sentence is quoted. Other outside facts are paraphrased from the pages named. Pages for Codex, the OpenAI Agents SDK, LangGraph, AutoGen and CrewAI were read through a fetch tool that summarises, so check their wording against the live page before quoting it elsewhere.
- **Not verified:** whether Claude Code or Codex already send modern MCP requests or act on change notices; ANP's delivery model; whether a Codex subagent inherits its parent's history; AutoGen's exact status wording (its README names Agent Framework as successor); the MCP tasks and events extension texts; the published A2A v1.0.1 text (the main branch was read).
- **The A2A release date.** GitHub shows v1.0.1 on 2026-05-28 while the spec page still names 1.0.0, so the table says "1.0".
- **No run was made** beyond the tool-list measurement. Sections 4 and 5 are argument, not results.
- **One reviewer so far.** The Codex review of the claims is recorded in [the eval log](evals.md) under A0.

## Sources

All opened 2026-12-01.

**A2A**

- [A2A-spec] <https://raw.githubusercontent.com/a2aproject/A2A/main/docs/specification.md>, also <https://a2a-protocol.org/latest/specification/>
- [A2A-proto] <https://raw.githubusercontent.com/a2aproject/A2A/main/specification/a2a.proto>
- [A2A-rel] <https://api.github.com/repos/a2aproject/A2A/releases>
- [A2A-aaif] <https://a2a-protocol.org/latest/blog/2026/08/27/a-new-chapter-for-a2a-joining-the-agentic-ai-foundation/>

**MCP** (pages under <https://modelcontextprotocol.io>)

- [MCP-ver] `/docs/2026-07-28/learn/versioning.md`
- [MCP-chg] `/specification/2026-07-28/changelog.md`
- [MCP-basicver] `/specification/2026-07-28/basic/versioning.md`
- [MCP-disc] `/specification/2026-07-28/server/discover.md`
- [MCP-auth] `/specification/2026-07-28/basic/authorization/index.md`
- [MCP-http] `/specification/2026-07-28/basic/transports/streamable-http.md`
- [MCP-subs] `/specification/2026-07-28/basic/patterns/subscriptions.md`
- [MCP-res] `/specification/2026-07-28/server/resources.md`
- [MCP-tasks] `/extensions/tasks/overview.md`
- [MCP-events] `/extensions/events/overview.md`
- [MCP-reg] `/registry/about.md`
- [MCP-sep] `/seps/2127-mcp-server-cards.md`
- [MCP-gov] `/community/governance.md`
- [MCP-agents] `/community/interest-groups/agents.md`

**ACP** (pages under <https://agentcommunicationprotocol.dev>)

- [ACP-welcome] `/introduction/welcome.md`
- [ACP-disc] <https://github.com/orgs/i-am-bee/discussions/5>
- [ACP-api] `/spec/openapi.yaml`
- [ACP-state] `/core-concepts/stateful-agents.md`
- [ACP-prod] `/core-concepts/production-grade.md`
- [ACP-discovery] `/core-concepts/agent-discovery.md`
- [ACP-meta] `/core-concepts/message-metadata.md`

**AGNTCY**

- [AG-lf] the Linux Foundation press release "Linux Foundation Welcomes the AGNTCY Project", on <https://www.linuxfoundation.org/press>
- [AG-docs] <https://docs.agntcy.org/>
- [AG-oasf] <https://docs.agntcy.org/oasf/open-agentic-schema-framework/>
- [AG-slim] <https://slim.agntcy.org/latest/>
- [AG-id] <https://spec.identity.agntcy.org/docs/intro>, `/docs/vc/intro`, `/docs/vc/agent-badge`
- [AG-dir] <https://dir.agntcy.org/latest/>

**ANP** (files under <https://github.com/agent-network-protocol/AgentNetworkProtocol>)

- [ANP-readme] `README.md`
- [ANP-02], [ANP-03], [ANP-07], [ANP-08], [ANP-09]: the specifications with those numbers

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
- [CR-tasks] <https://docs.crewai.com/en/concepts/tasks>
- [CR-collab] <https://docs.crewai.com/en/concepts/collaboration>
- [CR-mem] <https://docs.crewai.com/en/concepts/memory>
