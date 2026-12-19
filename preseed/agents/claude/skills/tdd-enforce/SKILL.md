---
name: tdd-enforce
description: "Check changed tests for real behavioral coverage; guide new tests and report testing gaps."
version: 1.0.0
---

# Test Discipline Enforcement

The core rule `tdd-discipline.md` states what a real test is. This skill carries the antipattern catalogue, the positive patterns, the severity table, and the migration policy. Invoked by code-reviewer on diffs that touch any test file and by tdd-guide before authoring new tests.

## Inputs

- `diff`: git diff against base (test files only)
- `scope`: `all` | `diff`
- `enforce_tdd`: from the layout-resolved project config

## Output

Returns findings array with severity HIGH or MEDIUM per the table below. No auto-fix proposals (the root owns repairs; review agents only report).

## Antipatterns

Read the named behavior as a contract. If it broke while the rest stayed unchanged, which assertion would fail? Check all eight:

1. **Text-matching theater:** reading source, prompts, CSS or config and looking for tokens proves nothing about behavior. Exact content or structure is appropriate only for a named output contract (copy, error code, wire format, pin, migration, allowlist, generated artifact or SDD integrity); exercise its real producer or consumer.
2. **Tautology:** setup guarantees the result. Compare generated entries to an independent inventory, not the same fixture or duplicated constants.
3. **Mock-only theater:** a stub supplies the result being asserted. Mock external boundaries only. For pagination supply realistic pages to the actual parser and assert aggregate entries and final state.
4. **Call counts:** internal spy counts are not outcomes. Verify the signed URL or other actual effect. For a contractual external limit, explain why the count matters and also assert the output.
5. **Empty body:** execution without an assertion is not a test. Check the returned status and reason, including error paths.
6. **Silent skip:** `it.skip`, `xit` and `describe.skip` require an inline blocker and removal trigger.
7. **Trivial assertions:** type-check a real handler’s output, not a local literal.
8. **Misleading name:** a length check cannot prove token expiry. Require the actual rejection and reason, or the promised HTTP status. A REQ ID alone never proves its AC; apply CQ-1 in `spec-enforce-truth`.

## Patterns that produce useful tests

- Exercise real scripts/hooks with representative stdin, arguments, environment and temporary fixtures. Assert exit and observable stdout/stderr. For routes assert actual response status, headers and body. For libraries check returns or visible side effects, not private calls.
- Use production-shaped fixtures and independent expectations. Exercise agent parsers and formatters through their public contracts; evaluate prompt behavior end to end, not by regex.
- Name the specific defect each case would catch. Split unrelated claims.

## Severity application

`code-reviewer` flags (severity aligned with `tdd-discipline.md` core):

**HIGH** (real coverage gap):
- Non-contractual file text matching (antipattern 1)
- Assertions whose values are destructured from local literal fixtures (antipattern 2)
- Test bodies with no `expect`/`assert` call (antipattern 5)

**MEDIUM** (test-quality smell, weaker coverage):
- `expect(spy).toHaveBeenCalledTimes(N)` without paired output assertion (antipattern 4)
- `it.skip` / `xit` / `describe.skip` without a justification comment (antipattern 6)
- Test name lies about what's asserted (antipattern 8) - pairs with `spec-enforce-truth` CQ-1 (`req-test-name-only-match`) at the same severity

Mock-only theater (antipattern 3), trivial assertions (antipattern 7) are flagged at MEDIUM when uncertain whether the mock surface is truly external. Reviewer judgment.

Mode-dependent action mirrors the spec-discipline mode table (interactive/auto/unleashed).

## enforce_tdd interaction

The only user-controlled lever is `enforce_tdd: true | false` in the layout-resolved config file (`sdd/spec/config.yml` nested or `sdd/config.yml` flat). With `enforce_tdd: true` (default), code-reviewer flags antipatterns at the severities above and `spec-enforce-truth` auto-demotes Implemented REQs without test coverage. With `enforce_tdd: false`, reviewers return coverage gaps for the root to record in the layout-resolved triage file (`sdd/spec/.review-queue.md` nested or `sdd/.review-needed.md` flat legacy) under `## Coverage gaps` without modifying the spec - project-level opt-out only, intended for domains that genuinely don't admit automated testing (pure visual design systems, etc.).

There is **no per-test opt-out**. Inline comment shortcuts like `// tdd-allow:` are explicitly NOT supported, by design. Per-test opt-outs are agent-writable bypasses - they degrade into "every test the agent doesn't want to fix" markers and defeat the rule. Replace useless checks with meaningful coverage; never delete required coverage.

## Migration policy

Migrate legacy tests as surrounding production code changes, never speculatively. Reviewers report only.

When authoring changes in a file with antipattern tests, fix the tests in the same commit. Don't ship new code under coverage that doesn't actually cover anything.

## Binding invocation rules

- **code-reviewer** invokes this skill as a first action when any test file appears in the diff. The skill's antipattern catalogue executes against the touched files; findings flow into the agent's report.
- **tdd-guide** invokes this skill before authoring new tests; the antipatterns inform what *not* to produce and the positive-patterns section informs what to produce.

Skipping invocation when a test file is in the diff is itself a code-reviewer HIGH finding `tdd-enforce-skill-not-invoked`.
