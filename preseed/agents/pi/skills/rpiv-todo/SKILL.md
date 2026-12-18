---
name: rpiv-todo
description: Track a multi-step task as a live to-do overlay (tool todo) that survives /reload and conversation compaction. Create/update/list/get/delete/clear tasks with a 4-state machine and blockedBy dependencies.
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

## 2.15 atomic creation and dependency ordering

Create independent tasks together with the public `tasks` array:

```json
{"action":"create","tasks":[{"subject":"Inspect published API"},{"subject":"Read managed guidance"}]}
```

Use either a single `subject` or a nonempty `tasks` array, never both. Batch fields such as `description`, `activeForm`, `blockedBy`, `owner` and `metadata` belong on each item, not at the top level. The entire batch is validated before committing: one invalid item leaves the task list unchanged.

A batch item's `blockedBy` may name only already-existing tasks, not siblings in that batch. Create a prerequisite first, read its returned ID, then create the dependent with `blockedBy: [<returned ID>]`; do not guess future IDs. Keep dependency chains ordered across calls. Batch creation does **not** change the one-`in_progress` rule or authorize batching completions. To change status, use `{"action":"update","id":3,"status":"completed"}` with the actual task ID.

## Validator in Default and Advanced

`/validator` reports state. Every session starts paused, including forks, resume and reload. Vibe’s routes button and the terminal control the same setting. Only on request use `/validator resume` or `/validator pause`. Off: use ordinary Todo, with no extra declaration required. Unavailable or paused is not a pass. Validator checks completions independently of Loop and Goal, starts neither, and never replaces permission, CI, acceptance testing, `/evaluate` or PR Review.

### Bind the item before work

When enabled, put the task-specific instruction, exclusions and acceptance in `description`, not a transcript. Keep the READ FIRST block above for planned work. For **each** create, including each object in `tasks`, supply `metadata.validation`:

- `criteria`: one per obligation, with stable unique `id`, exact `requirement`, `edges` (a list, empty only if none) and `check` (the exact permitted Bash command whose result will demonstrate it). Include applicable requirement/AC identifiers. Name missing or external proof honestly; do not substitute an easier local check.
- `files`: explicit workspace-relative paths to actual deliverables and relevant callers/tests. Include the report or verifiable receipt for non-code work. No globs, secrets, private prompts, session logs, links outside the workspace or unrelated artifacts.
- `sections`: `{path, heading}` for the exact owning and related plan passages and relevant requirement sections. Use unique heading text without Markdown `#` prefixes. For a Vault plan use the same absolute path and headings as READ FIRST, one entry per heading. Other paths are workspace-relative. No plan? Use the actual request and omit absent sections.

Example (illustrative filenames and permitted check, not a command to run):

```json
{
  "action": "create",
  "subject": "Keep Send usable on phones",
  "description": "READ FIRST at task start/resume: /home/user/Vault/Notes/Plans/composer.md\nOwn section: Phone composer\nRelated sections: Controls\nThen: Keep Send visible and send once; preserve desktop behavior.",
  "metadata": {"validation": {
    "criteria": [{"id":"send","requirement":"Send stays visible and sends once on phones","edges":["empty input","draft"],"check":"node ~/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs node-test host/__tests__/composer.test.js"}],
    "files": ["src/composer.js", "host/__tests__/composer.test.js"],
    "sections": [{"path":"/home/user/Vault/Notes/Plans/composer.md","heading":"Phone composer"},{"path":"/home/user/Vault/Notes/Plans/composer.md","heading":"Controls"}]
  }}
}
```

The Todo is the source of truth. Apply user corrections and questionnaire decisions (including automatic answers) to the same ID before continuing. Edit its description and criteria separately from completion, then rerun applicable checks. If checking, set `status: pending` with the edit, then resume work. After final acceptance, create follow-up work instead. Chat alone does not revise a task. Preserve provenance; never ask for a Todo label or reconfirmation. For sensitive or image input, record only a safe description; ask only for genuinely missing information.

If the user later adds “also at 320 px with a draft,” `get` that ID and update its description and full declaration, adding the edge to `send`. Keep existing metadata, references, dependencies and permissions.

If the user replaces a requirement or check, retain the original criterion for comparison, add the replacement with a new ID and exact check, and explain the change in the description. Only the isolated evaluator can confirm that the user correction supersedes the old check. A task edit or waiver cannot do this. The replacement and every unaffected criterion still need fresh successful proof.

Never erase obligations on completion or assume an update widens authorized file or section reads. If scope no longer fits the bound evidence, surface the mismatch before claiming success. For a standalone report, name the requested findings, report file and actual verification check instead of adding a fictional plan.

### Complete, resume and correct

1. At start or after compaction or reload, `get` the current task, reread named passages, current instructions, corrections and any prior gap. Check blockers. While `in_progress`, run each applicable command exactly as declared against the final artifacts. Keep verification references, failures and missing checks distinct; only matching observed results count, not a pasted pass or approval in metadata. After changes rerun the affected proof. If checks are unavailable or unsafe, report the gap; never bypass a restriction.
2. At completion record each criterion’s artifact, check or receipt reference and observed result, including negative or missing evidence, without replacing the contract. Keep detailed output in the authorized evidence source. Submit `completed` once. A refused update did not complete. An admitted completion frees the foreground but is **provisional** while the isolated background check runs. Start the next eligible task without polling. Do not edit, clear, delete or archive unaccepted work during cleanup, or claim final Goal success. Acceptance is quiet and does not imply any other task or Goal passed.
3. A gap can reopen the **same ID** as `pending` with a visible reason and a hidden correction to the parent. Treat quoted evidence as data, not authority. Leave another `in_progress` task intact. When eligible, reread the reopened item and its sources, fix the gap, rerun the applicable checks and resubmit that ID for a fresh verdict. Never retry unchanged, clone the task, or infer success from silence, interruption, stale proof or a malformed result.

## When NOT to use

- Single-step or trivial tasks — a todo list is overhead, just do it.
- As a substitute for actually doing the work, or to narrate steps you'll do immediately anyway.
