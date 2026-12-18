## Phase 3: REQ behavioral verification (parallel `subagent` calls - only when --deep)

Skip this entire phase when `$DEEP` is `false`. Phase 4 glob-discovers report files and runs correctly with zero Phase 3 outputs.

When `$DEEP` is `true`, this phase spawns ceil(N/15) parallel `deep-reviewer` subagents that read every in-scope REQ + its impl + its tests and emit per-AC verdicts. Findings flow into the same canonical/triage pipeline as Phase 2 findings via Phase 4.

### Step 3a - build the REQ batch list (main session)

In one read-only processing call, the root builds the `spec-reviewer` packet through the canonical CLI with `--with-evidence`, the resolved scope and exact range. Consume it in memory; emit only REQ/batch metadata, never packet JSON or source bodies. This is scope plumbing, not root-owned behavioral analysis.

- Read the existing `sdd/spec/` layout when present, otherwise flat `sdd/`; no SDD means zero REQs.
- Select `Implemented` REQs. In `all`, include the requested corpus. In `diff`, include changed REQ blocks and unchanged REQs whose resolved implementation/test blocks intersect changed-input hunks; use `changedInputIntersects`, not file-path equality. Resolve missing evidence rather than interpreting it as no impact.
- Apply the scope hint within that work set using REQ and implementation/test context; never widen an empty match back to the whole corpus.
- Sort by primary implementation path, then REQ ID, and partition into JSON arrays of at most 15 IDs. Root writes only these metadata arrays to `$REVIEW_DIR/.deep/batch-[BATCH_ID]` and their filenames to `.deep/index.txt`.
- Set `REQ_COUNT` from the selected array length and `BATCH_COUNT` from the actual nonempty batches. Do not count an empty newline as one REQ.

If `REQ_COUNT` is 0, write `$REVIEW_DIR/07-req-verify-00.md` with a one-line `# REQ Behavioral Verification - SKIPPED (no Implemented REQs in scope)` header and proceed to Phase 4. Spawn no subagents.

### Step 3b - print the dispatch plan

```
Phase 3 (deep): $REQ_COUNT Implemented REQs in scope, dispatching $BATCH_COUNT batches.
  Batch size: up to 15 REQs each.
  Locality: REQs grouped by primary impl file before chunking.
```

### Step 3c - launch deep-reviewer subagents

Launch all `$BATCH_COUNT` public `subagent` calls with `subagent_type: deep-reviewer` and `run_in_background: true`, without inherited context. Do not impose an artificial concurrency, turn, token, or tool cap. Each subagent gets its batch identifier and the REQ-list path.

Each prompt:

```
You are deep-reviewer batch [BATCH_ID] of [BATCH_COUNT] for /review run [REVIEW_DIR].

review_mode=report-only
Project root: [PROJECT_ROOT]
repo=[PROJECT_ROOT]
Report path for the root: [REVIEW_DIR]/07-req-verify-[BATCH_ID].md
Scope:        [SCOPE]   (diff -> exact RANGE in .scope.txt)
Scope hint:   [SCOPE_HINT or "(none)"]
Scope contract: read [REVIEW_DIR]/.scope.txt; packet lane is spec-reviewer.

REQ list for your batch: [REVIEW_DIR]/.deep/batch-[BATCH_ID]
Consume any inlined packet once; if needed and absent, build one evidence-enabled
spec-reviewer packet and consume it in memory. Verify only your listed REQs and
their in-scope hunks/direct anchor invalidations; never use a persisted packet. Read a whole implementation/test file only when a concrete
AC candidate cannot be verified from focused context. Give each AC candidate one
direct-impact pass, then report or dismiss it. Return the complete report to the root; write no file.

Map each requirement to implementation evidence using focused source searches. Use graphify_path only when Graphify was explicitly requested. A missing path does not prove a missing implementation.

Severity rubric: CRITICAL for security/auth/billing/data-loss AC mismatches,
HIGH for behavioral mismatches in general, MEDIUM for unclear verdicts, LOW
reserved for cosmetic drift.

Hard rules: one finding per mismatch/unclear AC (not per REQ); every finding
carries a file:line evidence anchor; the "Verified Clean" section listing
fully-matching REQs is MANDATORY; write no file.
```

### Step 3d - wait + persist outputs

After all subagents return, the root writes each complete response to `$REVIEW_DIR/07-req-verify-[BATCH_ID].md`. If any batch returned no report, log it to `$REVIEW_DIR/.deep/failures.txt` and continue - the downstream pipeline tolerates partial coverage and notes the gap.

Read NOTHING from the batch files in the main session. Phase 4 does the consolidated read. Proceed to Phase 4.
