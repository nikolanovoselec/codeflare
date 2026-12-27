---
name: ci-monitoring
description: Watch CI checks for one exact PR head with an independent background monitor. Route standalone deployment alerts separately.
version: 2.0.1
---

# Independent Pi CI Monitoring

For a standalone deployment, including manual workflow dispatch, follow [deployment monitoring](../ship/references/deploy.md#standalone-deployment-monitoring). Use `watch_deployment` for standalone GitHub.com runs. Do not invent a PR or use the PR resolver for a workflow run.

## Pull request checks

For a PR boundary, use only the extension’s current plan. If it includes CI, issue all required reviewer calls first, then run this resolver once without waiting for reviewer completion:

```bash
node ~/.pi/agent/skills/ci-monitoring/scripts/monitor-ci.mjs request event=<push|pr-create> changed=true repo=<owner/repo> pr=<affected-pr-number> head=<boundary-plan-head> cwd=<absolute-repo-root> reviewState=<launched|not-required>
```

The explicit repository, affected PR number, reviewed head, and cwd bind lookup to the boundary's exact PR independently of the session's starting directory or checked-out branch. The resolver returns no request when the live PR head differs from the boundary plan, preventing review and CI from observing different heads. The review state keeps CI last in launch order without coupling its execution or result to review. No stdout means no action. Otherwise parse the single JSON object and submit it exactly once to the public `subagent` tool without changing any field. It launches `ci-monitor` in the background with no inherited conversation and no agent turn cap; the attached script timeout bounds execution.

Outside a boundary, when monitoring is explicitly requested or delivery requires a fresh verdict, verify the open PR and its full head first. Use the same background, isolated `ci-monitor` request with a JSON prompt containing `repo` (owner/repo), `pr` (positive integer), `head` (full headRefOid) and `cwd` (absolute checkout path for correlation). Never invent a boundary event or duplicate an active monitor.

The dedicated agent runs the seeded monitor script once. Its internal deadline is 14 minutes, with provider commands and polling sleeps bounded to the remaining budget, leaving reporting time before the agent's 900-second command cap. Empty checks retain the five-minute no-checks guard. These are operational backstops, not CI performance targets; optimize actual workflows toward 200 seconds.

It reports as soon as a non-empty snapshot shows every observed check terminal and a final read confirms the same PR head; it does not wait for a second polling interval. Failure output includes every failed or cancelled check together, so root can triage the whole CI result in one pass. Its native completion begins with exactly one of `CI_RESULT success`, `CI_RESULT failure`, or `CI_RESULT timeout`. Monitoring stays outside the main session. The agent only reports; the main session owns any follow-up changes.

Do not reconstruct an interrupted boundary from Git text. The next eligible exposure starts a fresh round. For a stalled monitor in a retained round, follow the extension’s replacement instructions, not a second independent launch.
