# Git Workflow

Respect branch choices and protection. Keep follow-ups and acceptance fixes on the PR head (`develop` for `develop` → `main`). No extra branch, PR or merge.

Commit `<type>: <description>` with `feat|fix|refactor|docs|test|chore|perf|ci`. No AI attribution, emoji or co-author line.

Before creating a PR or materially rewriting its title/body, read `~/.pi/agent/skills/pr-workflow/references/pull-request-authoring.md`, then use `pr-workflow`. Its handover preflight covers every Advanced Pi managed push, including retries and `/deploy`, not raw terminal Git.

<!-- git-workflow-ci-route -->

## Review exposure

Boundary review needs `sdd/README.md` and an open PR from the checked-out branch to `develop`, `main` or `master`. Otherwise continue normally. **End the turn immediately, no more tools**, after creation, reopen or a push updating that PR head. Pinned pushes and recovery must match its repository host and slug (REQ-AGENT-036 AC7).

Startup, resume, clone, switch, checkout or pull: stay silent on exact markers; for missing completion offer `Mark review complete` or `Launch review`, never choose. Fetch, inspection, local edits, detached/path checkout, tags, unrelated pushes, failed transitions and merges without checkout or full `HEAD` transition are inert.

## One current round

Only execute a later turn’s boundary plan: launch reviewers together, then included exact-head CI, then end. Never poll, duplicate or reconstruct. Interrupted rounds restart on next exposure. Manual reviewer launch requires explicit request, not “continue” or “proceed”.

`pr-boundary-recovery` handles Pi Web timeout without asking, never Cancel or checkout alone. For missed launches verify failed delivery or reviewed `develop` promotion, original and current destinations and clean checkout at the exact remote PR head. Stop on doubt or conflicting review, CI, consent, triage or Remediation on any head. Else push one empty commit to that branch and end. Keep the acknowledged-head range. Never force, launch manually or repeat.

After review and required exact-head CI, publish mutation-free triage. Assess each finding’s evidence and scope; choose the smallest correction. Record completion before Remediation. Root pushes verified additions and accepted fixes together on the reviewed branch.

<!-- git-workflow-hard-obligations -->

Never change reviewed work between triage and Remediation, push before review closes, use legacy `.git/sdd-review-*` state or make a no-op PR edit.
