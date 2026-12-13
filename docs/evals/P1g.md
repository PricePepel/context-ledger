## P1g — Node 24 baseline ADR (2026-11-30)

Docs only: proposed ADR-21, 21a and 21b in `docs/architecture.md` §20, pointers in §§4, 5, 5.1, 6 and 9 and in the note at the top, the evidence in `docs/stack-research-2026-11.md`, and Backlog cards P1h, P1i and P1j. The duplicate ADR numbers it found were fixed by H24 (#132). No code, CI or `package.json` change. The research behind it used web sources only; no transcripts.

Clarifications:
- Q: Raise to 24 only, or also make FTS5 required? → A: Both, as separate decisions. ADR-21a takes effect only after P1h's probe passes on every lane and P1j ships the migration, and it can be withdrawn on its own.
- Q: Should `src/mcp.mjs` run the version check even though it never loads SQLite? → A: Yes, so every entry follows one tested rule. The message names the Node path, for desktop agents that find an older `node`.
- Q: `>=24.15.0` or a range that leaves out 25? → A: `^24.15.0 || >=26.0.0`. 25 is out of support.

Acceptance for this card: every claim about the repository matches the code at `origin/main` a3b6fdf; nothing in `docs/architecture.md` contradicts §20 without a pointer to it; the follow-up work is on the board; and `node scripts/check.mjs` passes.

### Review of P1g (2026-11-30)

Two independent reviewers were given the diff and the research file without this session's reasoning: Codex (`codex exec --sandbox read-only`, after one attempt hit its usage limit) and a fresh Claude subagent. Both asked for changes before approval. All findings were fixed in the draft. None were rejected.

- **High, both reviewers:** the index design did not fit the real `messages` table (`text_json` is a JSON string literal). The migration did not fill the index from existing messages. Purge in §6 would have updated the index twice once triggers existed. §20 now indexes decoded text through a view, and the migration probes FTS5 first, then runs `rebuild` and `integrity-check` before `user_version` moves. The delete trigger is the only path that maintains the index, and a no-update trigger blocks edits in place.
- **High, Claude reviewer; medium, Codex:** a version check in a module's body runs after its static imports, and `src/server.mjs` imports the store statically. §20 now specifies a no-import `src/node-version.mjs` that every entry runs before `await import()`. It also specifies the stderr, stdout and exit contract, and a CI rejection lane.
- **Medium:**
  - The floor (24.15.0) was never tested, and `>=24.15.0` admitted 25.
  - The pointer at the end of §5.1 overclaimed. CI run 46516044178 already answered the Windows and macOS question.
  - ADR-5's refusal does not cover builds from before schema versions.
  - Passages in §§4, 5, 5.1, 6 and 9 and the top note had no pointers to §20.
  - Follow-up work was missing: the README, the integration docs, `tests/npx-entry.test.mjs`, the lockfile and the AGENTS.md section 6 rule. `ledger doctor` does not exist.
  - Approval, CI evidence and the migration are now three separate milestones.
- **Low:**
  - A named import of `Database` fails on 24, so a namespace import is used.
  - `tests/fixtures/count-opens.cjs` patches only `DatabaseSync`.
  - The binding-values risk was overstated.
  - Some wording went further than its sources: backports, LTS dates, deprecation details and the claim "never strips".
  - ADR-10a was also used twice. H24 (#132) has since renumbered both duplicates.
  - The research file overclaimed on JSDoc, native code, Deno and npm 12.

Evidence after the last change: `node scripts/check.mjs` on the worktree (result recorded with the commit), and `gh run view 46516044178 --log` for the probe lines.
