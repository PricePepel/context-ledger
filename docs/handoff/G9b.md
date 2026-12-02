## Current checkpoint — G9b scoped briefing says what it left out (2026-11-21)

Branch `claude/g9b-scoped-state`. Read the G9b section of [the eval log](../evals/G9b.md). Found while rehearsing the investor demo from a clean install: a `context_for` briefing scoped to a question said `open questions: none` when the graph had an open question the question did not match, and a live agent told Ali that Leo needed nothing from him.

- Each state list in a scoped briefing names the shown items, then counts the rest (`1 left out`, `port; 1 more left out`). The scope line ends with `call context_for without a question for the whole graph` whenever a node is not shown. Unscoped briefings are unchanged.
- A budget now tries the full briefing first, since the hint makes a cut briefing longer.
- Live re-run: 3 of 3 runs no longer say Leo needs nothing.
- **Next owner:** in every live run the agent's first `context_for` call passed `budget` without `question` and was refused. Consider accepting a budget alone (cut the whole briefing), as a separate card.
