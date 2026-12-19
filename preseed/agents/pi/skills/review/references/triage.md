## Phase 8: Interactive triage (interactive root-owned phase)

This is the interactive root-owned phase. Phases 7, 9, and 10 are also root-owned for external verification and persisted mutations. Read the appropriate input file:
- If Phase 7 ran (and was not skipped): `$REVIEW_DIR/11-llm-verified.md`
- Otherwise: `$REVIEW_DIR/10-real-findings.md`

Read specifically the `## Real Findings` and `## Tech-Debt Surfaced` sections.

For findings whose raw IDs include a DEEP-* entry, show the `suggested_fix_type` field (`spec`, `code`, `test`, or `unclear`) alongside the canonical ID so the user sees which lane the finding implies. The triage lanes (Fix / Record as AD / Tech Debt / Defer / Ignore) are unchanged - `suggested_fix_type` is informational, not prescriptive.

For material findings, explain the concrete condition, wrong result and consequence if left unfixed in plain language. State evidenced workload/concurrency assumptions when relevant; do not invent scale requirements or add filler to clean reports. Preserve finding IDs, evidence, approval choices and the existing boundary triage format.

### Pre-triage summary

Before per-finding questions, present a triage summary: counts by severity (Real Findings + Tech-Debt-Surfaced), top modules/directories affected, top repeated categories, and the Cycle Health line (cycle N, surviving CRITICAL/HIGH/MEDIUM count).

Then ask one setup question (present these as the choices and wait):
- **Triage all severities** - walk through every finding interactively
- **CRITICAL/HIGH only** - triage CRITICAL and HIGH interactively; auto-defer MEDIUM and LOW
- **CRITICAL/HIGH interactive, batch MEDIUM/LOW by module** - triage top severities individually, group lower severities by module

### Triage options

For each finding or batch, present these options and wait for the user's choice:

**For CRITICAL findings and security/correctness defects:**
- **Fix** - include in the implementation plan (Phase 11)
- **Technical debt** - add to the GitHub issue with the `technical-debt` label
- **Defer** - needs more investigation; carry forward to next review
- **Ignore** - requires an explicit reason

**For all other findings (including Tech-Debt-Surfaced):**
- **Fix** - include in the implementation plan (Phase 11)
- **Record as AD** - record as an architecture decision in documentation/decisions/README.md that justifies this pattern going forward (only valid for intentional tradeoffs, not bugs or security issues)
- **Technical debt** - add to the GitHub issue with the `technical-debt` label
- **Defer** - needs more investigation; carry forward to next review
- **Ignore** - dismiss as false positive or acceptable

**For cluster findings (CF-NNN-cluster):** the default options are presented for the cluster as a whole; the decision applies to ALL locations. Add a **Split** option that breaks the cluster into individual findings for per-location decisions.

### Optional technical-debt context

When technical debt has an accepted operating limit or revisit condition, retain it from existing evidence or the user's triage answer as **Accepted limit** and **Revisit trigger**. These are optional metadata, not additional triage decisions. Omit irrelevant fields; write `Unknown` for an applicable field whose value is not established. Never invent thresholds, dates, approval or operating assumptions, and do not add a question solely to populate these fields.

Carry applicable values through the existing cycle report, technical-debt history entry and approved GitHub issue. Do not generalize a member-specific limit across a cluster. Older entries remain valid without backfilling. This metadata neither waives security/correctness requirements nor changes severity, scope or permission to create issues; Q1 re-evaluation still requires concrete evidence that a recorded trigger is met; it introduces no separate ledger or mandatory comment convention.

### Batching rules

- **CRITICAL**: ask individually unless exact duplicates
- **HIGH**: batch by root cause or module
- **MEDIUM/LOW**: batch aggressively by module or remediation pattern
- Cluster findings (Q3 output): ask once per cluster
- Never ask one question per LOW finding unless it is uniquely important
- Example: "5 dead-code findings in src/lib/legacy/" -> a single question
- For batched questions, include a **Split** option so the user can break the batch and decide per-finding
- Show: canonical ID, severity, location, description, suggestion, suggested_fix_type (if a DEEP-* raw ID is present), and the external verdict (if Phase 7 ran)

### Question format

```
[SEVERITY] CF-NNN: Finding Title
Location: path/to/file.ts:123
Category: Missing input validation
Confidence: high
Description: The route handler accepts user input without sanitization...
Suggestion: Add zod schema validation at the route boundary
Suggested fix type: code   [only when raw IDs include a DEEP-* entry]
[External verdict: Confirmed by openai and gemini - both suggest zod schema]  [only when Phase 7 ran]
```

After all triage questions are answered, collect the decisions into a strict JSON mapping and proceed to Phase 9:

```json
{"CF-001": "fix", "CF-002": "ad", "CF-003": "debt", "CF-004": "defer", "CF-005": "ignore"}
```

For cluster findings whose decision is NOT Split, the cluster ID maps to a single decision; Phase 9 expands it to one entry per location when writing `sdd/.review-decisions.md`. Retain this EXACT JSON string for the root-owned Phase 9.

## Phase 9: Save triage results + append to .review-decisions (root session)

The root session writes the consolidated triage results and appends per-finding triage history. No subagent owns this mutation.

Root-session procedure:

```
You are saving triage results from a codebase review AND updating the persistent
triage history file used by future Reality Filter runs.

Triage decisions (JSON): [DECISIONS_JSON]

## Step 1: Write the cycle's triage report
Read [REVIEW_DIR]/11-llm-verified.md if it exists, else [REVIEW_DIR]/10-real-findings.md,
to get full finding details.
Write [REVIEW_DIR]/12-triage-results.md with findings sorted into sections by triage
decision. For cluster findings, expand to per-location triage entries.

Format:

# Triage Results
**Run:** [REVIEW_DIR]
**Cycle:** N
**Review mode:** static analysis only

## Fix (X findings)
### CF-NNN: [SEVERITY] Finding Title
- **Raw IDs:** SEC-003, QUAL-014
- **Location:** path/to/file.ts:123
- **Category:** Missing input validation
- **Confidence:** high
- **Description:** What the issue is
- **Suggestion:** How to fix it
- **Source agents:** security-reviewer, code-reviewer
- **External verdict:** [if Phase 7 ran]
- **Suggested fix type:** [only when raw IDs include a DEEP-* entry: spec | code | test | unclear]

## Record as AD (X findings)
### CF-NNN: [SEVERITY] Finding Title - AD
- **Location:** path/to/file.ts:456
- **Pattern:** The pattern being justified
- **Rationale:** Why this is an intentional architecture decision
- **AD entry:**
  #### AD: [Title]
  - **Status:** Accepted
  - **Context:** [why this decision was made]
  - **Decision:** [what was decided]
  - **Consequences:** [tradeoffs accepted]

## Technical Debt (X findings)
### CF-NNN: [SEVERITY] Finding Title - TECH DEBT
- **Location:** path/to/file.ts:789
- **Category:** e.g., "Dead code"
- **Description:** What the issue is
- **Suggestion:** How to fix it
- **Debt entry:**
  #### TD: [Title]
  - **Severity:** [severity]
  - **Area:** [module/component]
  - **Why deferred:** [reason]
  - **Accepted limit:** [when applicable: established limit/assumption, otherwise Unknown]
  - **Revisit trigger:** [when applicable: established condition for reassessment, otherwise Unknown]
  - **Suggested remediation:** [approach]

## Deferred (X findings)
### CF-NNN: [SEVERITY] Finding Title - DEFERRED
- **Location:** path/to/file.ts:345
- **Reason:** Needs further investigation

## Ignored (X findings)
### CF-NNN: [SEVERITY] Finding Title - IGNORED
- **Location:** path/to/file.ts:012
- **Reason:** [reason provided by user]

## Step 2: Append to sdd/.review-decisions.md
Read [PROJECT_ROOT]/sdd/.review-decisions.md if it exists. If it does not exist,
create it with this header:

# Review Decisions

Cumulative per-finding triage history. Each entry records a Defer/Ignore/Tech-Debt
decision from a /review cycle. Used by /review Phase 6 Reality Filter Q1
(repeat-offender check) on subsequent runs.

This file is NOT a substitute for ADRs. ADRs document permanent design choices
(documentation/decisions/README.md); entries here document per-cycle triage calls
that may evolve. When an entry's reasoning proves durable across multiple cycles,
the user may promote it to an ADR manually.

Last cycle: 0 (initial)

---

For each Defer / Ignore / Tech-Debt decision in the triage JSON (NOT Fix or AD),
append a section like:

## Cycle N - YYYY-MM-DD

### CF-NNN at path/to/file.ts:123 (Category)
- **Decision:** Defer
- **Reason:** <user-provided reason from triage>
- **Suggested action:** <suggestion from finding>
- **Sunset hint:** If 3 cycles in a row see this same decision, consider promoting to ADR.

For Technical Debt decisions only, preserve applicable **Accepted limit** and
**Revisit trigger** values from the debt entry in this history entry, including
`Unknown`. Omit irrelevant fields and do not add them to Defer/Ignore entries.

For cluster findings (CF-NNN-cluster) whose decision was NOT Split: expand to one
entry per location in the cluster. Each entry shares the same Reason. This makes
Q1's per-location lookup trivial in cycle N+1.

For Fix and AD decisions: do NOT write entries here. Fix decisions are resolved when
the implementation lands; AD decisions are recorded in
documentation/decisions/README.md by Phase 10.

If the same (file:line, Category) tuple already has an entry from a prior cycle,
APPEND a new entry rather than overwriting - the file is a log, not a snapshot.
Future Q1 lookups read the most recent matching entry.

## Step 3: Update the cycle counter
Update the file's "Last cycle: N" line near the top to the cycle number used in this
run's 10-real-findings.md (and 11-llm-verified.md if Phase 7 ran) header - i.e. one
greater than the value the file showed before this run. Append the run date as
"Last cycle: M (YYYY-MM-DD)". The next /review invocation reads this M, treats its
run as M+1, and the cycle counter advances monotonically.
```

## Phase 10: Update architecture decisions + create tech-debt issues (root session)

The root session updates `documentation/decisions/README.md` with approved AD entries and creates approved GitHub issues for tech debt. No subagent edits documentation or issue state.

Root-session procedure:

```
You are updating architecture decisions and creating GitHub issues from a codebase review.

1. Read [REVIEW_DIR]/12-triage-results.md - specifically the "Record as AD" and
   "Technical Debt" sections. If both are empty (0 findings each), write
   "No updates needed" and stop.

2. For each "Record as AD" entry:
   - Read documentation/decisions/README.md
   - Search existing Architecture Decisions for an equivalent entry by title or pattern
   - If found, update the existing entry using the Edit tool
   - If not found, append a new AD subsection at the end of the Decisions section
     with the next available AD number

3. For each "Technical Debt" entry:
   - Create a GitHub issue using:
     gh issue create --label "technical-debt" --title "TD: [title]" --body "[description + remediation + applicable accepted limit and revisit trigger]"
   - Preserve applicable debt metadata from the cycle report verbatim, including `Unknown`; do not infer new limits or triggers.
   - Do NOT write tech debt to any documentation file

IMPORTANT: Read documentation/decisions/README.md fully before editing. Use the Edit
tool for AD insertions.
```

## Phase 11: Enter plan mode (main session)

After the root completes Phase 10:

1. Read ONLY the `## Fix` section from `$REVIEW_DIR/12-triage-results.md`.
2. If there are zero Fix findings, report "No fixes requested - review complete" and stop.
3. Load `planning`, follow the active plan-mode contract if any, and present a written plan for explicit approval - do NOT edit any source, test, or config file before the user approves the plan.
4. The plan organizes the Fix findings by:
   - **Priority**: security fixes first, then architecture, then code quality, then others
   - **Dependency order**: fixes that enable other fixes come first
   - Each fix as a concrete task with: canonical ID and raw IDs; file paths and line numbers; proposed changes (from agent suggestions and external fix proposals if available); severity and category
   - For findings with a DEEP-* raw ID: the suggested_fix_type (spec/code/test) routes the task to the correct lane - spec-fix tasks edit `sdd/`, code-fix tasks edit source, test-fix tasks edit `tests/`
5. Note: AD entries were written to documentation/decisions/README.md, Tech-Debt items were created as GitHub issues, and Defer/Ignore/Tech-Debt decisions were appended to sdd/.review-decisions.md by Phase 9.
