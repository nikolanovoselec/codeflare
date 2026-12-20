---
name: review-scope
description: "Resolve the Pi review scope for PR boundaries, /review and /sdd clean."
version: 2.0.0
disable-model-invocation: true
---

# Pi Review Scope

Resolve one scope before any reviewer or enforcement pass starts. Start the report body with scope, work set and exact Git range, after the `REVIEW_RESULT` header when required.

<!-- review-scope-contract -->
| Input | Resolved scope | Work set |
|---|---|---|
| PR plan with `review_range=<base>..<head>` | `diff` | Changed hunks plus direct invalidations in the exact two-dot range |
| PR plan for full protected-base PR | `diff` | Changed hunks plus direct invalidations from merge base through PR head |
| `/review --diff` | `diff` | Changed hunks plus direct invalidations in the command's PR-base diff |
| `/review --all` | `all` | Whole requested repository |
| `/sdd clean --diff` or `--scope=diff` | `diff` | Changed hunks plus direct invalidations in the command's diff |
| `/sdd clean --all` or `--scope=all` | `all` | Whole SDD and documentation corpus |

The extension-level contract is `{ mode, workSet }`, where `workSet` is `changed-hunks-and-direct-invalidations` for `diff` and `whole-requested-tree` for `all`.

## Finding threshold for reviewers

Reviewer feedback is not a requirement. Cite the approved behavior or existing invariant, supported action, expected result and concrete consequence. Separate the defect from the smallest fix. Flag superseded guidance as stale, not as a reason to restore old behavior. Always report credible security, data-loss and regression risks; state uncertainty.

For a diff, identify what the changed hunk breaks or leaves unverified. Nearby unchanged text is context, not a fresh review target.

- **Code:** Check related tests before claiming a gap. Name the wrong result that would still pass. Do not require every scenario to repeat the same assertion.
- **Specs:** Identify the lost obligation, ambiguity or broken verification link. Different phrasing or grouping alone is not a defect. Cite any binding rule that actually fails.
- **Docs:** Show which step misleads the reader or cannot be verified. An example with no way to identify the expected result is actionable; an equivalent rewrite is not.

Keep mandatory checks and severity rules. Do not invent edge cases or limits, or treat preferences as release gates.

## Build the lane packet once

For `diff`, validate the range and obtain the lane-owned file list and hunks in one call:

```bash
node ~/.pi/agent/skills/review-scope/scripts/build-review-packet.mjs --with-evidence \
  --repo <absolute-root> --scope diff --range <base>..<head> --lane <code-reviewer|spec-reviewer|doc-updater>
```

For `all`, omit `--range` and pass `--scope all`. The packet contains:

- `files`: lane-owned changed files (`diff`) or tracked lane files (`all`);
- `patch`: lane-owned changed hunks for `diff`, empty for `all`;
- `changedInputs`: cross-lane inputs as `{ path, hunks }`, where each hunk carries exact old/new line ranges;
- `evidence`: the resolved lookups your checklist would otherwise order one turn at a time — index presence and layout, the index-versus-tree join in `indexIntegrity`, anchor and documented-reference resolution, call sites, the decision ledger, and for a documentation lane the pages citing each changed file together with that file's own `patch`. Treat it as authoritative: a NON-ZERO `checked` with an empty `unresolved` is that check performed, not skipped; `checked: 0` or a null field is unknown, never a pass, and a row carrying a `patch` is the change itself, so do not run `git diff` for it. A resolution discharges only what its field NAMES — an anchor row proves the symbol exists and, where a value pattern was given, that the value is present. It never reads the body against the claim, so CQ-SOURCE step 4 and Pass 15 step 4 are still yours, from the patch and locations already in hand: that is the one check being handed an answer does not perform. `evidence.config` is the recorded configuration: a rule that defers to a disposition there is settled by it, so check it before raising a finding the project has already dispositioned. Gather yourself only where a field is null or absent, or a row says `patchOmitted` or `patchTruncated`;
- the normalized scope, work set, lane, and ancestry-validated range.

`--with-evidence` is part of the invocation, not an option to weigh. Without it the resolved answers are absent and every one of them costs a turn that re-sends the whole prompt.

Build and consume the packet in the same tool call. With `ctx_execute`, execute the seeded script inside the processing program and parse its stdout in memory. Without context-mode, the reviewer guard roots Bash in the caller-supplied repository before the command pipes the same CLI stdout into the equivalent Bash/Node processing program. Never persist the packet, return a packet path, or rebuild it in a later call. Both transports consume the same JSON contract and must emit identical scoped evidence.

A changed input path alone does not invalidate every anchor in that file. Resolve the anchored implementation symbol or named test block and pass its old/new line range to the packet module's exported `changedInputIntersects(input, range)` predicate; follow it only when that predicate returns true. Added or removed files use their non-zero side. Commands inspect the complete scoped packet internally and emit compact manifest failures and candidate snippets, not successful manifests or raw packet JSON.

## `scope=diff` execution

Use gather-then-reason evidence processing instead of alternating one read or search with one reasoning turn:

1. Build and parse the lane packet exactly once inside the first processing call. `ctx_execute` and Bash invoke the same seeded CLI and apply the same hunk-intersection rule; context-mode changes transport only. Every canonical policy is already embedded, so no policy retrieval call is needed.
2. Derive the pending manifest and direct-impact candidates in that same evidence wave. Emit compact counts, failures, and snippets for every lane hunk and only anchor targets intersecting `changedInputs[].hunks`; do not emit raw packet JSON.
3. If the returned evidence exposes candidates that genuinely need more context, collect every unresolved candidate in one focused wave, batching independent lookups together. Never re-query policy text, packet sections, or evidence already retrieved. This cadence is not a turn limit: continue only when a named candidate still lacks concrete evidence, and state what evidence is missing before the next call.
4. Never use `ctx_batch`, `ctx_search`, `query_scope=global`, or marker-only commands to store and retrieve reviewer evidence. They duplicate prior output and can return incomplete search windows instead of the exact packet.
5. Inspect lane-owned hunks first. Follow a changed caller, contract, test, REQ anchor, or owner document only when its resolved symbol/block overlaps a changed-input hunk or a concrete lane candidate identifies the dependency. File-path equality alone is not direct invalidation.
6. Read a whole file only after a hunk or direct invalidation identifies a candidate that cannot be verified from focused context. Treat generated seed files as derived output: review their canonical preseed source and use one deterministic source-to-seed identity check instead of searching generated lines repeatedly.
7. Finalize every manifest row and give each candidate one direct-impact disposition. Do not recursively explore unrelated callers or graph communities.
8. Stop when every lane-owned hunk, manifest row, and direct candidate has one disposition. Do not report unchanged baseline debt.

Code review does not re-review SDD or documentation prose. Spec and documentation reviewers may use `changedInputs` only to verify anchors or owned contract impact.

## `scope=all` execution

Walk every packet file in the requested corpus and execute every applicable enforcement row. A zero-finding result means the entire declared tree was inspected. Process each packet file once, never re-read completed evidence, and use direct execution to emit compact counts and failures rather than full-file output.

Scope controls breadth only. It does not change severity, evidence, truth, or report-only restrictions. Never impose token, turn, tool, or concurrency limits as a substitute for scope.
