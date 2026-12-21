---
name: git-review-pipeline
description: "Run an authorized SDD review round with exact-head CI when required."
version: 2.0.0
---

# SDD Review Pipeline

Use this skill for a hook-emitted automatic delivery plan or after the user selects `Launch review` from a non-delivery marker-miss question.

## Eligibility and consent

Advanced SDD projects are eligible when the active normal checkout exactly matches an open PR targeting `main`, `master`, or `develop`. SessionStart, clone, switch, branch checkout, PR checkout, pull, checked-out-branch push, checked-out-branch PR creation, and checked-out-branch PR reopen may expose that identity.

A valid user-scoped marker stays silent. Successful checked-out-branch push, PR creation, and PR reopen automatically emit one plan, with CI included only when required. Other misses offer exactly `Mark review complete` and `Launch review`; never choose for the user. Cancellation writes nothing.

Fetch, inspection, local mutation, merge, detached or path checkout, tag, unrelated-ref push, failed commands, child sessions, GitHub failure, and unsynchronized heads remain inert.

## Fresh plan and headless transport

Every automatic or selected launch uses current GitHub and repository facts. A retained same-PR ancestor selects an incremental range; otherwise the planner uses the full protected-base diff. Prior lane output, CI evidence, and consent are discarded after interruption.

Run every emitted `run-review-lane.sh` Bash command unchanged and in the background. Issue all required lane calls together. Each command carries its validated `--range` or `--base`, PR number, and deterministic `/tmp/codeflare-pr-...` output. The runner trusts caller scope and never reads review state.

When the directive includes CI, launch its exact background `ci-monitor` Agent immediately after reviewer calls. Do not wait first. End the turn after the final launch. Never poll or duplicate in-flight work.

Immediately implement and test ready, authorized tasks in isolation while review or CI runs. Keep the reviewed checkout clean through triage and acknowledgement. Use a detached worktree for the reviewed repository, not a new delivery branch. Never wait for a clean round to start user work.

## Joint triage and Remediation

Wait for every required headless lane and required exact-head CI result. Publish one tool-free canonical table after terminal evidence:

| FINDING | VALIDITY | PROPOSED FIX | PROPORTIONALITY | MINIMAL DECISION |
|---|---|---|---|---|

CI failure or timeout requires FINDING `Exact-head CI` and PROPOSED FIX `CI_RESULT failure` or `CI_RESULT timeout`. A clean successful round may keep the table empty.

Use the cheapest independent check of evidence, scope, and impact. Judge validity separately from usefulness: accept the smallest material correction and defer valid low-impact findings when another review cycle costs more than the fix delivers. Briefly explain the decision. A severity label or blocked verdict is not proof. If a material risk remains unverified, report the gap without publishing the final triage table. Start that reply with "Review evidence gap:" followed by the missing evidence.

Make no mutation in the triage turn. The Stop hook inspects only transcript bytes after the current SessionStart offset, revalidates the exact identity, writes completion, and emits the separate Remediation reminder.

In Remediation, stop if the checkout no longer matches the reviewed PR head branch and commit. Check the live task list and user instructions. Root alone integrates authorized additions and accepted review fixes, verifies the complete batch, commits and pushes once on that branch without renewed consent. Never push fixes first. With no fixes, ship authorized additions alone. With neither, do nothing. Respect user holds or separation. For `feature` → `develop`, push to `feature`; for `develop` → `main`, push to `develop`. Never create a separate branch or PR, merge or make an empty commit.

Stopped or failed work advances the ephemeral offset and emits no missing-work directive. Reload clears active coordination. The next delivery emits a fresh plan; the next non-delivery exposure asks again and replans. Never read, write, migrate, or delete legacy `.git/sdd-review-*` state.

## Branch protection

After a feature lands, continue release fixes on the active promotion head, not a new feature branch. Protect `main` with PR and required-CI checks. Ask before changing repository protection.
