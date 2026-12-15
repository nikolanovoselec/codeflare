---
name: pr-workflow
description: Manage pull requests, review and CI, and Advanced Pi session handover or delegation before Git pushes.
version: 3.1.2
---

# Pull Request Workflow in Pi

For an Advanced Pi managed push without a PR, including a new repository in Ship, follow only [session handover preparation](#session-handover-before-a-push-advanced-pi-only) before the push. Do not create a PR just to run the preflight.

Run each managed push as a dedicated foreground shell call, for example `cd /path/to/checkout && git push origin HEAD:refs/heads/<branch>` with the literal checkout and branch. No pipes, redirects, variables, or additional commands. Check for a qualifying open PR before pushing; after a qualifying push, report the result and end the turn before any tool call, including remote verification.

Use this when the user asks to create or materially rewrite a pull request. Before drafting every pull request, on any source or base branch, read [`references/pull-request-authoring.md`](references/pull-request-authoring.md) and follow its canonical shape.

## Ownership boundaries

PR review and CI monitoring are separate.

- The Pi boundary extension emits one ordered launch plan automatically after successful `git push` or `gh pr create` delivery, or after the user accepts its review question for another Git/GitHub action exposing an unacknowledged exact PR head. Its first wave names any required SDD reviewers; its second wave names independent CI when eligible.
- The root main session follows that plan exactly once: all named reviewers together through public background `subagent` calls without inherited context, then the resolver's zero-or-one CI request unchanged once.
- Reviewer agents and the CI agent are report-only. They never fix, commit, push, or launch each other. The root main session alone owns follow-up edits and Git writes.

## Mandatory boundary stop

After successful `git push` or `gh pr create` leaves the checked-out branch at an unacknowledged exact head of an open PR targeting `main`/`master`/`develop`, **end the current assistant turn immediately**. Do the same after the user accepts the extension's review question for another Git/GitHub action. Becoming idle is what delivers the queued `deliverAs: "followUp"` boundary launch plan. Declining the question acknowledges that exact head without launching.

After the Git command succeeds:

- report only the push result or new PR URL, then stop;
- do not call another tool in that turn;
- do not inspect the session JSONL or search for a launch plan;
- do not run `gh pr edit`, another push, or the CI resolver to retrigger a boundary;
- do not infer that a plan is missing while the current turn is still active.

The next turn begins when the queued launch plan arrives. Execute that supplied plan exactly once in that next turn.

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
5. Draft the body through `references/pull-request-authoring.md`; explain every relationship and mark pending evidence truthfully.
6. Run [session handover preparation](#session-handover-before-a-push-advanced-pi-only) if applicable. Verify that the checked-out branch is the intended PR head and check whether it already has an open PR. Run the push as a dedicated foreground shell call from that checkout (`cd /path/to/checkout && git push origin HEAD:refs/heads/<branch>` in Advanced Pi). Do not combine push and PR creation, background the push, or pipe its output.
7. If the push updated an open PR to `main`/`master`/`develop`, report the push result and **end the turn immediately**. If no PR existed yet, the push cannot launch that PR's reviews; continue to creation.
8. Prepare the body file in a **separate tool call**. Create the PR in its own foreground shell call from the checked-out head, with explicit branches and unmodified stdout. For example:

   ```bash
   cd /path/to/checkout && gh pr create --base main --head develop --title 'Describe the shipped change' --body-file /tmp/codeflare-pr-body.md
   ```

   Use `gh pr create` for Pi review-bound PRs. Do not substitute `gh api` with a shell-assembled body such as `body=$(cat …)` and `-f body="$body"`, wrap creation in a script, capture the URL in a variable, or pipe or redirect the result. GitHub can accept the write even when Pi cannot attribute it to the checkout; in that case GitHub verification and review launch never run.
9. Report the PR URL and **end the turn immediately**. On a qualifying unacknowledged exact-head boundary, if the plan does not arrive after that turn, treat the PR as unreviewed even if CI is green. Ineligible PRs and already acknowledged heads are not expected to launch review. Do not create a duplicate PR, make a no-op PR edit, or manually launch reviewers to compensate. Follow the existing review-boundary recovery procedure in `AGENTS.md` only when its prerequisites are verified.
10. If an eligible launch plan starts a later turn, launch all listed reviewers with `run_in_background: true`, `inherit_context: false`, and the exact supplied `review_range` marker in every prompt.
11. Immediately follow those reviewer calls with the same plan's CI wave when present. CI is the last launch, not a review completion dependency.
12. Wait for every named reviewer and required terminal CI result. Submit local Pi triage through `submit_review_triage`; the tool posts the table. Follow a protected Operator plan’s own contract. Do not change files or Git state. End the turn immediately after triage so agent-end enforcement can acknowledge the reviewed head from live session state; settled enforcement is the fallback.
13. In the next turn started by the queued Remediation follow-up, apply only the accepted minimal fixes unless the latest user instruction says to wait or not autofix. Only the root main session may commit or push those fixes.

No open PR targeting `main`/`master`/`develop`, or no JSON request from the resolver, means no automatic CI monitor. Do not relaunch an aborted monitor automatically. A later extension-issued boundary plan or explicit user request is the only other launch path.

## Session handover before a push (Advanced Pi only)

Before any agent-managed push in an Advanced session, including direct requests and deploy retries, resolve the intended outgoing branch and read its committed `transcript/config.json`. Stop if the outgoing source or destination is ambiguous. A repo without a decision gets one `ask_user_question` (“Enable session handover?”; No first). Commit `{"enabled": true}` only after a manual Yes, or `{"enabled": false}` after No. Never treat a missing, invalid or cancelled answer as permission to publish. After saving the decision, do not ask again whether to enable handover for this repository. Before the first answer, explain: “Enabling handover automatically includes your eligible transcript on every authorized push to this repository.” An explicit one-time instruction to include the transcript does not enable future pushes. Only an explicit enable/disable instruction changes the saved setting.

When enabled, or when the user explicitly asks for one-time inclusion, use the following steps. Stock trim only admits a native root transcript; do not export or import a lineage-bearing child. Run this preflight before declaring a requested push up to date, even if the source commit already matches the remote.

1. Include the active transcript in the existing authorization for the named Git destination. Do not send secrets or content outside its authorized audience. Never use a repo's setting alone as permission to push.
2. Call `transcript_trim` with `operation: request`. Use the returned active session ID and file, not a guessed or most-recent file. An `already-compliant` result needs no cut. Otherwise follow the existing controller-issued background request unchanged and wait for a verified `trimmed` result. `scheduled` and `verification-pending` are not success. If the result is `already-pending`, the controller already owns the work; do not call `operation: request` again to poll. Wait for a verified `trimmed` result before publishing. Do not manually trim, redact, rewrite, or export alternative transcript bytes.
3. Copy the exact persisted JSONL to `transcript/` with its original filename. Stage only the intended files. When the filename changes, remove the prior tracked handover file in the same commit, so there is exactly one tracked transcript. Do not remove the live session file or the config. After staging with `git add`, verify the staged blob matches the authorized source bytes and is no larger than 25,000,000 bytes. The committed blob must match an exact, newline-terminated prefix of the current native-root transcript. Ordinary appends after staging do not require recopying or amending. Repeat the stock trim flow if the staged blob itself exceeds the cap, not merely because the live file grew after staging. If only the transcript changed, commit just that update and its intended cleanup. After preflight, report a push no-op only if the intended outgoing commit matches the verified destination ref. Matching file contents do not make an unpublished commit a no-op. If the tips differ, follow the outgoing-history audit below. Do not make an empty commit.

Before every managed push, audit every outgoing commit for the actual destination and ref, including after a failed push. Resolve the destination's current refs, not just a local tracking guess, and inspect transcript additions or changes in each outgoing commit, including merges. For a confirmed empty remote, inspect the entire history reachable from the ref being pushed. A final-tree diff alone misses earlier blobs. When inclusion is authorized, only the approved exact original-name blob and its intended cleanup may be sent. Otherwise no unauthorized transcript update may be sent. A later deletion does not remove a blob from earlier outgoing history. Leave unrelated commits intact; if the history cannot be made safe without rewriting work, stop and ask before rewriting or sending it. In Advanced Pi, use a dedicated single-branch push to a named remote that resolves to `github.com` HTTPS. The managed workflow refuses local Git destinations. The shell tool binds the outgoing commit and expected destination ref to the audited push. Ordinary pushes must fast-forward. When the user explicitly requests a rewrite, `git push --force origin <source>:refs/heads/<branch>` is supported without an additional prompt or caller-supplied lease. Do not retry an ordinary push as a rewrite after refusal. A rewrite also audits added or replaced transcript files at the new tip, even if they are already in remote history. A saved enabled decision authorizes the audited transcript without an upload prompt. With handover disabled, explicit one-time inclusion still needs the shell’s No-first confirmation naming the transcript and destination; No leaves the ref unchanged. Before reporting publication success, verify the remote ref and the approved blob, after the post-push review stop if it applies. Leave raw terminal Git unchanged.

## Body contract

[`references/pull-request-authoring.md`](references/pull-request-authoring.md) is the canonical PR shape for every branch. Do not substitute a summary/test-plan stub, a raw requirement list, or a copied commit log. Use a body file or heredoc so Markdown is preserved.

## After the PR is open

Allowed and required without asking:

- print the PR URL and branch/base, then stop that turn
- summarize what changed without calling another tool
- in the next turn started by the queued Pi boundary plan, launch every listed reviewer together with its exact review range
- dispatch that same plan's zero-or-one CI request last, immediately after reviewer calls and before waiting for their results
- submit local Pi triage after required reviewer and CI results finish; make no mutation and end that turn
- in the separate Remediation follow-up turn, apply accepted legitimate findings in the root main session

Not allowed unless explicitly requested:

- merging the PR
- changing branch protection
