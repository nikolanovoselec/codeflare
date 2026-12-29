---
name: ci-monitoring
description: Watch CI checks for a PR head or a standalone deployment with a visible background agent.
version: 2.1.0
---

# Independent Pi CI Monitoring

## Standalone GitHub.com deployments

Follow [Ship’s handoff](../ship/references/deploy.md#standalone-deployment-monitoring). Confirm the visible background agent is available before dispatch. For each authorized run without an active monitor, use the workflow ID selected **before** dispatch, the exact returned run ID and a short target slug such as `enterprise-integration`. Never guess from a title or the latest run. Use only safe slug characters (letters, digits, dot, underscore, hyphen; slash also allowed in branch and owner/repo).

```bash
node ~/.pi/agent/skills/ci-monitoring/scripts/monitor-ci.mjs deployment-request repo=<owner/repo> workflowId=<workflow-id> run=<run-id> branch=<branch> head=<full-sha> target=<target-slug>
```

Submit the returned JSON unchanged once through public `subagent`. Confirm the background receipt and give the user the run link. No receipt means no confirmed coverage. Reuse an existing live agent. Do not start a PR monitor, detach a shell or poll in root. Respect polling restrictions and stops.

The agent checks the run every 30 seconds for up to 30 minutes. `DEPLOYMENT_RESULT` identifies that run, never PR evidence. An unconfirmed result, lost worker or interruption is not a deployment failure. On a recovery notice, verify the original request, current authorization and absence of an active monitor before reattaching. Never redispatch to restore monitoring.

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
