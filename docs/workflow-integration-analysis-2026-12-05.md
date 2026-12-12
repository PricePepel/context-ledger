# How skills, Tan's workflow, context-ledger, hop and graphify fit together

5 December 2026. Analysis only: nothing here is built or decided yet.

Sources:
- "Don't Build Agents, Build Skills Instead", Barry Zhang and Mahesh Murag, Anthropic ([video](https://www.youtube.com/watch?v=CEvIs9y1uog), [write-up](https://ai.engineer/talks/CEvIs9y1uog-agent-skills)). Only the site's write-up was read. The full transcript didn't load, so exact frontmatter fields are taken from the Agent Skills spec as quoted in hop's `hop-habits-skill-files.md`.
- "All Code Is Slop (Except Mine)", Lauren Tan ([video](https://www.youtube.com/watch?v=O_zcc6Xl12g), transcript on ai.engineer), plus hop's `review-workflow-comparison-2026-12-05.md`.
- context-ledger: floorplan overview, AGENTS.md, `docs/`.
- hop: `Desktop\hop\*.md` (Habits analysis, skill files, org graph decision, structure snapshot).
- graphify: the skill, plus the measured costs in `hop-org-graph-decision.md`.

## 1. What each piece brings

| Piece | Its core idea | What it is best at | What it lacks alone |
|---|---|---|---|
| **Skills talk** | Don't build a new agent for each domain. Put the expertise in a folder (`SKILL.md` plus scripts and references) and load it in stages: metadata at startup, the body when relevant, scripts and files only when used. Model = processor, runtime = OS, skills = applications. MCP gives the connections; skills say how to use them well. | The **packaging and delivery format** for know-how | Where the know-how comes from, and how to tell whether a skill works. The talk lists testing, versioning, dependencies and learning as open problems. |
| **Lauren Tan** | The inverse trust pyramid. Codebase design and API shape at the wide bottom, then lint/types/tests, then runtime checks (CDP, feature map + CLI driver), then formal methods, with prose rules and skills at the narrow top. **Every correction becomes a deterministic check, or an API change makes the mistake impossible.** Review shrinks to looking at verification artifacts, and agents merge their own PRs. | **What to do with a correction**, plus verification | Capture: corrections are spotted by people, by hand |
| **context-ledger** | A local library of imported transcripts with line citations. Cited semantic graphs, an MCP (`context_for`, `session_search`, `graph_publish`, rooms), a latent runtime, eval-first cards, review by a different model, `check.mjs`, `features.json` + `drive.mjs`. Direction since 2026-12-01: an environment that equips and observes agents. | **Observation with provenance**: what happened and why, cited to the line | Doesn't turn what it sees into lasting changes in agent behaviour |
| **hop (Habits)** | Finds steering events in transcripts, runs them through a judge, fills structured fields, renders them from a template and installs them into every harness. The Context Brain holds *what* the user works on; Habits hold *how* they like to work. Success measure: steering rate after deployment. | **Learning from corrections** and installing the result into Claude Code, Codex and others | Code-side enforcement. A habit is always prose, the weakest layer in Tan's pyramid |
| **graphify** | Turns code (tree-sitter AST, no tokens) and docs (semantic extraction, about 9.6 tokens per source word measured) into a graph with communities, god nodes, query/path/explain, an MCP mode and a wiki mode. | **Structure across repos**: where things are and what connects to what | Intent and history (that's the ledger's job). Doc extraction is expensive. |

**They are layers of one loop, not rivals:**

```
 OBSERVE  →  UNDERSTAND  →  LEARN  →  ROUTE (Tan)  →  EQUIP (skills)  →  VERIFY  →  MEASURE ─┐
 ledger      graphify +     hop       check / API /    SKILL.md, rules,   features   steering   │
 import      ledger graph   judge     skill / rule /   MCP, wiki          + driver,  rate,      │
                                      nothing                             x-model    reverts    │
 ▲───────────────────────────────────────────────────────────────────────────────────────────────┘
```

## 2. The combined system, stage by stage

1. **Observe (context-ledger).** Transcripts from Claude Code and Codex are imported explicitly and stored locally with line numbers. This is the only place raw text lives. Everything downstream cites back to it.
2. **Understand (two graphs that do different jobs).**
   - **graphify = the "where" graph.** It covers code and repo structure. AST extraction is free and can cover all 17 hop-hq repos and context-ledger. Semantic extraction stays narrow: READMEs, ADRs and plans on chosen themes.
   - **context-ledger graph = the "why" graph.** It holds decisions, intents and corrections, each cited to a transcript line.
   - **Join key:** file paths and commit SHAs. A ledger node that says "we banned X in `src/server.mjs`" links to the graphify node for that file. Then "why is this code like this?" and "what code did this decision touch?" each take one query.
   - Floorplan stays as the readable map checked into the repo. graphify is the queryable graph across repos and docs. Don't keep a third map.
3. **Learn (hop Habits running on ledger data).** The steering detector reads ledger sessions rather than its own copy, finds correction events and sends them to the judge. The judge sorts each one: one-off instruction, temporary constraint, project convention, durable preference, reusable procedure, or nothing to learn.
4. **Route (Tan's rule decides where an approved correction goes).** This is the main thing the combination adds. hop currently turns every habit into prose. Instead, route each habit to the strongest layer it can reach:

   | Correction type | Goes to | Example |
   |---|---|---|
   | Mechanically checkable in code | `check.mjs` / eslint / clippy rule, whose message says what to write instead | "never `innerHTML` with transcript data" |
   | Can be designed out | API or architecture change (a card, not a file) | Dune's `useEffect` ban |
   | Situational procedure | **Skill**: `skills/<name>/SKILL.md` + `scripts/` | "how I write cold emails", "how we run a latent eval" |
   | Durable preference with no trigger | **Always-on rules file**, at most 12 entries | "no emojis", "sign off with / Julius" |
   | Project convention | AGENTS.md section (incl. `## Code Review Rules`, which Codex review reads) | "operated accounts are always left out" |
   | Nothing to learn | dropped | |

   For code conventions, a correction flagged twice must move down to a check. context-ledger already does this by hand (AGENTS.md section 4, card H9). hop would make it automatic and cited.
5. **Equip (the skills talk's format).** Skills install with progressive disclosure. The always-on file stays small. MCP servers give access: ledger `context_for` for history, graphify `--mcp` for structure. Skills hold the procedures for using those MCPs well, for example a "find prior decision before changing X" skill that calls `session_search`, then `context_for`, then graphify `path`.
6. **Verify (Tan + context-ledger).** Eval written before the work. Feature map + driver for runtime evidence. A different model reviews. A person reviews artifacts (screenshots, the drive output, state charts), not every diff line.
7. **Measure (closes the loop).** Track:
   - steering rate per habit after deployment (hop's metric);
   - **skill load rate**, because an on-demand skill fails to load about half the time in Vercel's eval;
   - recurrence of a review finding after it became a check;
   - revert rate.

   A habit that doesn't lower steering, or a skill that never loads, gets retired. This is the "testing and versioning" the skills talk leaves open.

## 3. File structure that combines them

```
<repo>/
  AGENTS.md                    # short: rules, pointers, "## Code Review Rules" (Tan: prose last, keep it small)
  CLAUDE.md                    # "@AGENTS.md" + Claude specifics
  .claude/skills/<name>/       # project skills (Claude Code)
     SKILL.md                  #   name + description (≤1,024 chars) decide whether it ever loads
     scripts/  references/     #   loaded only when used
  .agents/skills/<name>/       # same skills for Codex (generated copy, one source)
  scripts/check.mjs            # corrections that became deterministic (Tan's base layer)
  docs/evals/<ID>.md           # spec/acceptance first
  docs/features.json           # feature map  ┐ runtime verification
  scripts/drive.mjs            # CLI driver   ┘
  docs/handoff.md, docs/delivery-board.md
  floorplan/                   # human map, checked in
  graphify-out/                # queryable graph, gitignored, rebuilt by the skill pipeline

~/.claude/rules/hop-habits.md  # always-on personal habits, ≤12, written by hop, never the user's CLAUDE.md
~/.claude/skills/hop-<habit>/  # situational personal habits as skills
~/.codex/AGENTS.md             # Codex: only always-on file. Hop block needs Julius's decision (open question C1)
~/.context-ledger/             # local transcript DB + graphs (never committed)
~/hop-graph/                   # cross-repo graphify graph for hop-hq
```

Two sources, one rendering pipeline. **Skills about the project** live in the repo and are reviewed like code. **Skills about the person** are generated by hop into the home directory. Both use the same `SKILL.md` format, so the same load-rate measurement works for both.

## 4. graphify: where it fits and where it doesn't

- **Use it for:**
  - the cross-repo structure graph (hop-hq: about 38.7k code nodes, built with no tokens);
  - joining design notes to the code that implements them;
  - serving the graph to agents through `--mcp` or `--wiki`, so an agent asks the graph instead of reading files.
- **Keep the doc scope narrow.** Measured cost was about 2.18M tokens for 174 files. All of hop's plans would be about 11M.
- **Don't run `graphify update` on a graph with doc edges.** It is code-only and dropped all 182 doc edges in the Habits graph. Rebuild through the skill pipeline with its cache.
- **Not needed for small corpora.** The Habits graph's own report says its 25k words fit in one context window. A graph pays off across repos, not for one folder of notes.
- **The overlap to settle:** graphify's semantic doc graph and the context-ledger graph both pull concepts out of prose. Proposed split:
  - graphify reads **curated docs** (plans, ADRs, READMEs);
  - the ledger reads **conversations**, with line citations and the `visibleText` escaping and Host/Origin rules it already enforces;
  - they join on file and commit, so the same corpus is never extracted twice.

## 5. Risks

1. **Skills that never load.** Preferences go always-on, procedures go in skills, and load rate is measured.
2. **Text written by a model.** Model-written context files did worse in one study. Tan's rule and hop's template rendering agree: structured fields, a catalogue first, the user's own cited words second, free text last and labelled.
3. **Privacy.** Joining hop and the ledger means hop reads ledger data. That has to stay local, opt-in and explicit (AGENTS.md section 6: no background collection). Tests use synthetic transcripts only.
4. **Context budget.** Every always-on line costs tokens in every session. The cap of 12 and the under-200-line guidance both apply.
5. **Two owners.** hop-hq is Julius's org. Using context-ledger as hop's transcript source, or adding Codex review there, is a decision for both teams.

## 6. Decisions this needs (not made here)

1. Is context-ledger the transcript and "why" layer that hop Habits reads (one store), or does hop keep its own capture and only exchange through MCP? Framing: the 2026-12-01 direction says context-ledger equips and observes agents and doesn't run them. Serving as hop's read-only transcript and "why" store fits that. Anything where the ledger triggers or drives hop's agents doesn't. Ruslan and Julius decide.
2. Should hop's habit pipeline gain the "route" step, so a correction can become a check or AGENTS.md rule instead of always prose? If yes, hop needs a channel to propose repo changes as PRs, not just write home-directory files.
3. graphify vs floorplan for context-ledger: keep both (floorplan for people, graphify for querying across repos), or one?
4. Codex's always-on file: may hop write a marked block into `~/.codex/AGENTS.md`? This is Julius's decision.
5. Should the first slice be small and measurable? Suggested: one correction type ("a review finding seen twice") flowing ledger → judge → `check.mjs` rule, measured by whether the finding recurs.
