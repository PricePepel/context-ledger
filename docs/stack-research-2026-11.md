# Context Ledger's stack: research report

*Written 2026-11-30 · About 150 sources read, 60 cited below · Confidence: medium-high. Official docs, release notes, registry metadata and PRs back most claims; single-source claims say so.*

This answers two questions: is Node + JavaScript (with Python for GPU work) the right stack, and what modern options exist for its weak points (no static types, an experimental SQLite module, supply-chain exposure)? Lines starting **Inference** are my reasoning, not something a source says.

## Executive summary

Keep the stack. Change three things.

1. **Raise the Node baseline from 22.14 to 24.15 or later.** Node 22 reaches end of life on 2027-04-30. On Node 24, `node:sqlite` is a release candidate (since 24.15) and type stripping is stable (since 24.12). FTS5 has been compiled into Node since **22.16**. Our only FTS5 failure is on the local 22.14 build, so the full-text search problem behind P1a needs no new dependency.
2. **Add static type checking without a build step.** Use JSDoc in `.mjs` files, checked by the TypeScript 7 native `tsc --noEmit` in CI. Writing `src/` in TypeScript is ruled out: Node refuses to run type-stripped files from `node_modules` and says that limit "should never be lifted". Other typed languages all need a compile step. Derive packet types from our JSON Schemas so one file defines the contract.
3. **Harden the edges.** Put every `node:sqlite` call behind one module, because Node 26 renames `DatabaseSync` to `Database` and binds `undefined` as NULL. Pin the published version in the npx line agents run. Add a Python type checker (Pyrefly or basedpyright) and Ruff to CI.

Ruled out:

- **Deno:** its team says it will end development of the runtime a year after joining Cloudflare (announced 2026-10-09).
- **A Go or Rust rewrite:** there is no measured problem to justify it.
- **Moving our runtime to Bun:** Bun is viable later as a compiler for a single-binary channel, not as our runtime.
- **Turso/libSQL, PGlite, DuckDB and WASM SQLite:** each is pre-1.0 or alpha, needs native installs, has the wrong workload model, or can only keep data in memory on Node.
- **Zod, Valibot or ArkType as the contract:** our JSON Schema file must stay canonical.

## 1. Static type safety without a build step

**Where we are.** About 36k lines of `.mjs` with no tsconfig, no JSDoc type annotations (a few files have descriptive JSDoc comments) and no `@ts-check`. Hash-chained review events, signed manifests and v3 packets are checked only at runtime and in tests.

### 1.1 Shipping TypeScript source is ruled out for an npm package
- Node strips types by default since 22.18 / 23.6 and marked this stable in 24.12 / 25.2 ([Node docs v24](https://nodejs.org/download/release/v24.21.0/docs/api/typescript.html)). `--experimental-transform-types` was **removed in 26.0**, so Node runs only erasable syntax: no enums, parameter properties or decorators ([v27 docs](https://nodejs.org/download/release/v27.0.0-alpha.0.0.0/docs/api/typescript.html)).
- Node will not strip types under `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`).
  - [PR #63869](https://github.com/nodejs/node/pull/63869), merged 2026-10-19, adds `--experimental-strip-private-modules`, but only for packages marked `"private": true`, which npm refuses to publish. Single source: the PR places it in 26.14.0.
  - In that PR, TypeScript's Ryan Cavanaugh says uncompiled `.ts` should never be the entry point of a public package.
  - Node's own guide says to publish compiled JS plus `.d.ts` files ([publishing a TS package](https://nodejs.org/en/learn/typescript/publishing-a-ts-package)).
- **Inference:** `src/*.ts` would force a compile step before publishing, which breaks the no-build rule. Type stripping is fine for tests and scripts that never ship.

### 1.2 TypeScript 7 is now the checker
- TypeScript 7.0 (Go-native) shipped 2026-07-08 as the normal `tsc` ([announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)).
  - Full builds are 8–12× faster. Editor time to first error on VS Code's own repo fell from about 17.5 s to under 1.3 s.
  - New defaults: `strict: true`, `module: esnext`, `types: []`.
  - 7.0 has **no programmatic API**. 7.1 beta (2026-10-20) adds one ([7.1 beta](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/)).
- **JS checking was rewritten** to match `.ts` semantics ([Dec 2025 progress](https://devblogs.microsoft.com/typescript/progress-on-typescript-7-december-2025); [CHANGES.md](https://raw.githubusercontent.com/microsoft/typescript-go/main/CHANGES.md)):
  - **Removed:** `@enum`, Closure-style `function(string)` types, `module:` namepaths, and `@class` / constructor-function patterns.
  - **Changed:** values used as types need `typeof`; `@param {...T}` no longer makes a rest parameter; `@type` casts block narrowing; `Object` is no longer `any`.
  - **Still supported:** `@import`, `@typedef`, `@template` and `@satisfies` ([JSDoc reference](https://www.typescriptlang.org/docs/handbook/jsdoc-supported-types.html)).
- TS 6.0 is the last JS-based release. No 6.1 is planned, and it gets only security and compatibility fixes (Dec 2025 post).
- **Inference:** we have no legacy JSDoc, so writing in the TS 7 style from day one costs nothing.

### 1.3 JSDoc + `checkJs` in practice
- Svelte core moved to JS + JSDoc in 2023 ([devclass](https://devclass.com/2023/05/11/typescript-is-not-worth-it-for-developing-libraries-says-svelte-author-as-team-switches-to-javascript-and-jsdoc/)). webpack generates its `types.d.ts` from JSDoc ([webpack/tooling](https://github.com/webpack/tooling)).
- The common pattern is hand-written `.d.ts` files for complex shapes, imported with `@import` ([dts-from-js](https://www.typescriptlang.org/docs/handbook/declaration-files/dts-from-js.html)).
- You can adopt it a file at a time with `// @ts-check`, `// @ts-nocheck` and `@ts-expect-error`.
- **Insufficient data:** no study measures what JSDoc upkeep costs, only anecdotes ([case study](https://dev.to/what1s1ove/typescript-might-not-be-your-god-case-study-of-migration-from-ts-to-jsdoc-o99)). I also found no report on how Svelte or webpack coped with TS 7's JSDoc changes.

### 1.4 Other typed languages and checkers
| Option | Status (Nov 2026) | Build step? | Verdict |
|---|---|---|---|
| Flow | Maintained, puts Meta's needs first; comment syntax `/*: T */` needs no build ([docs](https://flow.org/en/docs/types/comments/), [InfoQ](https://www.infoq.com/news/2021/09/flow-facebook-not-js-with-types/)) | No | Thin ecosystem, worse editor support than TS |
| Hegel | Archived Jan 2024; its author says "TypeScript won" ([post](https://jsmonk.github.io/2024-01-29-last-days-of-hegel)) | — | Dead |
| ReScript 12, Gleam 1.19, Civet, PureScript 0.15, Kotlin/JS, Elm 0.19.1 | Active except Elm ([ReScript](https://rescript-lang.org/blog/release-12-0-0), [Gleam](https://raw.githubusercontent.com/gleam-lang/gleam/v1.19.0/CHANGELOG.md), [Elm](https://www.github.com/elm/compiler/releases)) | Yes | Breaks the no-build rule and means a rewrite |
| TC39 type annotations | Still Stage 1; the README's latest update is from 2023 ([proposal](https://github.com/tc39/proposal-type-annotations/)) | — | Years away, if ever |

### 1.5 Type-aware linting
- **typescript-eslint does not work with TS 7.0.** It needs TypeScript below 6.1 until TS 7 ships an API. Support for 7.1 is in progress ([#12518](https://github.com/typescript-eslint/typescript-eslint/issues/12518), [#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940)).
- **oxlint + tsgolint** type-aware linting has been stable since July 2026. It covers 60 of 62 typescript-eslint type-aware rules, is 12–18× faster, and runs on TS 7 ([blog](https://oxc.rs/blog/2026-07-22-type-aware-linting-stable), [docs](https://oxc.rs/docs/guide/usage/linter/type-aware.html)). Whether it works on JS + JSDoc is **not documented**.
- **Biome 2** infers types without `tsc`. Its `noFloatingPromises` catches about 75% of what typescript-eslint does ([blog](https://biomejs.dev/blog/biome-v2/)). It complements `tsc`; it does not replace it.

### 1.6 One schema for runtime checks and static types
- `json-schema-to-ts` infers types from a schema with `FromSchema`, and its README documents JSDoc use ([repo](https://github.com/ThomasAribart/json-schema-to-ts)).
- `json-schema-to-typescript` generates `.d.ts` files ([repo](https://github.com/bcherny/json-schema-to-typescript)).
- Ajv's `JSONSchemaType` has limited union support. `JTDDataType` works only for JSON Type Definition schemas. Compiled validators act as type guards ([Ajv TS guide](https://ajv.js.org/guide/typescript.html)).
- **Inference:** keep generated `.d.ts` files from `schemas/semantic-graph-v3.schema.json` in the repo and have CI fail when they drift, or use `FromSchema`. Both are dev-only.

### 1.7 Does typing pay off?
- About 15% of public JS bugs could have been caught by Flow or TS (95% CI 11.5–18.5%) ([Gao et al., ICSE 2017](https://discovery-pp.ucl.ac.uk/id/eprint/10064729/1/typestudy.pdf)).
- Across 604 repos, TS projects did **not** have fewer bugs, but code quality was better, and less `any` correlated with better scores ([Bogner & Merkel, MSR 2022](https://arxiv.org/abs/2203.11115)).
- 94% of compile errors in LLM-generated TypeScript were type-check failures ([Mündler et al., PLDI 2025](https://arxiv.org/abs/2504.09246)).
- **Inference:** agents write most of this repo, so a type checker is a fast feedback loop for them, not just a guard for humans. Types add to the RFC 8785 and Ed25519 test vectors; they don't replace them.

## 2. Runtime validation: keep Ajv
- **Ajv 8.20.0** (2026-04-24) has 4 dependencies and none run install scripts (checked locally with `npm ls`).
  - There was an 18-month gap between releases, 8.17.1 to 8.18.0 ([releases](https://github.com/ajv-validator/ajv/releases)).
  - The 2026 fixes ([CVE-2025-69873](https://nvd.nist.gov/vuln/detail/CVE-2025-69873) ReDoS, and a prototype-pollution bug) apply only with `$data`. `src/graph.mjs` uses `new Ajv2020({ strict: true, ownProperties: true })` without `$data`, so neither affects us.
- **Alternatives.** Versions and dependency counts are from the npm registry.
  - **Zod 4.6.** No dependencies. `z.toJSONSchema` works, but `z.fromJSONSchema` is experimental ([docs](https://zod.dev/json-schema)).
  - **Valibot 1.5.** No dependencies; needs an add-on to export JSON Schema.
  - **ArkType 2.2.** Imports JSON Schema through the early `@ark/json-schema` 0.0.3 ([blog](https://arktype.io/docs/blog/2.2)).
  - **TypeBox 1.x.** No dependencies, ESM only, and `typebox/schema` is a JSON Schema compiler tested against the official suite ([repo](https://github.com/sinclairzx81/typebox)).
- **Standard Schema** ([standardschema.dev](https://standardschema.dev/)) is now the common interface between these libraries. The MCP TypeScript SDK v2 accepts any Standard Schema that can produce JSON Schema, and has a `fromJsonSchema` adapter backed by Ajv ([MCP SDK docs](https://ts.sdk.modelcontextprotocol.io/v2/advanced/schema-libraries.md)). We write the MCP protocol by hand in `src/mcp.mjs`, so this doesn't bind us.
- **Inference:** other agents produce packets against our published JSON Schema, so the contract must stay in JSON Schema. Zod, Valibot and ArkType make TypeScript code the source of truth and convert from JSON Schema only experimentally. If we ever want zero runtime dependencies, TypeBox's compiler is the one worth testing.

## 3. Storage: `node:sqlite` remains the right choice

### 3.1 Status by Node line
| Line | Support window | `node:sqlite` stability | Notes |
|---|---|---|---|
| 22 (ours) | Maintenance; end of life **2027-04-30** | 1.1 active development ([docs](https://nodejs.org/docs/latest-v22.x/api/sqlite.html)) | FTS5 compiled in **from 22.16** ([PR #57621](https://github.com/nodejs/node/pull/57621), [22.16.0 notes](https://nodejs.org/en/blog/release/v22.16.0)) |
| 24 | Maintenance LTS; end of life 2028-04-30 | 1.2 release candidate since 24.15 ([docs](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)) | Still `DatabaseSync`; `serialize()` since 24.16 |
| 26 | Active LTS; end of life 2029-04-30 | 1.2 release candidate ([docs](https://nodejs.org/api/sqlite.html)) | 26.10: `undefined` binds as NULL. 26.11: `DatabaseSync`/`StatementSync` renamed to `Database`/`Statement`; old names kept as aliases ([DEP0210/0211](https://nodejs.org/api/deprecations.html), [PR #65988](https://github.com/nodejs/node/pull/65988)) |
| 27 (main) | First line of the yearly release model | Marked **stable** 2026-11-22 ([PR #67654](https://github.com/nodejs/node/pull/67654)) | No backport to 24 or 26 found |

- End-of-life dates are from [schedule.json](https://raw.githubusercontent.com/nodejs/Release/main/schedule.json) and the [new release schedule](https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule).
- The current build file enables FTS3, FTS5, RTREE, GEOPOLY, MATH_FUNCTIONS and SESSION ([sqlite.gyp](https://raw.githubusercontent.com/nodejs/node/main/deps/sqlite/sqlite.gyp)). JSON has been built into SQLite since 3.38 ([sqlite.org](https://sqlite.org/json1.html)).
- A local probe on Node 22.14.0 found SQLite 3.47.2 with no `fts5` or `rtree`.
- **Discrepancy to resolve:** `docs/architecture.md` §5.1 cites a public report (not checked by us) that Node 22.19.0 on linux-x64 has no FTS5. That contradicts the 22.16 build flags. CI on `main` runs Node 22 only, and its run [46516044178](https://github.com/PricePepel/context-ledger/actions/runs/46516044178) (2026-11-30) reports Node 22.23.5 with SQLite 3.54.1 and FTS5 on linux-x64, win32-x64 and darwin-arm64. The 22.19 report itself stays unresolved and stops mattering once Node 22 is dropped. Running the probe on Node 24 and 26 is planned (P1g's follow-up), not done.
- No async API exists in core yet. The rename was made so one can be added later ([#57445](https://github.com/nodejs/node/issues/57445)).

### 3.2 Alternatives
| Option | Native code | Full-text search | Maturity | Install risk | Fit for us |
|---|---|---|---|---|---|
| `node:sqlite` (Node ≥22.16 / 24 / 26) | none beyond Node itself (no separate addon) | FTS5 | Release candidate; stable on main | none | **Best** |
| better-sqlite3 13.2 | N-API addon; prebuilds bundled for win x64/arm64, macOS, Linux glibc/musl; no install script ([releases](https://github.com/WiseLibs/better-sqlite3/releases)) | FTS5 | Mature | Low, but segfaults below Node 22.14 ([#1514](https://github.com/WiseLibs/better-sqlite3/issues/1514)) | Fallback; needs an ADR |
| Turso / libSQL | napi-rs, only 4 targets ([registry](https://registry.npmjs.org/@tursodatabase/database/latest)) | Experimental, Tantivy-based, not FTS5 ([blog](https://turso.tech/blog/beyond-fts5)) | Pre-1.0; "keep independent backups" ([repo](https://github.com/tursodatabase/turso)) | Medium-high | Poor |
| PGlite 0.6 | WASM, 27 MB | Postgres tsvector | Alpha, single connection ([repo](https://github.com/electric-sql/pglite)) | Low | Poor (rewrite to the Postgres dialect) |
| DuckDB 2.0 | Native, 8 targets | FTS index doesn't update automatically; extension downloads on first use ([docs](https://duckdb.org/docs/2.0/core_extensions/full_text_search.html)) | Mature, but built for analytics | Medium | Poor: many small transactions are "not a primary design goal" ([docs](https://duckdb.org/docs/lts/connect/concurrency)); trigger limits break our append-only chain |
| sql.js / sqlite-wasm | WASM | FTS3 only / in memory on Node ([Makefile](https://raw.githubusercontent.com/sql-js/sql.js/master/Makefile), [sqlite-wasm](https://github.com/sqlite/sqlite-wasm)) | Mature | none | Poor |

## 4. Runtimes, languages and distribution

### 4.1 Deno: ruled out
- Deno 2.9 is technically strong ([v2.9](https://deno.com/blog/v2.9)): it reads npm lockfiles, refuses dependencies younger than 24 hours by default, and `deno compile` targets 6 platforms ([docs](https://docs.deno.com/runtime/reference/cli/compile/)).
- But on 2026-10-09 the team joined Cloudflare. Their post: "We will support the Deno runtime for another year… After that year we will end our development of the Deno runtime." ([Deno](https://deno.com/blog/cloudflare); [Simon Willison](https://simonwillison.net/2026/Oct/9/deno-is-joining-cloudflare/)).

### 4.2 Bun: an option later, as a compiler
- Anthropic acquired Bun in Dec 2025 ([Anthropic](https://www.anthropic.com/news/anthropic-acquires-bun-as-claude-code-reaches-usd1b-milestone), [Bun](https://bun.com/blog/bun-joins-anthropic)). Claude Code ships as a Bun-compiled native binary, signed for macOS and Windows ([setup docs](https://code.claude.com/docs/en/setup)).
- Bun 1.4 (2026-08-20) is a full rewrite from Zig to Rust. It passes 100% of Node's `node:sqlite` tests but says it "is not 100% compatible with Node.js yet" ([Bun 1.4](https://bun.com/blog/bun-v1.4), [InfoQ](https://www.infoq.com/news/2026/09/bun-ai-rewrite-zig-rust-4-months/)).
- `bun build --compile` targets 8 platforms, including musl and win-arm64. Its docs admit the binary is "still way too big" ([docs](https://bun.com/docs/compiler/executables)).
- **Inference:** a compiled binary embeds the runtime, so every runtime CVE forces a release of our own tool. Bun's Ed25519 support in `node:crypto` was **not verified**.

### 4.3 Node single executables: not ready
`node --build-sea` (since 25.5) is labelled "1.1 active development", and its virtual file system "1.0 early development". Node's CI doesn't test it on Alpine or Intel Macs, and the docs show only ad-hoc macOS signing ([SEA docs](https://nodejs.org/api/single-executable-applications.html)). I found no notable production users.

### 4.4 Go and Rust
- **They are the usual choice for binary MCP servers.** GitHub's official MCP server is Go ([repo](https://github.com/github/github-mcp-server)). Codex CLI was rewritten in Rust ([InfoQ](https://www.infoq.com/news/2025/06/codex-cli-rust-native-rewrite)) and ships on npm as a JS shim with per-platform `optionalDependencies`, no install scripts and SLSA provenance ([npm](https://registry.npmjs.org/@openai/codex/latest)).
- **Porting is feasible but slow.** TypeScript's own Go port took about 16 months to reach stable.
- **Inference:** for 36k lines with a browser UI, a rewrite is justified only by measured startup, memory or install pain, and we have none.

### 4.5 How MCP servers ship in 2026
- **Official SDKs.** Tier 1: TypeScript, Python, C#, Go, Rust and Ruby ([SDKs](https://modelcontextprotocol.io/docs/sdk)).
- **Registry package types.** The registry (in preview) accepts npm, PyPI, NuGet, Cargo, OCI and MCPB; MCPB entries carry a SHA-256 ([package types](https://modelcontextprotocol.io/registry/package-types), [MCPB](https://blog.modelcontextprotocol.io/posts/2025-11-20-adopting-mcpb/)).
- **Share by type.** One community count (Sep 2026) found npm 59.5%, PyPI 25.3%, MCPB 7.9% and OCI 6.2%, with 54.8% of servers remote-only ([dev.to](https://dev.to/amareswer/the-mcp-registry-by-the-numbers-38nc)). **Single source.**
- **Inference:** npx is still the mainstream channel for local MCP servers.

## 5. Supply chain
- **Incidents.**
  - chalk/debug compromised via phishing, 2025-09-08 ([StepSecurity](https://www.stepsecurity.io/blog/20-popular-npm-packages-compromised-chalk-debug-strip-ansi-color-convert-wrap-ansi)).
  - Shai-Hulud worm, more than 500 packages, Sep 2025 ([CISA](https://www.cisa.gov/news-events/alerts/2025/09/23/widespread-supply-chain-compromise-impacting-npm-ecosystem)).
  - Shai-Hulud 2.0, preinstall-stage, Nov 2025 ([Check Point](https://blog.checkpoint.com/research/shai-hulud-2-0-inside-the-second-coming-the-most-aggressive-npm-supply-chain-attack-of-2025/)).
  - TanStack, May 2026: malicious versions carried **valid SLSA provenance** ([Snyk](https://snyk.io/blog/tanstack-npm-packages-compromised)).
- **npm's response.**
  - Classic tokens revoked Dec 2025 ([Socket](https://socket.dev/blog/npm-to-implement-staged-publishing)).
  - npm 12 (Jul 2026) no longer runs dependency install scripts by default, including under npx ([changelog](https://github.blog/changelog/2026-06-24-upcoming-breaking-changes-for-npm-v12/)).
  - A trusted-publishing loophole was fixed in Oct 2026 ([THN](https://thehackernews.com/2026/10/github-tightens-npm-publishing-after.html)).
- **Where we stand:** pure JS, one dependency, 4 transitive dependencies, no install scripts in our published dependency tree, so npm 12's install-script change doesn't affect installing it.
- **Inference:** our real exposure is publishing credentials and a floating `npx` version. Provenance alone didn't stop TanStack. What helps:
  - publish only through trusted publishing with provenance;
  - have `ledger install` write a pinned `@pricepepel/context-ledger@x.y.z` spec (ADR-15c allows a version; check that the default pins one);
  - keep the dependency count at 1.

## 6. Python (`runtime/`, about 10k lines)
| Checker | Version | Status / license | Typing-spec conformance | Unannotated code |
|---|---|---|---|---|
| Pyrefly (Meta) | 1.5.1 | Stable since 2026-05-12 / MIT ([v1.0](https://pyrefly.org/blog/v1.0/)) | 87.8% in Mar ([vendor blog](https://pyrefly.org/blog/typing-conformance-comparison/)); about 100% in Nov (single source, [dashboard](https://github.com/python/typing/blob/main/conformance/results/results.html)) | Infers aggressively and checks function bodies |
| Pyright / basedpyright | 1.1.414 / 1.40.2 | Stable / MIT; basedpyright's baseline shrinks automatically ([docs](https://docs.basedpyright.com/latest/benefits-over-pyright/baseline/)) | 97.8% in Mar | Checks function bodies; infers from library source |
| mypy | 2.4.1 | Stable / MIT; parallel `-n` since 2.0 ([blog](https://mypy-lang.blogspot.com/2026/05/)) | 58.3% in Mar | Skips function bodies by default |
| ty (Astral) | 0.0.115 | **Beta** / MIT ([PyPI](https://pypi.org/project/ty/)) | 53.2% in Mar | Quiet by design (gradual guarantee) |
| Zuban | 0.11.1 | AGPL-3.0 | 96.4% in Mar | Avoid because of the license |

- PyTorch moved its CI to Pyrefly, and the rollout found "numerous bugs" ([PyTorch blog](https://pytorch.org/blog/pyrefly-now-type-checks-pytorch/)). torch and vLLM both ship `py.typed`, so checkers read their annotations.
- **OpenAI announced on 2026-03-19 that it would acquire Astral** (uv, ruff, ty) ([OpenAI](https://openai.com/index/openai-to-acquire-astral)). I found no confirmation that the deal has closed. The tools stay MIT/Apache, so pin their versions.
- Ruff 0.16 grew its default rule set from 59 to 413 rules ([blog](https://astral.sh/blog/ruff-v0.16.0)), so expect a large first diff.
- A type checker would have prevented about 15% of defects in Python projects ([Khan et al.](https://rebels.cs.uwaterloo.ca/papers/tse2021_khan.pdf)). Static checkers can't see tensor shapes ([jaxtyping FAQ](https://docs.kidger.site/jaxtyping/faq/)).
- **Inference:** run Pyrefly or basedpyright in CI only, pinned, with a committed baseline that we shrink over time, plus pinned Ruff. Keep runtime JSON checks in the standard library (dataclasses plus explicit checks). Validate shared fixtures against the Node-side JSON Schema with the `jsonschema` package as a dev-only dependency.

## Recommendation: phased plan

| # | Change | Why now | Runtime dependency? | Needs |
|---|---|---|---|---|
| 1 | `engines` `^24.15.0 \|\| >=26.0.0`; CI matrix Node 24.15.0, 24 and 26; run the FTS5 probe on each and make FTS5 required (see `docs/architecture.md` §20) | Node 22 end of life 2027-04-30; settles P1a with no new dependency | No | ADR (users must have Node 24) and the user's yes |
| 2 | One SQLite module: `sqlite.Database ?? sqlite.DatabaseSync`; check fields explicitly before inserting into hash-chained tables | Node 26.10 / 26.11 API changes | No | Card |
| 3 | `jsconfig.json` with `checkJs`; TypeScript 7 as a dev dependency; `tsc --noEmit` in CI; JSDoc in TS 7 style; start with `reviews.mjs`, signing/bundles, `graph.mjs`, `store.mjs` | Agents write most of the code; catches type errors before runtime | No (dev only) | Card |
| 4 | Types generated from `schemas/*.json` (`.d.ts` with a drift check, or `FromSchema`) | One contract for Ajv and the type checker | No (dev only) | Card |
| 5 | Pinned npx spec in `ledger install`; trusted publishing with provenance | Supply chain (TanStack, Shai-Hulud) | No | Card; touches install/security, so a human review |
| 6 | Pyrefly or basedpyright plus Ruff in `runtime.yml`, pinned, with a baseline | Python has no static checks | No (CI only) | Card |
| Later | Trial oxlint `--type-aware` on JSDoc; evaluate TypeBox compiler versus Ajv; optional single-binary channel (`bun build --compile` or Node SEA, plus MCPB) beside npx | Only if a measured need appears | — | Backlog |

**Not recommended:** writing `src/` in TypeScript; Flow, ReScript, Gleam or other compile-to-JS languages; Deno; a Go or Rust rewrite; Turso, PGlite, DuckDB or WASM SQLite; replacing Ajv with Zod, Valibot or ArkType.

## Gaps and open questions
- Whether oxlint's type-aware rules and Biome's inference work on JS + JSDoc (not documented).
- Ed25519 in `node:crypto` under Bun 1.4 and Deno (not verified).
- Whether the "stable" mark for `node:sqlite` will be backported to Node 24 or 26.
- Production users of Node single executables (none found).
- Whether OpenAI's acquisition of Astral has closed.
- No neutral 2026 benchmarks of validation libraries.
- How much it costs to keep JSDoc current: no empirical data.

## Methodology
Four parallel research passes (static typing; runtimes and distribution; storage and validation; Python tooling) ran about 165 web searches and read about 100 pages in full. Most were official docs, release notes, GitHub PRs and issues, and npm/PyPI registry metadata. Local read-only checks covered the repo's typing setup, Node built-ins in use, Ajv options, the dependency tree and install scripts, the Python CI matrix, a `node:sqlite` FTS5 probe on Node 22.14.0, a check that Node 22.14.0 refuses to bind `undefined` (`ERR_INVALID_ARG_TYPE`), and the probe output of `main`'s CI run 46516044178. Firecrawl was unavailable because its keyless daily limit was used up; the built-in WebSearch and WebFetch were used instead. Claims backed by one source are marked as such.
