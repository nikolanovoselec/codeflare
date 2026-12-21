---
name: planning
description: "Create, save, update or review implementation plans, including Vault plans."
license: MIT
---

# Planning in Codeflare

Turn the user's request into the smallest complete, executable plan. Decide what the implementer cannot infer: scope, owning files, interfaces, observable tests, evidence and delivery gates. Do not write the implementation in prose or add optional features. Planning is not permission to execute.

Load this skill before creating, saving, updating or reviewing an implementation plan, including “save this plan to Vault”; `vault-note-capture` is for ordinary notes, not a replacement planning workflow. If the user only asks to save an existing approved plan, preserve its content and approval state without unnecessary questions or replanning. Skip ordinary factual questions, trivial execution and execution of an already-approved plan unless the user requests replanning. Respect instructions to stop, pause or switch.

## 1. Establish the contract from evidence

- Read applicable `AGENTS.md`, current source/callers/configuration/tests/docs and any existing plan. With `sdd/`, read its index/config and the owning requirements. Load design guidance before planning visual work; read installed Pi docs/examples before planning SDK changes.
- Use Graphify only when requested; check relevant Vault notes and session captures. Current source outranks stale graph/history. Do not build/refresh graphs without authorization.
- Extract the user's exact requested outcomes, corrections, non-goals, security boundaries and execution/delivery instructions. Preserve unrelated work. Separate verified facts, proposals and unresolved external contracts.
- Reuse project/platform solutions. Do not invent APIs, interfaces to an unknown alpha, requirements, dependencies, fallbacks, configuration knobs or parallel infrastructure. Unknowns get one bounded resolution task and a stop condition, not a speculative subsystem.
- Minimize implementation, not required behavior. Authentication, authorization, isolation, credential containment, fail-closed disposition, error/data-loss handling, accessibility and necessary tests remain intact. Include actionable safe logging through the project's existing observability where needed to operate/debug the change; no extra diagnostics product.

## 2. Resolve choices with the questionnaire

Search discoverable facts first. Ask only material decisions genuinely owned by the user: conflicting scope, consequential tradeoffs, missing permission or behavior that changes the design. Use one focused batch, not repeated busywork.

Use the exposed `ask_user_question` tool (the installed questionnaire extension), not an invented `ask_the_user` alias. Follow its current schema: concise headers, distinct choices, recommendation only when justified, previews only for concrete alternatives. Do not author its reserved free-text row. Follow each verified automatic first choice exactly as if the user selected it, recommended or not. Label it automatic and do not ask again. Silence, cancellation and errors are not answers. Keep manual-only approvals, required checks and protected boundaries intact.

If active `/plan` policy only permits `plan_mode_question`, use that exposed helper instead. If no structured UI is available, ask one concise plain-text question. Do not change extension settings or widen tool policy to obtain an answer. Read `../rpiv-ask-user-question/SKILL.md` only if further questionnaire guidance is needed; actual tool schemas outrank stale examples.

## 3. Write a lean, precise plan

Default path: `~/Vault/Notes/Plans/YYYY-MM-DD-<project>-<feature>-plan.md`. **Plans go under Plans, not Projects.** Resolve to an absolute path for file tools. Use the user's explicit destination if different. Update an existing agreed plan in place rather than creating duplicate versions; inspect before replacing. If Vault is unavailable, report that and agree a destination instead of claiming it was saved. Never write captures or authoritative Vault index/config pages. Exclude secrets, credentials and sensitive raw output.

Use this shape, omitting empty sections rather than padding:

```markdown
# <Feature> implementation plan
Date / repository / branch and inspected revision
Status: draft | ready for approval | approved; actual execution gate

## Goal, scope and non-goals
Exact requested outcomes; preserved behavior/security; explicit exclusions.

## Evidence and necessary decisions
Owning requirements/source/docs; verified interfaces; material assumptions;
unresolved provider/runtime facts with a bounded resolution task and stop rule.

## Approach and constraints
Smallest complete design; reuse; exact specified defaults and permissions;
actual configuration/lifecycle/error/observability behavior. No imagined SLA.

## Tasks
### <ID>: <independently checkable deliverable>
- Depends on: <real predecessor IDs>
- Requirements/ACs: <actual owning references, or pending assignment before code>
- Files: <exact create/modify/test/docs paths; symbols instead of brittle lines>
- Interfaces: <consumed/produced names, types and signatures when verified>
- [ ] <one action with an observable result>
- Tests: <behavior/test names, assertions and specified values>
- Verification: <permitted command/runner, expected outcome, evidence to retain>
- Done when: <deliverable and required anchors/docs agree>

## Delivery and completion
User's actual commit/push/PR/review/CI/deployment order; prohibited operations;
acceptance and rollback only as needed; evidence required before completion.
```

Size tasks by meaningful deliverables, not arbitrary time estimates, every file, or reviewer-per-task gates. Include essential setup/docs with their owning deliverable unless a real dependency requires a separate phase. Keep cross-task signatures consistent. Use concise test assertions or small examples when needed to remove ambiguity; avoid full function bodies, duplicated code, placeholders such as “handle edge cases,” and scope-free “best practices.”

### SDD, tests and delivery

- Map **all approved behavior** to owning requirements/atomic ACs before implementation. Reuse existing ownership; create only missing bounded obligations. Preserve stable fragments and truthful status. Keep actual adjacent `@impl` and `@test` anchors aligned with implementing symbols and observable behavioral test blocks; link genuine manual procedures where required. Do not leave touched requirements Partial or label unverified work Implemented.
- Follow the repository's actual SDD/TDD policy. Where plan-batched TDD applies, complete the test-only RED phase before GREEN implementation; do not substitute per-task RED/GREEN loops. Non-functional changes do not need manufactured RED tests. No source/private-call/mock-count test theatre.
- Record actual RED/GREEN evidence, not expectations as results. Use permitted background checks; local tests go through `safe-local-checks`, with builds/CI-only checks remaining on their permitted runner. Never invent a runner, bypass safeguards, or hide a missing verification method.
- Follow the user’s delivery order. Keep local-only work local and keep RED local unless the user explicitly authorizes separate RED delivery for this task. When authorized to push, deliver tests and fixes together by default and run required CI on that exact head.
- Do not add PRs, reviewer launches, deployments, merges or production actions by default. When requested, use their owning skills, exact-head evidence and current authorization. Respect immediate turn-ending after qualifying PR mutations and only execute an actual later boundary plan. No automatic reviewer fanout or merge.

### Plan for task validation (Default and Advanced)

Make each Todo readable without the conversation. State the current outcome, decisions, exclusions, relevant plan sections and ACs, edge cases, artifacts and permitted checks. Fold corrections into that task; give independent additions their own IDs. Choose proof of the outcome: review an outline against its sources, not its formatting. Preserve mandated checks. Never invent proof or copy chat history.

Plan implementation so it can pass validation before the first push. For each independently verifiable outcome, pair the supported input and expected result with the exact local check, readable deliverables and any required specification passages. For comparisons, name the baseline, observable difference and tolerance. Record what distinguishes similar cases; do not turn an unsupported scenario or a preferred solution into a new requirement. State limits of modeled evidence. Verify the runner and dependencies are available here. Keep remote review, CI and rollout checks in the delivery workflow, never in Validator criteria, including for delivery itself. Local acceptance does not prove shipment.

Use the [Todo contract](../rpiv-todo/SKILL.md#validator-in-default-and-advanced) for authorized tasks, including batches. Standalone work needs no plan. Planning never enables Validator, Loop or Goal. Provisional completion is not approval.

## 4. Self-review, then stage TODOs

Check the plan against the request/spec: every requested outcome has a task/test; every planned behavior is requested or necessary; no weak security workaround, invented fact, duplicate subsystem, signature mismatch or unowned verification gap. Check the important failure cases implied by the feature rather than manufacturing a fixed quota of risks. Cut prose that decides nothing. Use `advisor` only when the user explicitly requests advisor in the current message; do not create a mandatory review ceremony or suggest it as an automatic planning step.

Once the plan is accepted, or the user asks for implementation tasks, use the exposed `todo` tool for pending tasks and genuine `blockedBy` dependencies. Read `../rpiv-todo/SKILL.md` if not already loaded. List first. Reuse related tasks, preserve unrelated work and avoid duplicates. With Validator active, add prerequisites separately with `addBlockedBy` and follow private evidence repair requests without pausing. Ask for a pause only to amend locked requirements.

- For tasks derived from an existing Vault plan, follow the Todo skill's **Vault-plan task contract**; it owns the reference format and start/resume rereading procedure. Keep only task-specific action/acceptance context in descriptions rather than copying the plan. Record returned TODO IDs in the plan.
- Create prerequisites first. After each creation, follow [Every task addition](../rpiv-todo/SKILL.md#every-task-addition) to update and verify both directions, including existing dependents. Never guess sibling IDs.
- Leave implementation tasks pending until authorized. During execution keep at most one task `in_progress`, submit each completion immediately when verified, and reconcile plan/TODO state after material changes. If Validator is on, wait for acceptance before advancing and retain the evidence; on reopen reread the task and named passages before resuming. Saving a plan does not complete implementation tasks.

If the user requested plan-only, do not start execution, create unrelated tasks or manufacture an execution method. Reuse the approved workflow rather than asking the same preferences again.

## 5. Respect Plan mode

A skill supplies guidance; it does not activate an extension. `/skill:planning` works in normal mode. `/plan` is a separate installed extension with a restrictive tool policy. Do not silently activate it.

**While `/plan` is explicitly active:** obey its current contract. Do not use Bash to evade blocked writes/TODO tools or modify extension state files. Submit the complete Markdown through `plan_mode_complete({ plan })` **alone as the final action**, only when the plan is decision-ready. The user can export through `/plan export <absolute Vault plan path>` and choose the extension's save/implementation route. Do not claim a Vault file or live TODOs exist until actually saved/created through an allowed route; stage missing TODOs after returning to an authorized mode.

Finish by reporting the saved plan path, pending TODO readiness, unresolved material facts and the next user action. Do not claim runtime behavior, model-quality improvement or extension activation from static validation alone. After editing this skill, ask the user to `/reload`; explicit invocation is `/skill:planning`.

MIT attribution: `../_licenses/superpowers-MIT.txt`.
