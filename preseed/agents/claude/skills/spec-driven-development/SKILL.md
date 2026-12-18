---
name: spec-driven-development
description: "Route SDD commands, mode changes, specification edits and requirement authoring or testing."
version: 5.3.0
---

# Spec-Driven Development

A product specification (`sdd/`) is the single source of truth for **what the product does and why**. It is not a record of what the code currently does. It is not a bug tracker. It is not a changelog of every commit.

**Mutation ownership:** every `/sdd` sub-command executes in the root session. `/sdd init` and `/sdd clean` invoke enforcement skills inline and use the root's file and Git tools; they never spawn report-only PR-boundary reviewer agents to apply changes. Reviewer autonomy mode affects findings at review boundaries, not mutation ownership.

## Sub-commands

| Command | Skill / body |
|---|---|
| `/sdd` | Help screen (the `/sdd` command file) |
| `/sdd init [idea]` | Invoke the `sdd-init` skill (greenfield, import, resume) |
| `/sdd edit {domain}` | This skill, § /sdd edit |
| `/sdd add {domain}` | This skill, § /sdd add |
| `/sdd clean` | Invoke the `sdd-clean` skill (mode-aware spec rescue) |
| `/sdd mode {interactive\|auto\|unleashed}` | This skill, § /sdd mode |

## Choose guidance

Resolve links from the installed `spec-driven-development` directory. Require a clean working tree for commands that change the spec. Detect `sdd/spec/` (nested) or `sdd/` (flat); resolve all legacy `sdd/{file}` paths, including config, glossary and changes, against that layout. The index remains `sdd/README.md`.

- Mode inspection or switch: use the mode table and transition gate below. No templates, test guidance or planning unless independently needed.
- Before editing or adding a REQ, read [Requirements](references/requirements.md) and its canonical exemplar. Follow the post-edit Plan Mode gate below. For implementation or coverage work also read [test discipline](references/testing.md).
- For scaffolding also read [Templates](references/templates.md); open only the required templates. `sdd-init` owns sequencing and verification; `sdd-clean` owns repairs.
- Review is report-only. An eligible PR boundary with `sdd/README.md` uses the runtime’s review workflow, never a self-initiated launch. Only the root may apply authorized fixes after triage. No mode bypasses review, consent or authorization.

## Three autonomy modes

| Behavior | interactive | auto | unleashed |
|---|---|---|---|
| Where work lands | Current branch | Current branch | Current branch |
| SAFE fixes (strip non-ADR-index strikethrough, truncate prose Status, generate backlinks, move forbidden content) | Confirm → apply | Apply silently | Apply silently |
| RISKY fixes (truncate changes.md, mass moves, bulk operations) | Confirm + backup + apply | Backup + apply | Backup + apply |
| JUDGMENT calls (doc-vs-spec conflict, oversized REQ, fake-Deprecated) | Escalate to user, pause | Escalate to layout-resolved triage file (`sdd/spec/.review-queue.md` nested OR `sdd/.review-needed.md` flat legacy), continue | Auto-resolve conservatively, continue |
| `enforce_tdd` | per layout-resolved config (`sdd/spec/config.yml` nested OR `sdd/config.yml` flat; default true) | same | Refuse when false; never silently change the setting |
| Output | Inline confirmations | Inline reports | Inline reports; per-category commits |

The fundamental difference is **how JUDGMENT is handled**, not permission to change product intent or weaken guarantees. For `/sdd clean`, completed local cleanup ends with the authorized selected-branch push, then immediate turn end. CI follows repository triggers independently of PR eligibility; boundary review requires that branch's open PR to `main`/`master`/`develop`. No implicit PR/validation branch, CI dispatch, reviewer launch or CI-green-before-push gate. Post-push qualification is separate from cleanup; explicit user restrictions remain binding.

`/sdd clean` is a finite eight-stage repair workflow: reuse evidence, remediate findings and verify each correction before advancing. `--unleashed` overrides project mode for that invocation and applies every severity plus conservative judgment repairs. Logging/escalating debt does not complete a stage or task: unresolved spec/docs/anchor findings block cleanup completion and final push. Do not hide debt by moving it, changing Status or weakening contracts. Genuine unknown intent or separately authorized behavior blocks for the exact decision, not a new investigation campaign. Review remains static/report-only with its existing scope, consent and verdict gates.

## /sdd edit — adding or modifying requirements

Always interactive. The agent:
1. Reads `sdd/README.md`, `sdd/constraints.md`, `sdd/glossary.md`, and the target domain file.
2. Reuses the stated change; asks only for missing decisions.
3. Drafts new/modified REQs in proper format.
4. Validates against discipline rules (forbidden content, length, AC quality).
5. Confirms with user.
6. Writes the updated domain file.
7. Updates glossary if new terms were introduced.
8. Adds a changelog entry to `sdd/changes.md`.

User-authored content gets one full pass before LOW-severity cleanup applies. Agent never blocks user input on style grounds.

**Post-edit hard gate:** if the new/modified REQ is `Planned` or `Partial`, next action MUST be entering Plan Mode (see § Plan Mode integration).

## /sdd add — creating a new domain

Same as `/sdd edit` but creates a new domain file:
1. Resolves domain scope, asking only if unclear.
2. Proposes grounded initial requirements without inventing scope.
3. Creates `sdd/{domain}.md`.
4. Updates the domain index in `sdd/README.md`.
5. Updates glossary and changelog.

**Post-add hard gate:** enter Plan Mode before any source/test/config edits.

## /sdd mode — switching autonomy

```bash
/sdd mode interactive   # default; agent asks before every fix
/sdd mode auto          # agent silently applies safe fixes
/sdd mode unleashed     # conservative resolution within authorized scope
/sdd mode               # show current mode
```

The setting persists in the layout-resolved `config.yml` and travels with the project. Per-command overrides via `--interactive`, `--auto`, `--unleashed` flags on `/sdd clean`.

**Transition gate on `unleashed`:** `/sdd mode unleashed` is rejected while the active config carries `transition: true` (open triage items). Unleashed runs blind and auto-resolves JUDGMENT; triage items need user judgment by construction. Drain the queue via Resume Mode first. `auto` and `interactive` are both allowed during transition.

## Plan Mode integration

**Plan Mode is mandatory on every spec→code transition:** after `/sdd init`, `/sdd edit` (if new REQ is `Planned`/`Partial`), or `/sdd add`. Next action MUST be `EnterPlanMode`. Hard gate. "build now" / "go" / "execute" / "ship it" authorize *starting*, never skipping.

The plan must:
1. Read all of `sdd/`, enumerate REQs by Status.
2. Select only authorized `Planned` and `Partial` work. Do not expand scope to the backlog.
3. Topo-sort by `Dependencies:`.
4. **Phase RED**: prepare the full behavioral batch first. Use `tdd-guide` for guidance, not reviewer writes. Cover non-manual ACs with `REQ-{DOMAIN}-{NNN}: {AC summary}` tests and document legitimate manual checks. Record failures or why permitted verification was unavailable.
5. **Phase GREEN**: minimal impl, one REQ at a time, in dependency order.
6. **Phase VERIFY**: the root verifies behavior, updates status and anchors on evidence, and keeps local work local. Push only when authorized, with tests and fixes together and exact-head CI. Reviewers report, never write.
7. Name the test framework from the stack (vitest, jest, pytest, go test, rspec, xctest, etc.); add Phase 0 if none exists.

**Informal proposal ≠ formal Plan Mode.** Preserve an already approved formal plan. If only a proposal exists, present it for formal approval without replanning.

**Legitimate skip:** only if the user, after seeing a plan proposal, explicitly says "skip plan mode" or "no plan". Record that scoped instruction. No verification, delivery or security gate is waived.
