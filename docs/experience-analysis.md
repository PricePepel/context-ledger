# Experience analysis: one memory, three lanes (E0)

*Written 2026-12-01 for Ruslan, from `main` at 232fb8b. It reads the board, the handoff notes, the mapper hub design and the user docs, and it includes one walk through a fresh install on an empty database (section 3). No GPU was used and no product code changed. The proposed work is cards E1 to E10 on [the delivery board](delivery-board.md).*

## Short answers

1. **The product a new user meets is not the product we describe.** The README's first line and the home page both say "transcript library". The header links a Swarm page and a Console, and the start-up lines print the console address, but nothing in the first five minutes says that models can be connected, mentions latent hand-offs or the hub, or says what the swarm is for. The parts exist, but a user has to find three pages, about twenty commands and a dozen environment variables to reach them.
2. **Of the three ways agents can share context, one is ready for users, one works on this laptop only, and one cannot be used by anyone yet.**
   - The cited graph works today for Claude Code and Codex.
   - The warm cache (`latent_read`, the swarm page) works live, but only after a manual WSL and vLLM setup.
   - The mapped cache between different models has five measured pairs and a designed hub, and no path from a user's command to a hand-off: the library ships no manifest, and a verified hub route answers 501.
3. **The hub idea (2N parts instead of N × (N − 1) mappers) is right, and is still unproven.** T1a proved the split costs nothing by itself. Nobody has measured whether shared parts keep direct quality. T1c (training a split hub) is the work that decides it, and it waits for the GPU. The cheaper chain test, T1b, cannot give a verdict as planned (section 4). Neither is a board row yet: both are named only in T1a's eval and in [mapper-hub.md](mapper-hub.md).
4. **Closed models cannot take a latent lane.** No hosted API hands out a KV cache or accepts one. For Claude, GPT and every other closed model the graph is the bridge, which makes the graph the centre of the product and the latent lanes an accelerator between open models.
5. **The latent team should stay research.** C15 found that a sealed latent hand-off carries no facts (0 and 1 of 166) and that the team never beats one model alone. C13 and C14 found trained thoughts no better than random vectors, and C17 found the same for a hand-off trained to carry facts. Showing it to users as "swarm telepathy" would promise what four cards did not find.
6. **The cheapest large gain is the first five minutes.** Three defects found in one walk (section 3) and one missing command (find my sessions) decide whether a new user ever sees the rest.

## Direction, decided by Ruslan on 2026-12-01

After reading this analysis Ruslan set the direction. It changes the order of the cards in section 4, not the findings.

- **Context Ledger is a development environment for AI agents.** It is not an agent of its own, and it is more than an MCP server. Agents work in it; it is not one of the workers.
- **It equips and observes.** It gives the agents a person already uses their memory, their harness and their routes between models, and it shows what they did. It does not start or run Claude Code or Codex sessions. The local swarm stays the one thing it launches itself. This keeps it underneath agent workspaces such as T3 Code and Capy instead of competing with them.
- **What the environment is made of:**

| Part | What it gives an agent | State |
| --- | --- | --- |
| Memory | The cited graph every agent reads and writes | Shipped |
| Harness | Each agent's setup and instructions, improved from its own transcripts, with a person approving every change | Only the fixed block that `install` writes |
| Model routes | Which models are connected and which lane each pair uses | Cards E3 and E4; the hub is unproven |
| Workers | The local swarm for cheap parallel jobs | Works live with a model server |
| Observation and review | The console, the evidence panel, review events | Shipped. The console only reads; a person records review decisions in the library |

The harness part is the new one (card E10). The idea comes from two public sources, opened on 2026-12-01 through secondary write-ups, so the details are unconfirmed: Hermes Agent (Nous Research) keeps memory and skills that it refines from its own sessions, and Meta-Harness (arXiv 2603.28052) improves the harness around a fixed model by letting a proposer read the raw traces and scores of earlier attempts. The ledger already stores raw transcripts with line numbers and has an eval per card, which is what such a loop reads. A loop that turns transcript text into instructions is also an injection path, so no change reaches an agent's instruction file without a person's approval.

## 1. What the product is, in one picture

One memory, three lanes, and an honest fallback.

| Lane | What moves | Who can use it | State on `main` |
| --- | --- | --- | --- |
| **Graph** | A cited graph of goals, decisions, offers and questions; another agent reads a briefing instead of the transcript | Any agent that speaks MCP, closed or open | Shipped. Import, publish, `context_for`, rooms, review events, parcels, relay, room sync |
| **Warm cache** | One open model's reading of a set of files, kept warm and shared by many calls | Copies of one open model on a local GPU | Works live: `latent_read` (M2a), the swarm of up to 200 agents (S1). Setup is manual |
| **Mapped cache** | One open model's cache, translated into another model's cache by a trained mapper | Two different open models with a trained route | Five pairs measured and passing (L5), all with a Qwen2.5 receiver. Checkpoints sit on the GPU machine. Not reachable by a user |
| **Text** | The document itself | Everyone | Always the fallback, and every refusal names its reason |

The hub belongs to the third lane. With direct mappers, 8 models need 56 trained files; with a hub they need 16, and a ninth model adds 2 instead of 16.

What Ruslan described on 2026-12-01 maps onto this as follows:

| In his words | In the product |
| --- | --- |
| Swarm telepathy with pre-harnessed mappers and tokenizers | The mapped-cache lane: mapper parts keyed by exact model build (T1d), aligned by L3's rule 2 |
| The bridge, so N cases and not N squared | The mapper hub (T1a to T1f) |
| Interconnect closed-weight and open-weight models | The graph lane for everyone, with the latent lanes between open models |
| A self-harness for each model in the context memory layer | Per-agent setup: where its transcripts are, its instruction file, its MCP registration (today only for Claude Code and Codex) |
| One centralized system | One place that shows who is connected and which lane each pair uses (does not exist yet) |

## 2. What the evidence supports

Each line cites the card whose eval holds the numbers in [the eval log](evals.md).

**Safe to tell a user**

- A graph hand-off from a long session was about 3 times faster and used about 5 times fewer input tokens than the raw transcript at the same accuracy (cycle 7, six facts). The G6 review asks to hold this claim until G10's live runs, so present it as a small early test.
- On a nine-page chat with requirements spread through it, builders given the ledger briefing met 14 to 15 of 15 requirements, against 7 of 15 for builders reading the chat (D4 round 3). It cost more: $0.97 against $0.24.
- 100 local agents finish in 3.6 to 4.1 s on a warm 7B model, about 20 to 22 times faster than one after another on warm runs, 100 of 100 verified (S1b, U7).
- A mapped cache beats the sender's text summary by 0.30 to 0.39 F1 at about a tenth of the time, on five pairs (L5). Against the receiver reading the passage itself the result is mixed, so the claim is "better than a summary", not "as good as reading".

**Not safe to tell a user**

- That a latent team thinks better together. It equals one agent at 3 agents and falls behind at 31 and 101 (C15); trained hand-offs tie random vectors (C13, C14, C17).
- That adding a model is cheap. One mapper costs 3.6 to 5.4 GPU hours on the laptop (L5), and the hub's saving is a design until T1c.
- That a training-free alignment replaces the mapper. 0 of 28 checks passed (L4).
- That shared memory between two closed models syncs cleanly. X1's analysis (PR #155) found plain sync scores below "append everything" for a reader, and that the 1.00 result came from a prompt that named the graded facts.

## 3. The first five minutes, walked on a clean database

Done on 2026-12-01 with `main` at 232fb8b, a new database and the browser preview.

| Step | What happened | Problem |
| --- | --- | --- |
| Install | `npm install --global github:PricePepel/context-ledger` | The package is not on npm, so the one-line `npx` try needs a 60-character prefix on every command |
| Open the app at `localhost:<port>` | The terminal prints `http://127.0.0.1:<port>`, but typing `localhost` is a common habit, and the browser preview used for this walk did it. The page loads, and the archive says "Search failed. Sign in first: run npm run ledger -- login" | Two defects. The command is wrong for an installed copy (`signInHelp` in `src/server.mjs` and `linkFailure` in `public/login.js` both hard-code the checkout form; `src/welcome.mjs` already picks the right one). And at `localhost` a session is refused by design (P1f), but the page does not say the address is the cause |
| Sign in | The one-time link works at `127.0.0.1` | The link lasts 60 seconds, which is short for a first run |
| Library, empty | "The archive is empty. Add a transcript to get started.", beside the import form | The user must know that Claude Code keeps sessions under `~/.claude/projects/<folder>/<uuid>.jsonl`, then pick one of hundreds of files by UUID. This is where a new user stops |
| Same page, lower | "Negotiation room" and "Review" ask for 64-character graph IDs typed by hand | `GET /api/graphs` already lists them; a picker needs no new route |
| Console, empty | "Nothing published yet. When an agent publishes to the ledger, its nodes appear here." | It names no command and does not say how to connect an agent. The 34-second demo exists (`/console/?demo`) and is not linked from the empty state |
| Swarm page | Runs a labelled simulation; says how live runs are turned off | Good: it says why it is simulated. It does not say how to start a model server |
| Models | No page, no command | Connecting a model means `LATENT_ROOT`, `LATENT_URL`, `LATENT_MODEL`, `LATENT_HUB`, `LATENT_HUB_MODELS` and the `VLLM_*` settings (the swarm alone needs none since U11: it finds a model server at the usual local address), spread over four documents. `runtime/README.md` gives paths on one person's machine |

Other gaps a user meets later:

- **No single status.** Nothing answers "what is connected right now": the server, each agent's registration, the runtime, the model server and its models, the hub library.
- **Only two agents are first-class.** The console draws 16 kinds of agent, and `import` and `install` accept `claude` and `codex` only.
- **A hand-off does not say which lane it took.** `latent_transfer` has a receipt, `context_for` has a savings meter, the text fallback has a sentence. They are three formats.
- **User docs are written for a checkout.** Six of the eleven pages under `docs/user/` give checkout commands (`npm start`, `npm run ledger`), four of them under a note that these stand in for the installed command. There is no tutorial that starts from an installed copy and the user's own sessions.

## 4. What to build, in order

Each is a Backlog card with its eval still to be written. Order is by how many users reach the result, then cost.

| Card | What the user gets | Needs |
| --- | --- | --- |
| **E1 First five minutes** | Sign-in messages name the command of the copy that is running. A page opened at `localhost` says to use `127.0.0.1`. Empty states give the next step: the library names the import command, the console links its demo. Graph pickers replace typed IDs in Room and Review | No GPU. Small. Touches `src/server.mjs` message text only, not the checks |
| **E2 Find my sessions** | `context-ledger import --list` shows the Claude Code and Codex sessions in their usual folders (date, size, project folder), and `import --pick <n>` or `--latest` imports the one chosen. Nothing is read beyond file names and sizes until the user picks | No GPU. An ADR line: this is a listing the user asks for, not background collection. File and folder names are escaped for the terminal, and `--latest` shows what it picked and asks before importing |
| **E3 `context-ledger doctor`** | One screen: server, sign-in, each agent's registration, the runtime, the model server and its model IDs, live or simulated swarm, the hub library. Each failing line ends with the command that fixes it. The same data at `GET /api/status`, behind the same host, origin and session checks as every route; model IDs and paths are printed escaped | No GPU |
| **E4 Routes page** | A browser page listing who is connected (agents and open models) and, for each ordered pair, the lane a hand-off would take and why: mapped cache with its measured F1 and card, warm cache, graph, or text with the refusal sentence. This is where the hub becomes visible: a model with two verified parts lights its whole row and column | E3's status data. Reads `/latent/mappers` and the hub manifest |
| **E5 One receipt for every hand-off** | Every hand-off result carries the same small record: lane, reason when it fell back, tokens or bytes moved, time, verified or not. The console's activity feed shows the lane | Changes MCP result shapes additively; paging budget test |
| **E6 `context-ledger models add`** | One command that checks the model build, pulls its two hub parts and reports the routes gained. A wrapper over `python -m latent_hub pull` | Blocked on T1b, T1c, T1e, a published manifest, and two decisions of Ruslan's: the Qwen2.5-3B licence and manifest signing |
| **E7 Runtime in one command** | `runtime/start.sh` (and a Windows wrapper that calls WSL) starts vLLM and the pool, waits until both answer, and prints the two settings the ledger needs. `runtime/README.md` loses its machine paths | Runtime defaults are Ali's to approve. The script binds vLLM to 127.0.0.1, which is not its default |
| **E8 Agent profiles** | A table per agent: where its transcripts are and their format, its instruction file, how its MCP server is registered. `install` and `import` read the table, so a third agent is a table row and a parser, not a new code path | A third provider needs a schema step (noted in D3's handoff) |
| **E9 Tutorial for an installed copy** | "Your first hand-off in ten minutes": install, find a session, connect both agents, publish, read the briefing in the other agent. User pages use `context-ledger` commands | H23's second half moves files under `docs/user/how-to/`, so agree the order with its owner |
| **E10 Harness loop** | The ledger proposes a change to an agent's instruction block from that agent's own transcripts (a repeated correction, a step it keeps missing), with the lines that support it. A person approves or rejects it as a review event, and only an approved change is written. A hand-off benchmark run before and after says whether it helped | After E8. An eval that scores a harness change; a human security review, since it writes instruction files from transcript-derived text, which must also be escaped like any export |

**Order after the direction above:** E1, then E3, then E4, then E8 and E10. E1 decides whether a new user stays. E3, E4 and E8 are the environment itself: what is connected, which lane each pair takes, and one profile per agent. E10 builds on E8. E2 waits for H20e, which moves the import commands, or for the coordinator's word. None of these needs the GPU.

**The hub's own order, corrected after review.** T1b and T1c are not board rows yet; they are named in T1a's eval and in [mapper-hub.md](mapper-hub.md), and each needs a card before work starts. T1b (the chain test, about 1.5 GPU hours) was meant to say whether L5's files can ship as a pivot hub with no more training. It cannot say that as planned: its one compared route is Phi-3.5 to Qwen2.5-3B, the direct mapper for that pair ran out of memory in L5, and T1a's rule gives no verdict when that pair is missing. The chains through the two unfinished L5 pairs cannot run either. So the hub's quality question rests on T1c (about 14 GPU hours of training, plus evals), or on a T1b redefined around a pair that has a direct mapper, and E6 waits for one of them.

## 5. What not to build now

- **A latent team as a product feature**, until a sealed hand-off beats its floor (C15's condition, repeated by C17).
- **More direct mappers beyond L5's two unfinished pairs.** Each costs 4 to 6 GPU hours and the hub decides whether they are needed.
- **Layer streaming in the runtime** (T4's verdict).
- **Latent hand-offs to closed models.** Ruslan's long-term goal of Fable and Astra exchanging latents needs something the vendors do not offer. What can be built today is the X1 graph bridge between them, and its sync needs the changes that the analysis in PR #155 recommends, none of which is built yet.

## 6. Decisions that are Ruslan's

1. **The one sentence.** The direction is decided; the wording is not. Proposed: "Context Ledger is a development environment for AI agents: shared memory, a harness that improves, and routes between your models." The README, the home page heading and the package description would follow it, and the console would become the front door with the transcript library as one room in it. Today the product has three names in the interface (Context Ledger, CTM, Console).
2. **Publishing to npm**, which shortens every first command (P5's open item).
3. **The Qwen2.5-3B licence and manifest signing** (T1a's open items), which gate E6.
4. **Whether E1 may redirect `localhost` pages to `127.0.0.1`** instead of only saying so. A redirect is friendlier and touches the server's host handling, so it is his call.

## Limits of this analysis

- Card IDs E1 to E8 are also the labels of eval items inside the T1d and H16 sections of the eval log, and H16's board row speaks of an "E5 audit". `scripts/project-context.mjs` therefore lists some of those sections under these cards. H17's one folder per card removes the clash; until then, read a match by its heading.

- One walk, on Windows, by an agent. No person outside the team has been watched using the product.
- The mapped-cache numbers are SQuAD passages of at most 256 tokens.
- Reviewed once, by a read-only Claude Opus reviewer, on 2026-12-01 (Codex was out of usage). It found one high and three medium statements that were wrong or too strong, all corrected here; the record is in the E0 checkpoint of [handoff.md](handoff.md). The descriptions of Hermes Agent and Meta-Harness were not checked against primary sources.
