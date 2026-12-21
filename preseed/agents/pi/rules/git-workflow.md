# Git Workflow

Keep follow-ups and acceptance fixes on the existing PR head (`develop` for `develop` → `main`). No extra branch, PR or merge. Respect explicit branch choices and protection.

Commit `<type>: <description>` using `feat|fix|refactor|docs|test|chore|perf|ci`. No AI attribution, emoji or co-author line.

Before creating any PR or materially rewriting its title or body, read `~/.pi/agent/skills/pr-workflow/references/pull-request-authoring.md`, then use `pr-workflow`. Its handover preflight applies to every Advanced Pi managed push, including retries and `/deploy`, not raw terminal Git.

<!-- git-workflow-ci-route -->

## Review exposure

Boundary review requires `sdd/README.md` and an open PR from the checked-out branch to `develop`, `main` or `master`. Otherwise continue normally.

A push must update that PR’s head. After a qualifying push, PR creation or reopen, **end the turn immediately without further tools**. Pinned pushes and recovery must also match the PR head repository host and slug (REQ-AGENT-036 AC7).

Startup, resume, clone, switch, checkout or pull can expose a missing completion. Exact markers stay silent. Otherwise offer `Mark review complete` or `Launch review`; never choose. Fetch, inspection, local edits, detached/path checkout, tags, unrelated pushes, failed transitions and merges without checkout or full `HEAD` transition are inert.

## One current round

Execute only a later turn’s boundary plan: launch reviewers together, then included exact-head CI, then end. Never poll, duplicate or reconstruct plans. Interrupted rounds restart on next exposure. Manual reviewer launch requires an explicit request, not “continue” or “proceed”.

`pr-boundary-recovery` means Pi Web timeout: recover without asking, never on Cancel or checkout alone. For missed launches, verify failed delivery or reviewed `develop` promotion, original and current destinations, and a clean checkout at the exact remote PR head. Stop on doubt or conflicting review, CI, consent, triage or Remediation on any head. Otherwise push one empty commit to that branch and end. Keep the acknowledged-head range. Never force, launch manually or repeat.

Once review and required exact-head CI finish, publish mutation-free triage. Check evidence and scope, assess each finding separately and choose the smallest correction. Record completion before Remediation. Root pushes verified additions and accepted fixes together on the reviewed branch.

<!-- git-workflow-hard-obligations -->

Never change reviewed work between triage and Remediation, push before review closes, use legacy `.git/sdd-review-*` state or make a no-op PR edit.
