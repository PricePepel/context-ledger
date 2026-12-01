## P4c — Free-text secret detection (defined 2026-11-18, before implementation)

P4b was narrowed to key formats with a fixed shape, because seven review rounds kept finding gaps in the free-text rules: bearer header values, and values after names such as `password=`. Each gap was the same problem: guessing exactly where a free-text value ends (quotes, escapes, punctuation, code). P4c takes a different approach and measures it against a written budget.

**Approach: line-tail redaction.** After an `Authorization: Bearer` header, or after a secret-like name followed by `:` or `=`, everything from the value's start to the end of that line is redacted. An opening quote stays visible, and nothing on later lines is touched. The scanner never decides where the value ends inside the line, so no fragment of it can be left. The cost is over-redaction of whatever else is on that line, which the budget below bounds.

**What is flagged:** a lead whose line tail starts with a value. Not flagged: an empty tail, a pure number, or a placeholder that fills the whole value (`${TOKEN}`, `<your-key>`, `changeme`, `xxxx`, `[REDACTED <kind>]`, `process.env.NAME`, a UUID or a 40-character commit hash). A tail with anything after such a placeholder is still flagged.

**Proposed budget (the user approves it, and the line-tail approach, before this leaves draft), on a labelled synthetic corpus built at test time:**

- **Misses: zero.** For every secret line, no character of the secret is left visible after redaction. The corpus covers bare, quoted, JSON, single-quoted and curl forms; escapes (`\/`, `\u` forms, an escaped quote, a backslash in a bare value); trailing punctuation; parentheses; long values; and short passwords. It includes every input earlier P4b review rounds reported as missed.
- **False alarms:** at most 10% of the benign lines that contain a secret-like name followed by `:` or `=` (config keys holding placeholders, numbers, code), and none of the benign lines without one (prose, hashes, UUIDs, ordinary code).
- **Line structure:** every line break survives, and text on other lines is unchanged byte for byte.
- **Speed:** a 1 MiB transcript, and 40,000 nested names on one line, each scan in under a second.

### Acceptance for the code

- `node --test tests/*.test.mjs` passes, with the corpus and the budget checks in `tests/secrets-free-text.test.mjs`. The P4b key-format tests still pass unchanged.
- No new dependency. `ledger redact` reports these findings like the others, with no preview.

### P4c results (2026-11-18)

- **Corpus:** `tests/secrets-free-text.test.mjs` has 38 secret lines, including every input earlier P4b review rounds and P4c rounds 1 and 2 reported as missed, plus 23 benign keyed lines and 13 benign plain lines. The test pins the exact list of false alarms and checks that the rendered text is exactly the line with each covered span replaced by its marker.
- **Misses:** 0. No character of any secret is visible after redaction.
- **False alarms:** 2 of 23 benign keyed lines (8.7%; 2 of 21 before round 2 added two benign fixtures), both code under a secret-like name: `token = getToken()` and `apiKey = config.apiKey`. No plain line is flagged. (The first count, 1 of 20, was wrong: it stripped the closing bracket from a redaction marker and so mis-judged it, and it left out `apiKey = config.apiKey`. Review round 1.)
- **Line structure:** line breaks survive and the other lines are unchanged. Each speed case runs well under a second.
- **Tests changed on purpose:** the P4b tests that asserted the narrowed scope now assert P4c's behaviour:
  - `password: hunter2` and short bearer values are now redacted;
  - code under a secret-like name is over-redacted;
  - a line tail merges with a key format on the same line, with no prefix shown.
- **Report wording:** the `ledger redact` scope line now says what is checked: key formats, and the rest of a line after a bearer header or a secret-like name.
- **Scope, stated after review round 1:** one physical line. A line ends at LF, CR or a Unicode line or paragraph separator, and a lead holds only spaces and tabs, so it never reaches the next line. A value that continues onto the next line, such as a quoted string with a line break inside it, is redacted only on the lead's line; the `ledger redact` report says so. A name split by a quote, such as `"pass"word`, is not recognised.
- **Codex, round 1** (of 941e48d): three high, three medium and one low finding, fixed with tests:
  - (high) A lead could cross a line break and redact the next line, and Unicode line separators did not end a line. Leads now hold only spaces and tabs, and every line separator ends a line.
  - (high) The placeholder check stripped punctuation inside quotes, so `password="changeme;"` and `password="}"` stayed visible; it also accepted malformed references and any angle-bracket label. A quoted value is now judged to its closing quote, and placeholders must be complete: `${NAME}`, `$(NAME)`, `$NAME`, or an angle-bracket label naming a key, token, secret, password, value or "here".
  - (high) A value that continues on the next line is only partly redacted. This is the line-tail rule itself, so the scope above and the report now say so.
  - (medium) Trimming the value with a regex was quadratic on long runs of spaces (2.17 s for 64,000). It is now a backward scan, with a timing test.
  - (medium) `api key`, and more than eight spaces or tabs before `=`, were missed. Both are found now; quote-split names stay out of scope.
  - (medium) The false-alarm count was wrong (see above), the corpus lacked the escaped-quote case and a benign fixture, and the rendered-output check could pass with a fragment showing. All fixed.
  - (low) The empty report said "No known key formats found" although both checks ran. It now says "No findings from the checks below", and the scope line names the leads and the placeholder exception.
- **Codex, round 2** (of d6c39db): two high, two medium and two low findings, fixed with tests:
  - (high) A quoted placeholder followed by more text, such as the shell value `password="changeme"synthetic9`, hid the whole value, and an escaped quote was taken as the closing one. The closing quote is now found on the same line past backslash escapes, and the quoted part counts as the whole value only when a delimiter (`, ; ) ] }`) or the line end follows it.
  - (high) The angle-bracket exemption matched a keyword inside any word, so `password=<monkey9>` stayed visible. It now needs a whole word (key, token, secret, password, value or here) split by spaces, underscores or hyphens.
  - (medium) The bearer lead backtracked on long padding before a non-Bearer value (343 ms for 32,000 spaces). The padding after the optional quote is now consumed only with the quote: under 1 ms for 128,000.
  - (medium) Rejected leads each rescanned the rest of the line (4.07 s for 8,000 `token=""`). The line end is now reused for later leads on the same line: 4 ms for 8,000 and 7 ms for 32,000. Both cases are in the timing test.
  - (low) The rendered-output check could miss a short leak. It now compares the exact rendered string.
  - (low) Line preservation was tested for LF and CRLF only. It now covers lone CR, U+2028 and U+2029, each with empty bearer and assignment leads before the separator.
  - Noted, not changed: U+0085 (NEL) is not a line end, so a value before it is redacted along with the text after it on the same physical line. That over-redacts and never leaks.
