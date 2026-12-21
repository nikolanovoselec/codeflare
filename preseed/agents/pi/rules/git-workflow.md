# Git Workflow

Reuse the current delivery branch and PR for follow-ups, including bugs found during acceptance. For `develop` → `main`, work on `develop`. A new task is not a new branch, PR or merge. Honor explicit branch choices and protection.

Commit `<type>: <description>` using `feat|fix|refactor|docs|test|chore|perf|ci`. No AI attribution, emoji, or co-author line.

For every PR creation or material title/body rewrite, regardless of either branch, read `~/.pi/agent/skills/pr-workflow/references/pull-request-authoring.md`, then use `pr-workflow`.

Before an Advanced Pi managed push (including a retry or `/deploy`), follow `pr-workflow`’s session handover preflight. This does not intercept raw terminal Git.

<!-- git-workflow-ci-route -->

## Review exposure

Boundary review applies only when repository contains `sdd/README.md` and checked-out branch has an open PR targeting `develop`, `main`, or `master`. Without that SDD file, continue normal work. Startup, resume, clone, switch, checkout, and pull can expose an eligible PR.

A push qualifies only when its branch heads such a PR. For a pinned managed push, the authoritative PR head repository host and slug must also match its destination, including for delivery recovery (REQ-AGENT-036 AC7). PR creation or reopen qualifies only when its base is protected. After any qualifying push, creation, or reopen, **end the turn immediately and invoke no more tools**. The boundary plan appears after the turn ends. Otherwise continue normal work.

An exact completion marker stays silent. Other qualifying misses offer `Mark review complete` or `Launch review`; never choose. Fetch, inspection, local mutation, detached/path checkout, tags, unrelated pushes, failed transitions, and merges without a checkout or full-`HEAD` transition are inert.

## One current round

Never launch reviewers manually unless the user explicitly requests reviewer launch. `Continue` and `proceed` do not qualify.

Only execute a boundary plan when it appears in a later turn. Start reviewers together, start included exact-head CI next, then end. Never poll or duplicate. Interrupted work starts a fresh round on later exposure.

`pr-boundary-recovery` signals Pi Web timeout: recover without asking, never on Cancel or checkout alone. For any missed launch, verify failed delivery or reviewed `develop` promotion, original and current destination, and clean checkout at the exact remote PR head. Stop on doubt or conflicting review, CI, consent, triage or Remediation on any head. Otherwise push one empty commit to that branch and end the turn for normal review. Never force, launch manually or repeat. Keep the acknowledged-head range.

After terminal review results and terminal exact-head CI when required, publish mutation-free triage. Verify evidence and scope, judge findings separately, and choose the smallest correction. Record completion before Remediation. Root combines verified user additions and accepted fixes in one push on the reviewed PR head branch (`develop` for `develop` → `main`). Never create a remediation branch or PR.

<!-- git-workflow-hard-obligations -->

Never mutate reviewed work between triage and Remediation, recreate a plan, use legacy `.git/sdd-review-*` state, use a no-op PR edit, or push before review closes.
