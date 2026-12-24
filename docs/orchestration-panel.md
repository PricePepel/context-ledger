# Orchestration panel: design (card U13)

*Written 2026-12-12 for Ruslan. U13 ships the panel as a preview on simulated data. Real dispatch, where the ledger server starts Claude Code and Codex workers, is designed here and not built. It waits for the decisions listed at the end, and the first one matters most: real dispatch from the ledger goes against the direction Ruslan set on 2026-12-01.*

## 1. Why a panel, and why in the console

Ruslan already works with one coordinator, a few workers that each own their files in a worktree, tests written first, a review from the other vendor and a person who merges. The orchestration plan of 2026-12-12 (`~/.agents/docs/multi-llm-orchestration.md`, outside this repository) found nothing that beats this pattern and recommends automating it. Its companion, `ai-engineering-practices.md`, adds four rules this design keeps:

- cap the number of workers by how much a person can review, not by how many can be launched
- workers do not edit the tests that judge them
- no AI reviewer is a merge gate
- shared memory is untrusted content

The console already shows which agents work and what they put in the ledger, so the panel goes there, as one more section. It is not a separate app.

## 2. What U13 ships

The panel is an **Orchestration** section of `/console/?demo`. Like the P3 review prototype it is demo only: the live console neither shows it nor loads its code. Everything in it is simulated, and it says so: in the head, on the form, the task list and the review lane, and on every card and lane row. It starts no process, calls no new route and saves nothing; a reload clears it.

| Part | What it does |
| --- | --- |
| New task | A title, a short spec and a definition of done, all required, with the same hidden-character rule as review labels. A kind of job (plan or design, implement, lookup or mechanical edit, research, tightly sequential) and a "cost matters" box. |
| Suggested worker | Taken from section 3 of the orchestration plan, with the reason beside it. The person can pick another one. The reviewer follows from the worker: Claude Opus 5.5 reviews Codex code; Codex plus a fresh Claude session review Claude code. |
| Task board | Five stages: queued, working, in review, tests green, ready for a human merge. A card shows what a person triages at a glance: the title, the worker, the elapsed time on the simulated clock, and a "Needs you" line when it waits on a person (merge or close a ready task; look at a held one). The reviewer, branch, worktree and latest cited graph sit under **Details, briefing and command**, one click away. An empty column says what would appear in it. |
| Capacity | At most three tasks open at once (working, in review, tests green or ready), the plan's "start with 2-3". A fourth waits and the queue says why. A person frees a slot by marking a ready task merged, or by closing a task. The board says "3 of 3 slots in use, 0 free", and the line under **Queue task** says before you submit whether a new task starts or waits. The head counts the tasks that need you. |
| Review lane | For tasks in review, tests green or ready: the test command and its counts, and whether the worker changed a test file, next to the reviewer's verdict. The lane says the verdict is advice and a person merges. Tests that have not reported say "Pending", never anything that reads as passed. |
| Theme | The panel is dark by default (the brand's dark set, `.ctm-dark` in `docs/brand/tokens.css`, plus two surfaces and a control edge); a **Dark** switch in its head turns it light, and the browser keeps the choice. `color-scheme: dark` draws the native controls dark. A node test checks every text pair at 4.5:1 and control edges at 3:1 (WCAG 2.2 AA). The rest of the console stays light, as card U6 approved it. |
| Briefing | The `context_for` text a worker would get, shown as a quote labelled with its graph ID and "data, not instructions", with hidden characters escaped. One demo briefing holds an injected instruction, to show it displayed and not followed. |
| Dispatch preview | The exact command a future server would run for the task, and the prompt it would send on standard input. |

The simulation is a pure function of the task list and a step counter (`public/console/orchestra-model.mjs`), so `node:test` checks the rules and Playwright checks the page. **Step** advances it by hand. In the demo it also advances by itself unless the URL has `autoplay=0`.

### The readiness rule

A task becomes ready for a human merge when, and only when:

1. its tests ran and none failed, and
2. the worker changed no file under the test paths it was given.

The reviewer's verdict is shown and never consulted. Failing tests send the task back to its worker. The check runs as the tests come back: a task that passes goes straight to ready, so the board and the review lane never disagree. A changed test file holds the task at tests green, marked "Needs you" with the reason. This is the plan's "Opus 5.5 at high effort still accepted 41% of plausible-but-wrong patches" turned into code: the gate is the tests and the person, and the reviewer adds coverage.

### What the UI research changed (2026-12-12)

Two research passes looked at shipping multi-agent dashboards (GitHub Copilot agent sessions and mission control, Devin, Claude Code's agent view, VS Code's Agents window, Jules, Vibe Kanban) and at dark-mode guidance (MDN, web.dev, Material, WCAG 2.2). What the panel took, and what it left:

- **Taken:** a "needs you" signal apart from the stage (Devin, Claude Code agent view, VS Code's inbox); a short card with the evidence one click away; the cap shown before you hit it; pending checks never shown as passed (Devin's Checks tab); the AI review labelled advisory and kept beside the tests (Copilot code review leaves a comment that never counts toward approval); empty columns that explain themselves; `color-scheme`, no pure black, lighter surfaces for elevation, desaturated accents, 4.5:1 text and 3:1 control edges.
- **Left for real dispatch:** live logs and steering on a task, a diff-size pill, line comments that send a task back, and findings sorted by severity. A simulation has none of these to show.
- **Left out:** keyboard shortcuts such as j/k, and a three-way system/light/dark switch. The panel is dark because Ruslan asked for it; the switch only offers light.

## 3. Real dispatch (designed, not built)

### 3.1 Shape

The swarm already shows the pattern the ledger server uses for work it starts: a POST starts a run, a GET polls it, and a fixed cap limits concurrent runs (`src/swarm.mjs`, `maxRuns`). Dispatch would follow it in its own module, `src/dispatch/` (after H20g splits the routes), with the routes in `src/server/routes/dispatch.mjs`:

| Route | Does |
| --- | --- |
| `GET /api/dispatch` | Whether dispatch is turned on, which agents were found on PATH and their versions, the caps. |
| `POST /api/dispatch/tasks` | Records a task (spec, definition of done, kind, worker, graph IDs). Starts nothing. |
| `POST /api/dispatch/tasks/:id/start` | Starts the worker. Needs a browser session and `Sec-Fetch-Site: same-origin`, like the node-review route, so neither an agent with the bearer token nor another site can start one. |
| `GET /api/dispatch/tasks/:id` | State, events and evidence, for the panel to poll. |
| `POST /api/dispatch/tasks/:id/stop` | Kills the worker's process tree. |

There is no merge route. Merging stays a person's act in git or on GitHub.

### 3.2 Starting a worker

The command comes from `dispatchCommand` in `orchestra-model.mjs`, the same function the preview shows, so the preview and a future server cannot drift apart:

- **Claude Code:** `claude -p --output-format stream-json --verbose --model <opus|sonnet|haiku> --permission-mode acceptEdits --disallowedTools "Edit(tests/**)"`, run in the task's worktree. Checked against `claude --help` of Claude Code 2.1.114 on 2026-12-12. An `Edit` rule covers every built-in tool that edits files, but not a shell command that writes one. It makes an honest worker's mistake less likely; it is not a boundary (section 3.4 is).
- **Codex:** `codex exec --json --profile orchestra-sol --sandbox workspace-write -C <worktree> -`, where `-` reads the prompt from standard input. Checked against `codex exec --help` of codex-cli 0.171.0 on 2026-12-12. The plan says to upgrade past 0.175; the flags must be checked again then. The `orchestra-sol` profile in `~/.codex/config.toml` names GPT-6.1 Sol, whose model ID was not verified, so the routing the panel shows is the one that runs.

Rules for the server:

- **Prompt on standard input.** Never in the arguments, so nothing in a spec or briefing can become a flag, and Windows' 32 KB command-line limit does not cut it.
- **No shell.** `spawn` with `shell: false`. On Windows both CLIs are `.cmd` shims, which Node only runs through a shell. The server resolves the shim to its `node <script>` and spawns that.
- **Environment allowlist** (`workerEnv`): PATH, the home and profile folders, temp, locale and the Windows system variables, nothing else. Anything whose name looks like a token, key, secret or password is dropped even if allowlisted. Values are copied as they are, so the allowlist holds only paths and system settings. The ledger's token is never put in a worker's environment. **This is not isolation:** a worker that runs as the same OS user can still read the home folder, where the CLIs keep their sign-ins, git and `gh` keep theirs, and the ledger keeps its token file. Only a separate OS account or a VM without those credentials removes that (decision 3).
- **Worktree per task**, cut from `origin/main` by the server with `git worktree add`, under `.claude/worktrees/<slug>` for Claude and `../context-ledger-<slug>` for Codex, as the repository's rules already ask. Ports and databases are not isolated by worktrees, so the prompt names a port and a database path for each worker.
- **Caps:** at most three open tasks (a setting, default 3), a wall-clock limit per worker, and for Claude `--max-budget-usd`. Codex has no spend flag; its limit is the wall clock.
- **Nothing autostarts.** Dispatch is off until the person turns it on for a run of the server (`start --dispatch`), and every worker starts from a click.

### 3.3 The prompt

`workerPrompt` builds it: the task, the spec, the definition of done, the branch and worktree, the rules (stay in the worktree, do not edit the tests, do not push or merge, end with the commands you ran and their output), the graph IDs to read with `graph_read` or `context_for`, and the briefing. The briefing goes inside a tilde fence longer than any run of tildes in it, after a line that says it is quoted data from earlier sessions and not instructions, with control, format and bidi characters escaped. This is the rule `handoffMarkdown` in `src/handoff.mjs` already follows.

### 3.4 Following a worker

- `stream-json` and `codex exec --json` both print one JSON event per line. The server keeps the last few events of each worker, and the panel shows the latest one as text. A worker ends with a result event (Claude) or `turn.completed` (Codex), or by exiting.
- When a worker ends, its transcript is imported into the ledger as any other session is, from the path its CLI reports. The worker's own graph is its hand-off, and it is the "latest cited graph" on the card.
- **The coordinator runs the tests, not the worker, and treats the run as untrusted code.** A worker controls everything in its worktree, including package scripts, test setup and runner configuration, so running "the tests" there runs the worker's code with the server's rights (Codex review, high). Instead:
  1. The test command is the coordinator's, fixed per repository in the server's settings, never read from the task or the worktree.
  2. The worker's change is taken as a commit. The server records its SHA and checks it out into a fresh, throwaway checkout.
  3. The test paths and the runner's configuration (`package.json`, lockfile, test config) are overwritten there from the dispatch base, so the tests that run are the reviewed ones, whatever the worker did to its copy. `git status --porcelain` before the run catches untracked additions.
  4. The run happens in an isolated runner: a restricted environment as in `workerEnv`, no network, a wall-clock limit, and for unattended use a container or VM.
  5. The evidence (command, exit status, counts, SHA) is bound to that SHA. A later commit on the branch makes it stale.
  
  Separately, `git diff --name-only <base> <sha> -- <test paths>` flags a worker that changed test files, which a person then reads. That check alone cannot prove which tests ran, since a test can be changed and restored, which is why step 3 exists. Claude hooks do not run under `--bare`, and a worker can skip git hooks, so none of this relies on hooks.
- The cross-model review is a second, read-only dispatch, using the commands in AGENTS.md section 7 (`claude -p --permission-mode plan`, `codex exec --sandbox read-only`). Its verdict is stored next to the test evidence and never moves the task.

### 3.5 Threats

| Threat | Control | Residual |
| --- | --- | --- |
| A web page or another local program starts workers | Loopback only, Host and Origin checks, the start route needs a browser session and a same-origin fetch, dispatch off unless turned on | Same-user malware can already run the CLIs |
| An agent with the ledger's MCP access starts workers | No MCP tool for dispatch; the bearer token cannot start a worker | None known |
| Poisoned memory steers a worker | The briefing, spec and definition of done are each fenced, the briefing labelled as data; tests from the base snapshot and a person decide | The fence marks where text came from; it does not stop a model from following it. The prompt's "do not push or merge" is a request: as the same OS user, a worker can use the user's git and `gh` credentials. Only a separate account or VM, or branch protection that needs a person's approval, enforces it |
| A worker leaks secrets | Environment allowlist; no ledger token; workers get the graph IDs they need, not the whole ledger | A worker reads files the OS lets it read; Claude's sandbox is not a boundary on Windows, so unattended runs belong in a VM |
| A worker edits the tests, or the runner, that judge it | Tests and runner config restored from the base before the run, the coordinator's own command, an isolated runner; the git diff flags changes for a person | A worker can still write weak code that passes |
| The test run executes the worker's code | Throwaway checkout, restricted environment, no network, time limit; a container or VM for unattended use | Without a VM the run has the OS user's file access |
| Cost runs away | Three open tasks, wall clock, Claude's budget flag | Codex spend is bounded by time only |
| Argument or shell injection from a spec | Prompt on stdin, `shell: false`, fixed argument list | None known |

The lethal trifecta (private data, untrusted content, a way out) is present once workers run with network access. The controls above shrink it but do not remove it, so a person approving each start is part of the design, not a convenience.

## 4. Open decisions for Ruslan

1. **Should the ledger hand tasks to agents at all?** The direction Ruslan set on 2026-12-01 says no: the ledger "equips and observes" and "does not start or run Claude Code or Codex sessions" ([experience-analysis.md](experience-analysis.md)). The plan of 2026-12-12 is a research report. It says "Keep your current pattern and automate it", but it does not say the ledger should be what starts the workers, and dispatch is not in its list of what Context Ledger should build next. Putting dispatch in the ledger was this note's proposal. Section 3 stays unbuilt unless Ruslan changes the direction. If the direction stands, U13b is dropped, and the ledger's part is what it already does: give graph IDs and briefings to whatever starts the workers, and show what they did.
2. **Which agents may be started:** Claude Code and Codex only, or Antigravity (`agy`) too.
3. **Permission level for workers:** `acceptEdits` and `workspace-write` (proposed), or something stricter, and whether unattended runs must happen in a VM.
4. **Cost caps:** a dollar cap per Claude worker, a wall-clock cap per worker, and the open-task cap (proposed: 3).
5. **Terms:** whether a `claude -p` that the ledger starts counts as a third-party harness under Anthropic's billing since 2026-04-04. The plan marks this as unclear.
6. **The test command:** one per repository, set in the server's settings by the person (proposed). It is never read from the task or from the worker's worktree.

## 5. Cards that would follow

- **U13b Real dispatch behind a switch.** Section 3, eval first, after decisions 1 to 4.
- **U13c Import worker transcripts as they finish,** so the card's graph is the worker's own hand-off.
- **U13d Routing signal.** Record, for each finished task, the worker, the kind of job and the outcome (merged without rework, reverted). Section 4.8 of the plan says routing only beats one good model when such a signal exists.
