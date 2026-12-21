---
name: rpiv-todo
description: "Track live Todo tasks, dependencies and validation across turns and reloads."
disable-model-invocation: true
---

# Todo (Pi)

Provides the **`todo`** tool: create / update / list / get / delete / clear tasks. A 4-state machine (`pending` → `in_progress` → `completed`, plus a `deleted` tombstone), `blockedBy` dependency tracking with cycle detection, rendered as a live overlay. Tasks persist via branch replay, so they **survive session compaction and `/reload`**.

## When to use

- A task with **3+ distinct steps** or multiple files/phases, where tracking progress across turns matters.
- Work likely to span a **compaction or `/reload`** — the list is the durable memory of what's done and what's left.
- When the user hands you a multi-part request and you want to show, and keep, a plan.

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

If the file moved or a heading no longer resolves, locate and verify the current reference; ask only if unresolved. Do not guess the missing contract or silently execute from an outdated task summary. Keep references current when the plan changes, updating existing tasks without resetting their status, dependencies or approval gates. This is agent guidance, not automatic enforcement by the TODO extension.

## Before creating or changing a task

Check each item, including batch entries and repairs, before its definition locks. Can the agent prove the stated outcome here, offline, before any push?

- Confirm the exact command is permitted, its runner and dependencies are installed, and success yields meaningful output. Check existing evidence for readable, safe, in-scope content. For future files, verify the intended path and proof method, not their existence.
- Map each criterion to its observable outcome, actual inputs, limits and local proof. Include the owning passages in `sections` when alignment is required, the relevant deliverables in `files`, and the comparison or measurement the check must show. Keep material output visible even with `--tail`. The reviewer cannot see earlier attempts, chat or undeclared evidence.
- Separate independently verifiable obligations. For edge cases, name the supported state and the information available to distinguish it. Do not prescribe an answer a fixture alone cannot determine. If the requirement itself calls for a missing signal, include that obligation rather than dropping it.
- If a suite cannot run here, use a relevant local check. For example, without the Solid plugin, inspect the changed folder rendering and regression cases for missing and zero totals. State what that proves. Do not claim a browser run or substitute a summary of success.
- Keep external evidence out of every validation contract, including descriptions, criteria and selected passages. Never require a network call, CI result, remote review or deployment receipt, even copied into a local file. For delivery, validate local release contents. Independently verify actual delivery before closing it.

## 2.15 atomic creation and dependency ordering

Create independent tasks together with the public `tasks` array:

```json
{"action":"create","tasks":[
  {"subject":"Draft outline","metadata":{"validation":{"files":["outline.md"],"criteria":[{"id":"topics","requirement":"Give backup and restore one section each","edges":["Cover shared prerequisites once, not in both sections"],"check":"cat outline.md"}]}}},
  {"subject":"Define terms","metadata":{"validation":{"files":["terms.md"],"criteria":[{"id":"terms","requirement":"Define snapshot and backup in separate entries","edges":["List point-in-time copy as an alias for snapshot, not a third entry"],"check":"cat terms.md"}]}}}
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

While tasks are active, create a Todo immediately for each new requested outcome, even a one-line fix. For corrections, read the matching task with `todo get`. Edit that ID only while Validator is paused. If locked, record the correction as a follow-up without weakening the original task. Apply verified questionnaire answers, automatic or manual, without reconfirming. Keep automatic provenance. Continue the current task unless the user changes priority. Do not restart unrelated work.

For “execute all open tasks”, use `todo list` at handoffs and before finishing. Include additions and reopened work. Respect scope, dependencies and stops. After acceptance, use a follow-up task for changes.

Immediately implement and test ready, authorized tasks in isolation while review or CI runs. Keep the reviewed checkout clean through triage and acknowledgement. A detached worktree lets you work on the same revision without changing the reviewed files. Block only when nothing can proceed.

Include additions in the very next authorized push and review, together with any accepted fixes. Never send fixes first. Keep a delivery Todo open; create one if missing or already closed. Before pushing, reconcile the live list with the outgoing commits. If implementation or local verification is incomplete, finish it first unless the user explicitly separates it. Close delivery only after verifying the remote head and required review and CI results.

## Validator in Default and Advanced

Validator starts paused on startup, reload, resume and fork. `/validator` shows status. Use `/validator resume` or `/validator pause` only on request. It does not enable Loop or Goal or replace permission, required checks, `/evaluate` or PR Review.

Completion automatically launches `Validator · Todo #<id>` in the background. Inspect it with `/subagents:sessions`. Do not launch another reviewer.

**The latest Todo is the entire brief.** The reviewer has no chat or earlier task versions. State the outcome, constraints, decisions, exclusions and exceptions in the description. Put each testable requirement, its edge cases, the exact permitted Bash check and the workspace-relative deliverables in `metadata.validation` on each task. Example value:

```json
{"criteria":[{"id":"facts","requirement":"Three cat facts, each with an explanation and source link","edges":["no duplicate facts"],"check":"cat outline.md"}],"files":["outline.md"]}
```

Select exact plan or spec passages with `sections: [{path, heading}]`. Match READ FIRST’s absolute Vault plan path and named headings. Include applicable ACs and actual proof. Describe image requirements in safe text. Never include secrets, transcripts or unrelated files.

When Validator requests private repair, do not narrate it. Read the named open tasks. Supply missing declarations before activation. For rejected evidence, restore access and reread the task or send a standalone `metadata.validation` update replacing only unusable files with meaningful local proof. Preserve every valid file, criterion, edge case, check, section, dependency and status. Never edit a deliverable to evade screening. Activation follows the last valid repair. For a rejected create, correct the indicated items and retry the whole original request, not just the bad items. Never invent proof or weaken requirements.

While active, Codeflare policy locks task definitions. Create new work with complete criteria. Read tasks freely. Keep status and progress updates separate from prerequisite additions and evidence repairs. Rerun checks after either change. If requirements change, ask the user to pause Validator before editing. Never pause it yourself to bypass a rejection. On authorized cleanup, delete only completed tasks that passed Validator or never required validation. Clear only when every remaining task qualifies.

While paused, replace the affected fields together. Carry forward every still-required constraint, check and file. Drop only what the user replaced or withdrew. Never weaken a task to pass. Example: “also include a bibliography” keeps the outline, adds the bibliography file and checks both. “Replace the outline with a bibliography” requires only the bibliography. Do not append a change log.

Run the current checks on final artifacts while `in_progress`, including after edits, Git initialization and the first commit. Submit completion alone. Wait for the verdict. Until acceptance, advance only the unresolved task or an open prerequisite it needs. Keep unrelated work blocked even after evidence repairs or prerequisite additions. On `reopened`, read `todo get` and address all findings together. Check each against the current contract and a reachable path. Reproduce concrete failures, fix them at the owner and rerun the declared checks. For an unsupported premise, demonstrate the actual boundary with local evidence instead of adding speculative behavior. On refusal or `unverified`, resolve the evidence or review problem. Never retry unchanged, weaken a requirement or claim an outstanding check passed.

## When NOT to use

- Standalone trivial work when no tasks are active.
- As a substitute for actually doing the work, or to narrate steps you'll do immediately anyway.
