## G9c — Scoped briefing names the decisions and constraints it left out (defined 2026-11-30, before the code)

Found in D4 round 1 (section D4 below): a builder called `context_for` a second time with a narrow question and built from that scoped briefing. The briefing said `current decisions: …; 5 more left out`, as G9b intends, but a count does not say what is missing, and the builder invented a colour and fonts the full graph had. A scoped briefing now names the current decisions and constraints it left out by ID and label, so an agent that asked a narrow question can see which requirements it did not get.

| Eval | Expected |
| --- | --- |
| Named | A scoped briefing that leaves out a current decision (a decision no shown or hidden decision supersedes) or a constraint ends its state section with one line per left-out item, before the scope line: `left out: constraint <id>: <label>` and `left out: decision <id>: <label>`, sorted by kind name then ID (so constraints come first). The G9b counts stay as they are. |
| Only those | A superseded decision, a goal, an offer, an action, a blocker or a question that was left out is not named (actions and questions keep their G9b counts). A shown decision or constraint is not named. |
| Escaped | Each label passes through `inlineText`, so a control, format or bidi character in a left-out label prints as an escape and cannot add a line; IDs are already limited to safe characters by the graph schema. |
| Unchanged elsewhere | An unscoped briefing, and a scoped one that shows every current decision and constraint, has no `left out:` line and is byte-identical to before. The scope line stays the last line. |
| Budget | The lines count toward the budget. When the budget, not the question, drops a decision or constraint, it is named; the result still fits the budget, and a budget too small for the named lines is refused with the existing message rather than answered over budget. |
| Paging | Over MCP, the reassembled pages of a scoped briefing equal the HTTP briefing byte for byte and carry each `left out:` line once. |

Synthetic data only: the G9 orbit fixture with an added constraint and decision.

Clarifications:
- Q: Which kinds are named? → A: The card's two: current decisions (not superseded) and constraints (a constraint has no status and cannot be superseded, so every constraint is current). Ready actions and open questions keep their G9b counts. Recommended answer taken; the owner was away.
- Q: Is the list capped? → A: No. The budget already counts every line; a cap would bring back the silent omission G9b and K1 fixed. Recommended answer taken.
- Q: Where do the lines go? → A: In the state section, after the other state lines and before the scope line, which stays last (G9). Recommended answer taken.
- Q: Does a left-out item show its citations or edges? → A: No, only kind, ID and label; the scope line already says how to read the whole graph. Recommended answer taken.

### G9c results (2026-12-01)

- `src/scope.mjs` `graphWith` adds `leftOutNodes` (current decisions and constraints not shown); `src/context.mjs` prints one `left out:` line each, label through `inlineText`, sorted by kind then ID, before the scope line.
- Naming left-out items can make a briefing with fewer nodes longer, so the budget is no longer monotonic in the node count. The old shortcut (refuse when the no-node briefing does not fit) wrongly refused budgets that a partial briefing fits. `scopedText` now tries every count from the most down (at most 101 renders; 27 to 52 ms on a 100-node graph) and refuses with the smallest size seen.
- Tests: `tests/scope-named.test.mjs` (8 tests; one is the G9b loopback test, moved from `tests/scope.test.mjs` to keep that file in its H18 size budget) covers Named, Only those (a superseded decision, offer, question, action and blocker are left out and not named), Escaped (U+2060 and a tag character through the store; RLO, LF and TAB through `contextText`), Unchanged elsewhere, Budget (a sweep of every budget, a decision the budget drops, and a stub render with sizes 400, 100 and 300 that fails against the old shortcut) and a question that matches nothing. Byte-identical unscoped output is the existing golden test "without a question the briefing and meter are byte for byte what main gave before G9" in `tests/scope.test.mjs`. Paging: the MCP test there carries one left-out constraint and asserts its line appears once in the joined pages.
- Commands after the last code change (b57bb2b, on origin/main 4412a57): `node scripts/check.mjs` → `check: 429 files, no findings`; `npm run -s test:graph` → `# tests 9 # pass 9 # fail 0`; `node --test tests/scope-named.test.mjs tests/scope.test.mjs tests/context.test.mjs` → `# tests 34 # pass 34 # fail 0` (run before the round 2 test fix; `tests/scope-named.test.mjs` alone after it → `# pass 8 # fail 0`); `npm run -s test:node` → `# tests 997 # pass 981 # fail 2 # skipped 14`; the two failures are the handoff-bench spend-log tests (ENOENT on spend.jsonl under load), which also failed on the base commit dfd20e4 and do not touch G9c code.
- FYI, accepted by the eval's "no cap" answer: the smallest briefing grows with the number of current decisions and constraints (about 12,300 tokens in a 100-node test graph). A small budget on a large graph is refused, with the right size in the message, rather than answered with a few nodes.

### G9c review

Codex hit its usage limit on every attempt (2026-11-30 and 2026-12-01), so, as the coordinating session asked, independent Claude Sonnet agents reviewed it, given the eval, the diff and the walkthrough.

- Round 1 (Sonnet, on 7924913): no high or medium. Lows, fixed: no test for a question that matches nothing (added); the Named row's sort order was unclear (reworded). FYI: `tests/scope.test.mjs` is slow from its existing MCP tests.
- Round 2 (Sonnet, on 73111bd, after merging origin/main): no high or medium. Lows: no test left out an action or a blocker (fixed in b57bb2b); a test comment claimed the old shortcut refused a budget without asserting it (removed, since the stub-render test pins that regression); no golden byte-identical check (answered by the existing golden test above). FYI: the minimum-size trade-off above.
- Round 3 (Sonnet, on b57bb2b, the final diff): no high or medium; both lows confirmed closed. Nit: the absence checks for `pack` and `visa` are substring matches, which are safe today, and the `deepEqual` on the left-out lines is the stronger guard. FYI: only the 'Sunday' test carries a left-out action and blocker.
