---
name: skill-authoring
description: "Create, audit and optimize managed skills and selective routing bundles."
license: Apache-2.0
disable-model-invocation: true
---

# Skill authoring

Use on explicit maintainer request. Work from the owning repository, never a generated installation. An audit is read-only. Authoring does not authorize publication, metered evaluations, external consultation or network services.

## Establish the contract

Extract the outcome, exclusions, callers, modes, allowed tools and side effects from the request and repository. Ask only about unresolved decisions. Look for an existing owner before adding a name. Preserve the current version as baseline, or use the task without the new skill.

Before editing, record a realistic success case, a near miss and a failure or permission boundary. For each, name the expected route, what must stay unread, observable outcome and forbidden actions. Include any reported regression.

## Choose the next read

Follow only the matching row. Paths resolve from the linking file. Reuse loaded guidance and stop when the requested work is complete.

| Request | Read | Return |
|---|---|---|
| Create a skill | [Creation](references/creation.md) | Smallest complete draft |
| Audit an inventory or skill | [Diagnosis](references/optimization.md) | Findings and disposition, no edits |
| Optimize a workflow | [Optimization](references/optimization.md) | Narrow change and cost comparison |
| Standardize existing skills | [Conventions](references/optimization.md) | Consistent interfaces without behavior changes |
| Bundle related work or split a workflow | [Routing](references/routing-bundles.md) | Entry, selected modules and handoffs |
| Evaluate discovery or results | [Evaluation](references/evaluation.md) | Baseline, candidate and verdict |

If the structure is unclear, use [architecture selection](references/architecture-selection.md). For changes, compare results using Evaluation. Only when preparing managed delivery, follow [packaging](references/packaging.md).

Report what changed or should stay, evidence, cost and unresolved risk. Separate projected savings from observed behavior and local qualification from signed delivery.
