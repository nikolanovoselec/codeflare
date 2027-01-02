---
name: pr-workflow
description: "Manage pull requests, review, CI and Advanced Pi handover before Git pushes."
version: 3.1.2
---

# Pull Request Workflow in Pi

Before creating a branch or PR, check the current delivery and its open PR. Keep related changes on that head, including `develop` during promotion. During review, isolate work in a detached worktree and integrate it on the reviewed branch in Remediation. Do not start another branch or PR unless the user requests it or repository protection requires it.

For an Advanced Pi managed push without a PR, including a new repository in Ship, skip PR drafting and follow [session handover preparation](#session-handover-before-a-push-advanced-pi-only) before the push. Do not create a PR just to run the preflight.

Run each managed push as a dedicated foreground shell call, for example `cd /path/to/checkout && git push origin HEAD:refs/heads/<branch>` with the literal checkout and branch. If changing directory, start the path with `/` or `./`, never `..` or a bare checkout name. A rejected command is not permission to change targets or force a push. No pipes, redirects, variables, or additional commands. Check for a qualifying open PR before pushing; after a qualifying push, report the result and end the turn before any tool call, including remote verification.

Before drafting or materially rewriting any pull request, on any source or base branch, read [`references/pull-request-authoring.md`](references/pull-request-authoring.md) and follow its canonical shape.

For creation or a material rewrite follow [PR preparation](references/create.md). For an existing branch push use the handover below, not PR creation. Only a later authorized review plan starts [review and CI handling](references/review.md). Never infer merge or branch-protection permission.

## Ownership boundaries

PR review and CI monitoring are separate.

- In repositories with `sdd/README.md`, the Pi boundary extension emits one ordered launch plan after a qualifying push, PR creation or reopen, or after the user accepts its review question for another Git/GitHub action exposing an unacknowledged exact PR head. Its first wave names any required SDD reviewers; its second wave names independent CI when eligible.
- The root main session follows that plan exactly once: all named reviewers together through public background `subagent` calls without inherited context, then the resolver's zero-or-one CI request unchanged once.
- Reviewer agents and the CI agent are report-only. They never fix, commit, push, or launch each other. The root main session alone owns follow-up edits and Git writes.

## Mandatory boundary stop

In a repository with `sdd/README.md`, when a push, PR creation or reopen leaves the checked-out branch at an unacknowledged exact head of an open PR targeting `main`/`master`/`develop`, **end the current assistant turn immediately**. Do the same after the user accepts the extension's review question for another Git/GitHub action. Becoming idle is what delivers the queued `deliverAs: "followUp"` boundary launch plan. Declining the question acknowledges that exact head without launching.

At that boundary:

- report only the push result or new PR URL, then stop;
- do not call another tool in that turn;
- do not inspect the session JSONL or search for a launch plan;
- do not run `gh pr edit`, another push, or the CI resolver to retrigger a boundary;
- do not infer that a plan is missing while the current turn is still active.

The next turn begins when the queued launch plan arrives. Execute that supplied plan exactly once in that next turn.

## Session handover before a push (Advanced Pi only)

Before any agent-managed push in an Advanced session, including direct requests and deploy retries, resolve the intended outgoing branch and read its committed `transcript/config.json`. Stop if the outgoing source or destination is ambiguous. A repo without a decision gets one `ask_user_question` (“Enable session handover?”; No first). Commit `{"enabled": true}` only after a manual Yes, or `{"enabled": false}` after No. Never treat a missing, invalid or cancelled answer as permission to publish. After saving the decision, do not ask again whether to enable handover for this repository. Before the first answer, explain: “Enabling handover automatically includes your eligible transcript on every authorized push to this repository.” An explicit one-time instruction to include the transcript does not enable future pushes. Only an explicit enable/disable instruction changes the saved setting.

When enabled, or when the user explicitly asks for one-time inclusion, use the following steps. Stock trim only admits a native root transcript; do not export or import a lineage-bearing child. Run this preflight before declaring a requested push up to date, even if the source commit already matches the remote.

1. Include the active transcript in the existing authorization for the named Git destination. Do not send secrets or content outside its authorized audience. Never use a repo's setting alone as permission to push.
2. Call `transcript_trim` with `operation: request`. Use the returned active session ID and file, not a guessed or most-recent file. An `already-compliant` result needs no cut. Otherwise follow the existing controller-issued background request unchanged and wait for a verified `trimmed` result. `scheduled` and `verification-pending` are not success. If the result is `already-pending`, the controller already owns the work; do not call `operation: request` again to poll. Wait for a verified `trimmed` result before publishing. Do not manually trim, redact, rewrite, or export alternative transcript bytes.
3. Copy the exact persisted JSONL to `transcript/` with its original filename. Stage only the intended files. When the filename changes, remove the prior tracked handover file in the same commit, so there is exactly one tracked transcript. Do not remove the live session file or the config. After staging with `git add`, verify the staged blob matches the authorized source bytes and is no larger than 25,000,000 bytes. The committed blob must match an exact, newline-terminated prefix of the current native-root transcript. Ordinary appends after staging do not require recopying or amending. Repeat the stock trim flow if the staged blob itself exceeds the cap, not merely because the live file grew after staging. If only the transcript changed, commit just that update and its intended cleanup. After preflight, report a push no-op only if the intended outgoing commit matches the verified destination ref. Matching file contents do not make an unpublished commit a no-op. If the tips differ, follow the outgoing-history audit below. Do not make an empty commit.

For an active task batch, verify that delivery depends on every required addition in `todo list`. Compare the list with outgoing commits and `git status --short`, including untracked files. Verify that the next push includes late additions together with any accepted fixes unless explicitly separated. Hold the push, not the work, until the batch is ready. Never stage unrelated work. Keep delivery open across the boundary stop for review and CI on the new head.

Before every managed push, audit every outgoing commit for the actual destination and ref, including after a failed push. Resolve the destination's current refs, not just a local tracking guess, and inspect transcript additions or changes in each outgoing commit, including merges. For a confirmed empty remote, inspect the entire history reachable from the ref being pushed. A final-tree diff alone misses earlier blobs. When inclusion is authorized, only the approved exact original-name blob and its intended cleanup may be sent. Otherwise no unauthorized transcript update may be sent. A later deletion does not remove a blob from earlier outgoing history. Leave unrelated commits intact; if the history cannot be made safe without rewriting work, stop and ask before rewriting or sending it. In Advanced Pi, use a dedicated single-branch push to a named remote that resolves to `github.com` HTTPS. The managed workflow refuses local Git destinations. The shell tool binds the outgoing commit and expected destination ref to the audited push. Ordinary pushes must fast-forward. When the user explicitly requests a rewrite, `git push --force origin <source>:refs/heads/<branch>` is supported without an additional prompt or caller-supplied lease. Do not retry an ordinary push as a rewrite after refusal. A rewrite also audits added or replaced transcript files at the new tip, even if they are already in remote history. A saved enabled decision authorizes the audited transcript without an upload prompt. With handover disabled, explicit one-time inclusion still needs the shell’s No-first confirmation naming the transcript and destination; No leaves the ref unchanged. Before reporting publication success, verify the remote ref and the approved blob, after the post-push review stop if it applies. Leave raw terminal Git unchanged.

## Body contract

[`references/pull-request-authoring.md`](references/pull-request-authoring.md) is the canonical PR shape for every branch. Do not substitute a summary/test-plan stub, a raw requirement list, or a copied commit log. Use a body file or heredoc so Markdown is preserved.
