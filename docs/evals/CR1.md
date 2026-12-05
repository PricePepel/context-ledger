## CR1 — Review memory between Claude and Codex

**Question.** Today a Codex review round knows about earlier rounds only through what Claude retypes into its prompt. Of 107 Codex review runs in this repository since 2026-11-10, none called a ledger tool, although the ledger is installed in Codex (card G8). Can the ledger hold a card's review rounds so that both sides read and write them directly, without losing anything the prompt carried today?

**Design choices** (recorded, not asked, per the project's defaults):

- A review thread is keyed by project slug and card ID. A round holds its reviewer, the commits it reviewed and its findings. A finding is named by round and number, for example `r2.3`.
- A finding's status is a fold of append-only events: `open` (implicit), `fixed`, `disputed`, `wontfix` or `duplicate`, each with an optional commit and note. Nothing is edited in place.
- A reviewer may mark a finding as repeating an earlier one (`repeats: "r1.2"`), which is how re-raised findings are counted.
- `code_review_brief` returns the whole thread, open findings first. It is read whole, not queried: card X1 measured that a structured memory read whole kept 1.00 and 0.97 of facts, and that querying it lost facts. Similar findings on other cards of the project are attached to each open finding by word overlap, as a hint for AGENTS.md step 5 ("was this found before?").
- The brief holds findings, fixes and the eval's path, never the author's chat or reasoning, so the reviewer still starts cold (AGENTS.md section 7).
- Agents may write rounds and resolutions. Nothing here settles a room proposal or a graph node review, which stay with people in the browser.
- Text from models is data: every field is length-limited and checked for one-line or well-formed text, secrets are replaced by markers before storing, and everything printed goes through `terminalJson`.

### Acceptance evals

1. **Store and API (synthetic, `node:test`).** Rounds number from 1 per card and project; a second project's card of the same name is separate. Bad input is refused with fixed sentences that echo no value: unknown fields, a bad card ID or commit, a title with a line break or bidi control, oversized text, more than 50 findings, a `repeats` that names no earlier finding, a resolution of an unknown finding. Status is the latest event. The stop rule in the brief says whether the last round had a high or medium finding and how many high or medium findings are still open. A secret in a finding is stored as a marker. Upgrading a version 9 ledger adds the tables and keeps its data.
2. **HTTP and MCP (synthetic).** The routes need the token (or, like every route of the server, the person's signed-in browser session) and check Origin on writes. The three tools work through the stand-in MCP client, refuse unknown arguments, and return text that escapes control and bidi characters. A brief larger than the result bound comes in pages.
3. **Synthetic review loop with the real Codex CLI.** A small synthetic repository with planted defects (synthetic code only) is reviewed for up to three rounds in two arms: *prompt*, where each round's prompt carries the earlier findings and their status as Claude writes them today, and *ledger*, where the prompt names the card and Codex reads and writes the thread through the tools. Fixes are applied by a script from a fixed answer key, one of them deliberately incomplete, and one finding is disputed. Measured per round: prompt size, Codex's reported input tokens, planted defects found, findings that re-raise a fixed or disputed one, and whether Codex called `code_review_brief` and `code_review_record`.
   - **Pass:** in the ledger arm Codex calls both tools in every round; from round 2 the ledger arm's prompt is at least 50% smaller; it re-raises no more fixed or disputed findings than the prompt arm; and it finds no fewer planted defects than the prompt arm, minus one.
4. **Real data.** (a) The review rounds already written in `docs/evals/` are loaded into a scratch ledger by a parser. Recorded: how many cards and rounds it reads, the share it could not parse, and how many findings have a similar finding on an earlier card, with a hand-checked sample for precision. Only these counts are committed. (b) This card's own independent Codex review rounds run through the review memory on the real diff, and the eval records whether Codex used the tools and what each round found.

### Results

To be filled in as the runs finish.
