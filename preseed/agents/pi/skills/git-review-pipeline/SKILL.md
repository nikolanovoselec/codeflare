---
name: git-review-pipeline
description: "Run an authorized Pi SDD review round with exact-head CI when required."
version: 4.0.0
disable-model-invocation: true
---

# Git Review Pipeline in Pi

Use this skill for an extension-emitted automatic delivery plan or after an explicit or timed-out `Launch review` selection from a non-delivery marker-miss dialog.

## Eligibility and consent

Advanced SDD projects are eligible when the active normal checkout exactly matches an open PR targeting `main`, `master`, or `develop`. Startup, resume, clone, switch, branch checkout, PR checkout, pull, checked-out-branch push, checked-out-branch PR creation, and checked-out-branch PR reopen may expose that identity.

A valid user-scoped exact-head marker stays silent. Successful checked-out-branch push, PR creation, and PR reopen automatically emit one plan with CI when required. A pinned push also needs authoritative PR host, base repository, and head destination verification (REQ-AGENT-036 AC7). Ordinary misses offer `Mark review complete` and `Launch review`; matching blocked delivery offers only `Launch review`. If only destination attribution is lost, pinned recovery can proceed as ordinary Review on the same verified PR and checkout, without recovered CI (REQ-AGENT-171 AC4). Only a genuine Pi Web deadline defaults to `Launch review`. Reverify the exact PR and checkout. Never infer completion. Cancel, abort and errors are not answers.

For a stuck review, first use any available retained lane replacement. If the launcher failed or a settled failed round cannot resume, verify the original delivery or reviewed promotion, open PR, host, repository, base, matching push destination, clean checkout and exact remote head. Rule out an active worker, prior recovery, user stop, completion and any pending review, CI, consent, triage or Remediation on any head. If clear, use `pr-workflow` preflight and push one empty recovery commit on the same PR branch. End immediately. Never force, repeat, change the acknowledged range or substitute manual review.

Fetch, inspection, local mutation, merge, detached or path checkout, tag, unrelated-ref push, failed commands, child sessions, GitHub lookup failure, and unsynchronized heads remain inert.

## Fresh plan

Each automatic or accepted launch starts from current facts. The newest retained marker for the same host, repository, PR, branch, and base sets the range only when its head is an ancestor of the live head. Otherwise review the full PR against the protected base. Do not reuse reviewer results, CI evidence, or a previous launch choice.

Call every listed reviewer together through public `subagent` with `run_in_background: true` and `inherit_context: false`. Preserve `scope=diff`, the exact `review_range` or protected-base scope, and each lane's exact `output_file=/tmp/...` value.

Give all lanes the same short brief for this range: changed behavior, affected outcomes, what must stay unchanged, superseded decisions and unknowns. Use approved requirements and explicit user corrections, not the last review as a checklist.

When the plan includes CI, submit its unchanged `ci-monitoring` request immediately after reviewer calls. Do not wait for reviewers first. End the turn after the final launch. Do not poll, resume an in-flight agent, or duplicate any call.

Immediately implement and test ready, authorized tasks in isolation while review or CI runs. Keep the reviewed checkout clean through triage and acknowledgement. Use a detached worktree for the reviewed repository, not a new delivery branch. Never wait for a clean round to start user work.

## Triage and Remediation

Wait for every required reviewer and required exact-head CI result. CI success, failure, and timeout are terminal.

For **local Pi review**, call `submit_review_triage` with rows containing `finding`, `validity`, `proposedFix`, `proportionality`, and `decision: { action, text }` (`fix`, `defer`, or `reject`). For a clean round, pass an empty `rows` array. The tool posts the visible table and adds the actual CI verdict; do not write another table. For protected Operator Review, follow its own decision contract.

Reviewer feedback is evidence to check, not authority to expand scope. Verify the violation independently against the approved brief, later user corrections or an existing invariant. Check whether the diff invalidated existing evidence. Distinguish a binding rule or missing proof from a preferred rewrite or another test of an already covered outcome. Severity alone proves nothing. Accept only the smallest necessary correction; reject speculative additions and defer low-impact issues when another round costs more than the fix delivers. Report material evidence gaps without submitting triage. Never carry a proposed fix into the next round as a requirement without user approval.

Make no file or Git change in the triage turn. End the turn. Agent-end handling revalidates the identity, writes completion, and emits a separate Remediation reminder.

In Remediation, stop if the checkout no longer matches the reviewed PR head branch and commit. Check the live task list and user instructions. Root alone integrates authorized additions and accepted review fixes, verifies the complete batch, commits and pushes once on that branch without renewed consent. Never push fixes first. With no fixes, ship authorized additions alone. With neither, do nothing. Respect user holds or separation. For `feature` → `develop`, push to `feature`; for `develop` → `main`, push to `develop`. Never create a separate branch or PR, merge or make an empty commit.

Stopped or interrupted work stores no progress and emits no missing-work demand. After live siblings settle, the next delivery creates a fresh plan and the next non-delivery exposure asks again. Never read, write, migrate, or delete legacy `.git/sdd-review-*` state.

## CI relationship

CI remains independent. Push or PR-create context may add one exact-head monitor; other exposures do not invent CI. Reviewers never launch CI, and CI never launches reviewers.

## Branch protection

After a feature lands, continue release fixes on the active promotion head, not a new feature branch. Protect `main` with PR and required-CI rules. Changing branch protection requires user approval.
