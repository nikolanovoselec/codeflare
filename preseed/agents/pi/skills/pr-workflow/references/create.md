Only for approved PR creation or material rewrites. Read the [body contract](pull-request-authoring.md) first. On a rewrite update only the approved fields; do not push or recreate the PR. For creation use the following sequence.

## Steps

1. Inspect the full commit history that will land:

   ```bash
   git log --no-merges <base>..HEAD
   ```

2. Inspect the full PR diff:

   ```bash
   git diff <base>...HEAD
   ```

3. Collect the issues, incorporated PRs, requirements, decisions, exact commits, CI, releases, deployments, and deferred work that explain the change.
4. Draft a concise title under 70 characters, using the repository convention when visible.
5. Draft the body through `pull-request-authoring.md`; explain every relationship and mark pending evidence truthfully.
6. Complete the entry’s session handover preflight when applicable. Verify that the checked-out branch is the intended PR head and check whether it already has an open PR. Run the push as a dedicated foreground shell call from that checkout (`cd /path/to/checkout && git push origin HEAD:refs/heads/<branch>` in Advanced Pi). Do not combine push and PR creation, background the push, or pipe its output.
7. If `sdd/README.md` exists and the push updated an open PR to `main`/`master`/`develop`, report the push result and **end the turn immediately**. If no PR existed yet, the push cannot launch that PR's reviews; continue to creation.
8. Prepare the body file in a **separate tool call**. Create the PR in its own foreground shell call from the checked-out head, with explicit branches and unmodified stdout. For example:

   ```bash
   cd /path/to/checkout && gh pr create --base main --head develop --title 'Describe the shipped change' --body-file /tmp/codeflare-pr-body.md
   ```

   Use `gh pr create` for Pi review-bound PRs. Do not substitute `gh api` with a shell-assembled body such as `body=$(cat …)` and `-f body="$body"`, wrap creation in a script, capture the URL in a variable, or pipe or redirect the result. GitHub can accept the write even when Pi cannot attribute it to the checkout; in that case GitHub verification and review launch never run.
9. Report the PR URL. With `sdd/README.md` and a protected base, **end the turn immediately**. On a qualifying unacknowledged exact-head boundary, if the plan does not arrive after that turn, treat the PR as unreviewed even if CI is green. Ineligible PRs and already acknowledged heads are not expected to launch review. Do not create a duplicate PR, make a no-op PR edit, or manually launch reviewers to compensate. Follow the existing review-boundary recovery procedure in `AGENTS.md` only when its prerequisites are verified.
