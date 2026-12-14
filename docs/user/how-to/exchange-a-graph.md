# Exchange a semantic graph

*Moved from the README by card H23. Commands use a checkout of the repository, where `npm start` and `npm run --silent ledger -- …` stand in for `context-ledger start` and `context-ledger …` of an installed command.*

Import a transcript first. Take its session ID from `npm run --silent ledger -- search`, then create a JSON packet with that ID and the original JSONL line numbers shown in the reader. For example, if line 1 states the rollout goal and line 2 gives the next action, the packet can contain:

```json
{
  "version": 1,
  "sessionId": "REPLACE_WITH_IMPORTED_SESSION_ID",
  "nodes": [
    { "id": "rollout", "kind": "goal", "label": "Continue the rollout", "evidenceLines": [1] },
    { "id": "canary", "kind": "action", "label": "Run the Canary smoke test", "evidenceLines": [2], "status": "pending" }
  ],
  "edges": [
    { "from": "canary", "to": "rollout", "type": "advances" }
  ]
}
```

```sh
npm run --silent ledger -- graph publish packet.json
npm run --silent ledger -- graph read GRAPH_ID
```

Both commands return JSON containing the graph ID, packet, ready action IDs, and current decision IDs. Use the ID from publish in the read command. Either agent can consume the returned packet. The ledger checks that cited lines exist in the chosen transcript. Review the source text to establish whether it supports the claim, and use the usual approval process before acting.

Evidence must cite a line that produced a stored user or assistant turn. Lines that held only tool output or injected context are not stored, so citing them is rejected.

Each packet is a snapshot of one imported session. An exact repeat returns its existing ID. In a version 1 packet object key order does not matter, but the order of `nodes`, `edges` and `evidenceLines` does: reordering them produces a separate graph. A pending action is ready when its prerequisites are completed and its blockers are resolved. A decision becomes historical when another decision explicitly supersedes it. See the [packet schema](../../../schemas/semantic-graph.schema.json) and [evals](../../evals.md).

## Version 2: two parties

A version 2 packet adds a `party` (for example `leo`), `offer` nodes for what that person can give, `question` nodes with `to` (the party being asked) and an `open` or `answered` status, and an `answers` edge from a decision to a question. Optional `links` point at a node in another party's stored v2 graph:

```json
{ "from": "mcp-pairing", "graph": "OTHER_GRAPH_ID", "to": "gpu-time", "type": "matches" }
```

`matches` and `conflicts` connect goals, offers and actions (`conflicts` also accepts constraints and decisions). `answers` goes from a local decision to the other party's question addressed to this party. A node pair can carry only one link, and a superseded decision cannot start one. Responses for v2 graphs add `openQuestionIds`. See the [v2 schema](../../../schemas/semantic-graph-v2.schema.json).

Order carries no meaning in v2. The ledger stores the canonical order (nodes by kind, then ID), so reordered packets get the same graph ID.

Party names are self-asserted. The ledger only requires that a linked graph names another party and comes from a different imported transcript. It does not verify who a person is.

## Version 3: citations by message key or artifact

A version 3 packet is version 2 with `evidence` in place of `evidenceLines`. Each citation is either a message of the packet's session by its stable key (`session_read` shows it beside each line, for example `u:…` or `h:…`) or an artifact registered in the session's project:

```json
{ "id": "port", "kind": "decision", "label": "Port 4317", "evidence": [{ "message": "u:00000001-aaaa-4bbb-8ccc-000000000001" }, { "artifact": "ARTIFACT_ID" }] }
```

An artifact is a commit, a pull request or a file in a repository, and only a person registers it:

```sh
npm run --silent ledger -- artifact add commit orbit-labs/adapter 4317abc --project orbit
npm run --silent ledger -- artifact list --project orbit
```

(`POST /api/artifacts` and `GET /api/artifacts?project=` do the same.) The stored graph adds `citations`: for each node, the transcript lines its keys resolve to and the artifacts it cites, which `context_for`, the export and the console show. Versions 1 and 2 stay valid, and version 2 and 3 graphs link to each other and meet in rooms. See the [v3 schema](../../../schemas/semantic-graph-v3.schema.json).

### Approving nodes

Each version 3 node has a `nodeSha256`: a hash of its kind, label, status, recipient and citations. In the browser app, under **Review**, a person opens a graph by ID, types their name and approves or rejects each node. A decision belongs to that hash: when the agent publishes again from the same session, unchanged nodes keep their decision and a changed node starts unreviewed. `GET /api/graphs/GRAPH_ID` returns the current decisions, and MCP `graph_read` shows them. Only a signed-in browser on the ledger's own page can record one: the route needs the browser's sign-in (sent in a header by the page, with its own Origin and the browser's `Sec-Fetch-Site: same-origin`), which the CLI and the MCP adapter do not have. That keeps the CLI and the MCP adapter from recording decisions, but it is not a security boundary: whoever can read the access token can make a sign-in link with `ledger login` and act as a browser. It does not prove who clicked. Names are typed by the person and not verified. Hash-chained review events and edits come in P3.

A room follows a republish in the same way. A room belongs to two graph snapshots, so when a party publishes again, the room for the newer graphs is a new one. When it is first opened, each party's latest choice on the same link (the same type between the same two node IDs), made in any of the earlier rooms of the same two sessions and parties, is carried over if both nodes kept their hash. A link whose node changed starts undecided again, and so does a choice the other machine contradicted (the earlier room showed it as disputed). The room says which is which: the browser shows "carried over" or "undecided again" beside each party's choice, and the room's data has `carry` on the proposal. Version 1 and 2 graphs have no node hashes, so their new rooms start empty.

## Graph context and the savings meter

A graph belongs to the project of the session it cites. A link must point at a graph in the same project, and a room needs two graphs from one project.

`GET /api/graphs/GRAPH_ID/context` returns compact, deterministic text for a receiving agent, together with a `meter`. Stable sections (goals, constraints, decisions, offers, edges, links) come first and volatile ones (actions, blockers, questions, state) last. Links name the other graph by its party, and the identifiers that change with every edit (this graph, the transcript snapshot, the linked graphs) appear only in the final state section. So a revision that changes statuses, appends to the transcript, or links to the other party's newer graph keeps the text before `## action` byte-identical for prompt caching. Labels and file names are escaped onto one line, including U+2028 and U+2029. The meter compares the context with the full Markdown handoff of the session. Its token counts are estimates (UTF-16 code units ÷ 4), because tokenizers differ by vendor. For a very short transcript the graph can cost more than the handoff, and the meter reports that as a negative saving.
