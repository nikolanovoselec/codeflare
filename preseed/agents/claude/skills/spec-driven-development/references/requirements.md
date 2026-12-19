## Spec structure (nested layout, canonical)

```
sdd/
├── README.md            # Vision, principles, actors, domain index, "Out of Scope" section
├── .review-decisions.md # Existing user-invoked review decision history; not the live queue
└── spec/
    ├── {domain}.md      # Requirements per feature area
    ├── glossary.md      # Canonical term definitions
    ├── constraints.md   # Technology stack, cross-cutting CON-* constraints
    ├── changes.md       # Semantic changelog (≤2 sentences per entry, user-facing only)
    ├── config.yml       # mode, enforce_tdd, test_globs, src_globs (defaults to "src/** lib/** app/** pkg/** cmd/** internal/**" minus test/build dirs when unset; see spec-enforce-truth § Inputs), allowlists
    ├── .init-triage.md   # Import Mode triage queue (only present during transition)
    └── .review-queue.md        # Findings escalated for human review (replaces .review-needed.md)

documentation/
├── README.md            # Lane index + glossary-with-synonyms + related pointers
├── lanes/
│   ├── architecture.md         # universal lane
│   ├── api-reference.md        # emit only when source has HTTP routes
│   ├── api-reference-admin.md  # emit only when source has admin endpoints
│   ├── configuration.md        # emit only when source has env vars / config files
│   ├── deployment.md           # emit only when project is deployable
│   ├── security.md             # emit only when source has auth / CSRF / CSP code
│   ├── observability.md        # emit only when source has logging / metrics
│   ├── troubleshooting.md      # emit only when commit history references incidents
│   └── {project-lane}.md       # optional first-level lane explicitly indexed by documentation/README.md
└── decisions/
    └── README.md               # ADR ledger (kept as sibling of lanes/)
```

Project root also has:
```
README.md          # Links to sdd/ and documentation/
tests/             # Tests (each test references a REQ ID for spec-reviewer to verify)
pending.md         # In-flight work and known gaps (NOT requirements)
```

**Dual-layout support during migration window.** Skills detect layout via `test -d sdd/spec`. Projects on flat layout (`sdd/{domain}.md` directly) keep working; `/sdd clean` migrates flat → nested on demand. The flat layout will be deprecated after one release cycle; no new flat-layout projects should be created.

**Layout is exhaustive (binding).** The tree above is the COMPLETE allowed shape under `sdd/` and `documentation/` on the nested layout. The seven standard lane names, `api-reference-*` siblings, and first-level project lanes explicitly linked from `documentation/README.md` are allowed; anything else is a violation:
- No `sdd/spec/README.md` — the single comprehensive index is `sdd/README.md` (Vision + Actors + Design Principles + Domains table linking to `spec/{file}.md` + Out of Scope, plus one-line links to constraints/glossary/documentation/changelog).
- No `documentation/lanes/README.md` — the lane index is `documentation/README.md` (Jump-TOC + Lane ownership + REQ backlinks + Synonym glossary + Reading order + Related).
- No extra subdirectories under `sdd/spec/`, `documentation/lanes/`, or `documentation/decisions/`.

The enforcement check (one walk, one rule) lives in `doc-enforce-lanes` § Layout conformance.

**Review state ownership.** The nested live escalation queue is `spec/.review-queue.md`, replacing `.review-needed.md`, `.coverage-report.md` and `.last-clean-run.md`. User-invoked `/review` retains its existing append-only `sdd/.review-decisions.md` under both layouts; it records approved per-finding decisions for cross-run dedup, not unresolved enforcement work. Do not merge history into the live queue, delete existing decisions or introduce another ledger. `/sdd clean` audit remains in commit history (`git log --grep='\[sdd-clean\]'` plus commit bodies).

## REQ format

**Canonical shape: see [canonical exemplar](templates/req-shape-example.md).** That file is the single source of truth — a fully-rendered two-REQ example with every field, blank lines, numbered ACs, source-anchor comments, and the empty-field (`None.`) rendering. Every Active REQ in `sdd/{domain}.md` (or `sdd/spec/{domain}.md` on the nested layout) MUST copy that shape verbatim. Deviations are MEDIUM, auto-fixed by re-rendering (mechanics in `spec-enforce` § REQ rendering template).

**Hard rules (scannable mid-write — the full exemplar is in the template):**

- Heading is `### REQ-{DOMAIN}-{NNN}: {Title}` (H3, never H2).
- Field order is locked: **Intent → Applies To → Acceptance Criteria → Notes (optional) → Constraints → Priority → Dependencies → Verification → Status**. Status is the LAST field, never the first.
- **Required fields** (every REQ): Intent, Applies To, Acceptance Criteria, Constraints, Priority, Dependencies, Verification, Status. Constraints and Dependencies render the literal `None.` when empty; omitting them entirely is MEDIUM `req-missing-required-field`.
- One blank line between every `**Field:**` line. Stacking two label lines on consecutive lines collapses them on GitHub render — MEDIUM `trailing-fields-collapsed`.
- ACs are **numbered** (`1. 2. 3.`), never bulleted (`-`) — MEDIUM `ac-bullets-not-numbered`. Maximum 7 ACs per REQ.
- CON-* and REQ-* IDs inside Constraints/Dependencies render as markdown anchor links, not plain text — MEDIUM `cross-reference-not-linked`.
- Every AC describing observable behaviour ends with `<!-- @impl: <path>::<symbol> -->`. ACs asserting a concrete value use `<!-- @impl: <path>::<symbol> = <value-pattern> -->`. Validators in `spec-enforce-truth` (CQ-SOURCE) read these comments and verify symbol + value against source. AC bullets without an anchor are valid but generate `ac-missing-source-anchor` findings (MEDIUM); ACs carrying `<!-- @manual -->` are exempt. Same convention applies to ADR `Context:` blocks.
- **Test-anchor parity (gated by `enforce_tdd`).** When `enforce_tdd: true`, every AC describing observable behaviour ALSO ends with at least one test anchor `<!-- @test: <path> (<describe/it title>) -->` naming a test block that proves it (the anchors sit alongside the `@impl` anchor on the same AC line). Multiple `@test` anchors are permitted when verification spans blocks or files, and validators in `spec-enforce-truth` (CQ-TEST) verify every declared anchor resolves. An AC without a test anchor is `ac-missing-test-anchor` (MEDIUM), the test parallel of `ac-missing-source-anchor`; a test anchor whose block cannot be found is `spec-test-anchor-orphaned` (HIGH), the parallel of `spec-anchor-orphaned`. ACs carrying `<!-- @manual -->` are exempt. When `enforce_tdd: false` the project has opted out of test verification, so these are informational only (never Status-mutating, never blocking).
- **Manual-verification markers (per-AC, never REQ-level).** An AC genuinely requiring human verification ends with `<!-- @manual -->` or `<!-- @manual: <procedure> -->`; supplemental anchors still require validation. Verification uses the strict linked-method grammar in `spec-enforce` § REQ rendering template: `Automated: [suite](test-path)`, `Manual: [check](procedure-path#check)`, or both, Automated first, separated by `; `. Non-manual ACs require Automated; manual ACs require Manual; all-manual REQs use Manual. Targets must exist and actually cover the requirement; manual checks contain actions and observable pass/fail outcomes. Only projects with `enforce_tdd: false` may use the canonical `Code-only: [implementation](source-path)` method instead of fabricated automated evidence. No bare labels, unlabeled links, narrative, CI/commit/session history or invented evidence.
- **Dependencies** contains only `None.` or comma-separated Markdown links labelled with exact existing prerequisite `REQ-*`/`CON-*` IDs. Resolve each target/fragment; never put constraints, rationale, implementation paths or verification evidence here. Preserve misplaced obligations in their correct owning field or procedure rather than deleting them. Follow the canonical field validation in `spec-enforce`, not a project-specific variant.
- **Notes** is OPTIONAL — only two shapes (see `spec-enforce` § Rule B): Partial-explanation (`Status: Partial` only, ≤3 sentences) or Doc-pointer (any status, ≤2 sentences, MUST contain a markdown link to `documentation/**` or `sdd/**`). Sibling-REQ cross-references go in `Dependencies:`.
- Each REQ ends with `---` on its own line, blank lines either side.
- **Deprecated REQs are deleted, not tombstoned.** No `Replaced By:`, no `Removed In:`. Out-of-scope ideas go to `## Out of Scope` in the domain README.

## Source-anchor convention (binding, single source of truth)

The `@impl` HTML comment is the framework's anchor format for the Truth guarantee.

**Form:**

```
<!-- @impl: <path>::<symbol> -->
<!-- @impl: <path>::<symbol> = <value-pattern> -->
```

- `<path>` is a repo-relative file path (forward slashes regardless of host OS).
- `<symbol>` is the function, class, constant, route, or other named site that implements the AC. Multi-segment symbols use `.` (e.g., `ClassName.methodName`).
- `<value-pattern>` (optional) is the literal value the AC asserts (e.g., `50`, `"oauth-callback"`, `30 * 60`). For non-trivial patterns use a substring the validator can grep.

**Examples:**

```
<!-- @impl: lib/services/auth_service.dart::login -->
<!-- @impl: lib/services/activity_service.dart::_maxActivities = 50 -->
<!-- @impl: cloudflare-oauth-redirect/src/worker.js::handleCallback -->
<!-- @impl: src/middleware/admin-auth.ts::adminGate -->
```

**Detection regex:** `<!--\s*@impl:\s*([^:]+)::([^\s=]+)(?:\s*=\s*(.+?))?\s*-->`

**Validation contract (CQ-SOURCE in `spec-enforce-truth`, Pass 15 in `doc-enforce-truth`):**

1. Resolve `<symbol>` by searching `<path>` directly.
2. Symbol not resolved → HIGH `spec-anchor-orphaned` (or `doc-anchor-orphaned`).
3. If `<value-pattern>` present: grep symbol body for literal pattern. Not found → HIGH `spec-value-drift` (or `doc-value-drift`).
4. For every resolved body verify ownership and check for contradictions, not matching words. Apply CQ-SOURCE or Pass 15 severity, including MEDIUM for an unrelated symbol.

**Drift behaviour:** symbol renames or deletions break the anchor and require locator review. A rename alone does not change the contract. Line moves within a file do NOT break the anchor.

**This validation runs ALWAYS** — both `enforce_tdd: true` and `enforce_tdd: false`, both Greenfield and Import Mode, both inside and outside SDD transition. `enforce_tdd` gates only the test-anchor check (`Implemented` defaulting on test absence); it never gates source-anchor truth-check.

## Test-anchor convention (parity with source anchors, gated by `enforce_tdd`)

The `@test` HTML comment is the test parallel of `@impl`: it ties each AC to the specific test block that proves it, so coverage is checked AC-by-AC rather than only "some test names the REQ ID" (REQ-level). It is enforced when `enforce_tdd: true`; a project that opts out of automated testing (`enforce_tdd: false`) is exempt, exactly as the REQ-level test pass is.

**Form:**

```
<!-- @test: <path> (<describe/it title>) -->
```

- `<path>` is a repo-relative test-file path (forward slashes) matched by `test_globs`.
- `<describe/it title>` is the title of a `describe`/`test`/`it` block that exercises the AC, copied verbatim (it may itself contain parentheses). Every anchor sits ALONGSIDE the AC's `@impl` anchor on the same AC line. An AC carries **at least one** `@test` anchor; multiple anchors are valid when distinct behavioral blocks jointly verify the same AC. Each declared anchor is independent evidence and must resolve.

**Examples:**

```
<!-- @test: src/__tests__/lib/auth.test.ts (login describe) -->
<!-- @test: packages/node-agent/internal/agent/config_test.go (TestLoadConfigBackfillsDashboardToken) -->
```

**Detection regex:** `<!--\s*@test:\s*(\S+?)\s*\((.*?)\)\s*-->` with global matching — capture groups `<path>`, `<block-title>`. The comment-bounded non-greedy title preserves nested parentheses while allowing adjacent anchors. The executable parser is `spec-enforce-truth/references/parse-test-anchors.mjs`.

**Validation contract (CQ-TEST in `spec-enforce-truth`), gated by `enforce_tdd: true`:**

1. Every declared `<path>` must be a `test_globs` file that exists. Missing → HIGH `spec-test-anchor-orphaned`.
2. Every declared `<block-title>` must appear in its `<path>` as a `describe`/`test`/`it` block title (substring of a block-name line; not a comment or fixture path). Not found → HIGH `spec-test-anchor-orphaned` (the test parallel of `spec-anchor-orphaned`).
3. An AC describing observable behaviour with NO `@test` anchor → MEDIUM `ac-missing-test-anchor` (the parallel of `ac-missing-source-anchor`). ACs carrying `<!-- @manual -->` are exempt.

**Gating:** when `enforce_tdd: false`, all three are informational only — written to the `## Coverage gaps` section of the layout-resolved triage file, never Status-mutating, never blocking — mirroring the REQ-level CQ-TEST false-branch. `@impl` / CQ-SOURCE is NEVER gated this way: tests are opt-out-able, source truth is not.

## Manual-verification convention (@manual, per-AC)

**Form:**

```
<!-- @manual -->
<!-- @manual: <procedure> -->
```

- The marker sits at the end of the AC bullet, in place of the anchors. Bare form for ACs with no bespoke guidance — never pad it with filler prose ("verify every acceptance criterion" is not a procedure). The `<procedure>` payload carries dedicated manual-verification steps when they exist.
- **Detection regex:** `<!--\s*@manual(?::\s*(.+?))?\s*-->`
- Granularity is strictly per-AC; there is no REQ-level exemption or required Notes pointer. `grep -rn '@manual' sdd/` inventories manual ACs. Their Verification field links the actual named procedure; it does not claim that procedure passed or replace the AC's acceptance conditions.
- Anchors present on a `@manual` AC are still validated as supplemental evidence; the marker lifts the anchor *requirement*, never the truth of what is written. A manual method may be replaced when equivalent automated behavioural coverage is independently established; replacement is not required for `Implemented`. Adding `@manual` merely to dodge a failing anchor check is `finding-downgraded-to-skip` (HIGH).
- Verification follows the canonical linked-method grammar above and in `spec-enforce`. Mixed automated/manual ACs name both methods. Supplemental automated evidence on all-manual ACs does not remove their Manual method. `Unspecified.` is permitted only for non-Implemented requirements with a concrete live verification-gap finding; never substitute a fabricated link or manual marker. Method/marker disagreement is MEDIUM `verification-field-marker-drift`; links and formatting alone never justify Status promotion.

## Status semantics

| Status | Meaning |
|---|---|
| `Proposed` | Being drafted, not yet committed to spec |
| `Planned` | Committed to spec, not yet built |
| `Partial` | Some behaviour is unmet or required coverage for non-manual ACs is missing |
| `Implemented` | Built; ACs are verified through legitimate automated and/or manual methods |

**One word, no prose.** No commit SHAs, no file paths, no "Partial — missing X, Y, Z". Use the optional `Notes:` field (≤3 sentences) for Partial only. Use `pending.md` for implementation tracking.

Legitimate manual verification supports `Implemented`, even with TDD enabled. Manual ACs need no automated replacement or project-wide TDD opt-out. Mixed REQs retain required automation for non-manual ACs; markers/procedures alone do not prove execution, and a verification-format defect alone does not prove missing implementation.

**Default Status when source exists but required non-manual test coverage is absent:**
- `enforce_tdd: true` → `Partial`.
- `enforce_tdd: false` → `Implemented` (opted out of test-based verification; demoting every REQ would falsely brand the spec incomplete). Each `sdd/{domain}.md` file (per domain, not `sdd/README.md`) appends `_Verification: code-only (no automated coverage)._` at the bottom when this branch fires.

**Removed and never-built REQs.** When a REQ stops being the contract — feature removed, replaced, scope dropped — delete it from `sdd/{domain}.md`. Do not tombstone with `Status: Deprecated`. Never-built ideas go to `## Out of Scope`.

## What is NOT a requirement

- **Bugs** → GitHub issues. The spec describes target state; bugs are the delta.
- **TODOs / known gaps** → `pending.md`. Status: Partial flags incompleteness; prose detail there.
- **Spec churn / "we tried X then Y"** → git history. No strikethrough or "Superseded:" annotations.
- **Build environment quirks** → `documentation/[lanes/]troubleshooting.md` (flat or nested layout).
- **Out-of-scope ideas** → `## Out of Scope` section in the relevant README.
