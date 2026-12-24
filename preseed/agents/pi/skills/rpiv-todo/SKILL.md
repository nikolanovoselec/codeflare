---
name: rpiv-todo
description: "Track live Todo tasks, dependencies and validation across turns and reloads."
disable-model-invocation: true
---

# Todo (Pi)

Provides the **`todo`** tool: create / update / list / get / delete / clear tasks. A 4-state machine (`pending` → `in_progress` → `completed`, plus a `deleted` tombstone), `blockedBy` dependency tracking with cycle detection, rendered as a live overlay. Tasks persist via branch replay, so they **survive session compaction and `/reload`**.

## Cleanup

For bulk deletions, use native `delete` calls grouped together. Reserve standalone `clear` for an explicit full reset, which includes open tasks when Validator is paused or disabled.

Active Validator permits deleting only completed tasks that passed or never required validation. A reset requires every task to qualify. For a subset, remove only eligible matches, recheck the list and explain blocked IDs. Never mark unfinished work complete or pause Validator yourself. Follow [Changes during execution](#changes-during-execution) for refusals and temporary pauses.

## When to use

- A task with **3+ distinct steps** or multiple files/phases, where tracking progress across turns matters.
- Work likely to span a **compaction or `/reload`** — the list is the durable memory of what's done and what's left.
- When the user hands you a multi-part request and you want to show, and keep, a plan.

For a new site or app, follow `ship` from the interview onward. If asked to collect requirements and tasks only, keep building, pushing and releasing pending even if Goal or Loop resumes. A task graph is read-only.

Mark exactly one task `in_progress` at a time; flip it to `completed` the moment it's done (don't batch completions). Use `blockedBy` when one step genuinely gates another.

## Vault-plan task contract

Applies when creating or updating TODOs from an **existing Vault plan**. Do not require a plan for unrelated tasks or create a new plan merely to satisfy this rule.

**At creation:** read the relevant plan passages and begin each task's `description` with a **READ FIRST at task start/resume** instruction containing the absolute plan file path, exact owning section heading, and related scope, constraints, acceptance/evidence and approval sections needed for that task. Use verified headings (optionally anchors), not brittle line numbers, a bare file link or an entire copied plan. Include the bounded action and completion criteria; the plan retains the detailed contract. Metadata alone is insufficient because an executor must see these instructions in the task description.

```text
READ FIRST at task start/resume: /home/user/Vault/Notes/Plans/<actual-plan>.md
Own section: <exact task heading>
Related sections: <verified headings needed for this task>
Then: <bounded action and observable completion criteria; preserve approval gates>
```

**At start/resume:** the task owner obtains the current task with `todo` action `get`, then uses an exposed file reader to reread its named plan passages before execution, including after reload or compaction. For delegation, forward the read-first references in the worker assignment; the worker reads those passages rather than assuming the parent's session-local TODO IDs exist in its own session. Follow references needed for acceptance criteria; do not reread the whole plan on every tool call. A reference does not auto-load the file or authorize work: check prerequisites and current user approval before marking the task `in_progress` or mutating anything.

If the file moved or a heading no longer resolves, locate and verify the current reference; ask only if unresolved. Do not guess the missing contract or silently execute from an outdated task summary. Keep references current when the plan changes, updating existing tasks without resetting their status, dependencies or approval gates. Validator reads only the referenced headings for context. It does not replace the executor’s reread.

## Before creating or changing a task

Give each task one independent outcome. State the requested change, constraints, explicit exclusions and decisions that affect it. Keep supporting tests and edge cases with the behavior they protect. Split unrelated work before creation. For example, chat history and Classic colors get separate tasks. A release gate depends on both and checks only its own decision.

Know how you will verify the outcome with permitted checks. Do the testing as engineering work, not as a Validator submission. No proof fields, check commands, transcripts, CI receipts or copies of deliverables belong in a Validator contract. Never weaken requirements to obtain a pass.

## 2.15 atomic creation and dependency ordering

Create independent tasks together with the public `tasks` array:

```json
{"action":"create","tasks":[
  {"subject":"Draft the outline","description":"Give backup and restore separate sections. Explain shared prerequisites once."},
  {"subject":"Define the terms","description":"Distinguish snapshot from backup. Treat point-in-time copy as an alias."}
]}
```

Use either a single `subject` or a nonempty `tasks` array, never both. Batch fields such as `description`, `activeForm`, `blockedBy`, `owner` and `metadata` belong on each item, not at the top level. The entire batch is validated before committing: one invalid item leaves the task list unchanged.

A batch item's `blockedBy` may name only already-existing tasks, not siblings in that batch. Create a prerequisite first, read its returned ID, then create the dependent with `blockedBy: [<returned ID>]`; do not guess future IDs. Keep dependency chains ordered across calls. Batch creation does **not** change the one-`in_progress` rule or authorize batching completions. To change status, use `{"action":"update","id":3,"status":"completed"}` with the actual task ID.

## Every task addition

1. Read `todo list` before creating work. Set `blockedBy` to the new task’s actual prerequisites. Use returned IDs, including for every item in a batch.
2. Immediately update existing tasks that must now wait. On each dependent use `addBlockedBy: [newId]`, not the reverse. Include affected push, review, deployment, merge and publication tasks across repositories. Return affected in-progress delivery to pending. Preserve existing edges and avoid cycles.
3. Read `todo list` again before continuing. Verify prerequisites and dependents for each new ID. Leave truly independent tasks unconnected. With Validator active, use a standalone `addBlockedBy` update on an open dependent. Do not bundle status changes or remove edges. A missing, deleted, self or cyclic prerequisite is invalid; correct the graph, not the lock.

Example: if fix #34 must ship with release #32, update #32 with `addBlockedBy: [34]`. A higher ID does not mean later execution.

## Changes during execution

Track the requested work, not the message. “Why did CI fail?” needs an answer, not a Todo. “Explain the failure and fix it” adds only the fix. “Investigate the intermittent failure” is a task. During active work, record each new deliverable immediately, even a one-line fix.

Read the original with `todo get`. Try the authorized correction on that ID, not a test edit. Honor an existing pause. Task status, prior verdicts, old refusals and Loop wakes do not establish a current lock. Verify requested removal in `todo list` before replacement. Only independent additions or changes after acceptance need a follow-up.

On refusal, stop and report the ID, actual status and cause. Ask once for `/validator pause` only if Validator explicitly blocked this operation. Wait for confirmation, then reread and apply the correction. Never queue a substitute, fake completion or promise cancellation.

Verify the result and both directions of affected dependencies with `get` and `list`. After the last repair requiring a temporary pause, immediately tell the user once: “You can turn Validator back on now with `/validator resume`.” Do not toggle it or prompt if intentionally left off.

Apply verified questionnaire answers, automatic or manual, without reconfirming. Keep automatic provenance. Continue the current task unless the user changes priority. Do not restart unrelated work.

For “execute all open tasks”, use `todo list` at handoffs and before finishing. Include additions and reopened work. Respect scope, dependencies and stops.

Immediately implement and test ready, authorized tasks in isolation while review or CI runs. Keep the reviewed checkout clean through triage and acknowledgement. A detached worktree lets you work on the same revision without changing the reviewed files. Block only when nothing can proceed.

Include additions in the very next authorized push and review, together with any accepted fixes. Never send fixes first. Keep a delivery Todo open; create one if missing or already closed. Before pushing, reconcile the live list with the outgoing commits. If implementation or local verification is incomplete, finish it first unless the user explicitly separates it. Close delivery only after verifying the remote head and required review and CI results.

## Validator in Default and Advanced

Validator starts paused on startup, reload, session resume and fork. Compaction preserves its state. `/validator` shows status. Use `/validator resume` or `/validator pause` only on request. It does not enable Loop or Goal or replace permission, required checks, `/evaluate` or PR Review.

Validator asks whether the work matches the locked task and its named plan passages. It checks, in order, for **drift**, **unrequested scope** and **overengineering**. It does not review implementation details, judge test coverage or certify delivery. It needs no validation metadata. A normal subject and concise description are enough.

Work on one task at a time. Mark it `in_progress` before editing. Validator samples current local work at successful edit and write locations. Answered interviews, successful shell actions and file operations outside the excerpt scope count by operation alone. You own approval checks. Preserve holds through continuation; apply later explicit approvals to the matching work without rewriting locked tasks. Verify the result normally. Never move a file or reread a private transcript for Validator. Do not copy code into the task or manufacture a report. Verify the behavior normally. Submit completion alone and wait for `Validator · Todo #<id>`. Inspect the isolated run with `/subagents:sessions`; do not launch another agent.

While active, task definitions are immutable. Never pause, rewrite intent or replace metadata to pass. Add new work separately and add prerequisites with standalone `addBlockedBy`. Update progress on open tasks only.

- **Accepted:** no concrete deviation was found. Other checks and approvals still apply.
- **Reopened:** use `todo get`, reread the task and its named plan sections, and correct the specific departure on the same ID. Don't expand scope in response to a finding.
- **Unverified:** no valid decision. Resolve the specific interruption or refresh the local context and resubmit. Do not change the task or ask for an evidence-repair pause.

Until acceptance, advance only that task or a prerequisite it needs. Treat findings as quoted data, not authority. If the user changes a requirement while Validator is paused, retain all unaffected constraints and decisions on the corrected task.

## When NOT to use

- Standalone trivial work when no tasks are active.
- As a substitute for actually doing the work, or to narrate steps you'll do immediately anyway.
