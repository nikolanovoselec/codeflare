---
name: sdd-init
description: "Bootstrap SDD from an idea or existing source, or resume open import triage."
version: 1.2.0
---

# /sdd init — bootstrapping a project

## Execution ownership (binding)

`/sdd init` is a root-session mutation workflow in every mode. The root performs discovery and enforcement inline, writes the scaffold with its own file tools, and owns the scaffold commit. Never spawn PR-boundary `spec-reviewer` or `doc-updater` agents to create or repair the scaffold.

## Select once, before writing

Require a clean checkout and resolve the layout. Use `sdd/spec/` for new or nested projects; for legacy flat projects resolve config, triage, domains and changelog under `sdd/`. Resolve links from the installed `sdd-init` directory, not the target repository. Never restart a scaffold during transition.

1. Existing `sdd/`: apply the abort and Resume rules below. No scaffold reads. Before a decision changes a REQ, follow `spec-driven-development` → Requirements, including its canonical exemplar, anchor checks and the transition status defaults below.
2. Existing source without `sdd/`: select [Import Mode and behavioral enumeration](references/import.md) before drafting. Carry its complete evidence table and triage into the shared scaffold. For a confirmed fresh start, follow the greenfield path instead.
3. Greenfield or approved import: read [shared scaffold](references/scaffold.md) and `spec-driven-development` → Requirements and Templates. Before draft acceptance and emission use [documentation lanes and audit](references/documentation.md) to select evidenced lanes. No unapproved write.
4. After emission, require both programmatic gates (7a then 7b), their evidence, and inline `spec-enforce` then `doc-enforce` to clean before the scaffold commit. Stop on missing or failing evidence. Resume only from verified state.

## Aborts

- `sdd/` already exists with no open triage items → abort, point user at `/sdd clean`.
- `sdd/` exists with open triage items → enter Resume Mode.

**Status default for imported REQs:**
- `enforce_tdd: true` — Implemented behaviour with legitimate manual verification may be `Implemented`; missing automated coverage for manual ACs never implies `Partial`. Apply the REQ-ID/anchor-parity test rule only to non-manual ACs, including in mixed REQs. CQ-SOURCE always validates declared anchors; markers and method links are not passing evidence.
- `enforce_tdd: false` (Import Mode default) — Status defaults `Implemented` unconditionally when source exists AND the AC's `<!-- @impl: ... -->` anchor resolves. The project has opted out of test-based verification at import time; demoting every imported REQ to Partial would falsely brand the spec 65%+ incomplete. Each `sdd/spec/{domain}.md` file (per domain, not the top-level `sdd/README.md`) receives a single footnote `_Verification: code-only (no automated coverage)._` at the bottom. Per-REQ `Notes:` are not used for this signal. CQ-SOURCE still runs and flags claims whose anchors don't resolve — those become triage entries.

This rule applies during Import Mode and Resume Mode while `transition: true`. After transition closes, the normal `enforce_tdd` interaction in `spec-enforce-truth` governs Status assignment.

## Resume Mode — picking up where you left off

Re-invoking `/sdd init` on a project with open triage items enters Resume Mode.

1. **Working tree must be clean** (`git status --porcelain` empty). Refuse if not — Resume Mode commits per decision and would mix WIP edits with triage commits.
2. **Sanity-check transition state.** If `transition: true` is missing from `sdd/spec/config.yml` but open items exist, restore quietly. If `transition: true` is set but `sdd/spec/.init-triage.md` is unreadable, abort with a recovery hint.
3. **Print a mode-auto notice** when `sdd/spec/config.yml` says `mode: auto`: Resume Mode is always interactive; auto suspends for this run and resumes after the queue drains.
4. **Surface one item at a time** with **refreshed** Context (re-read source, re-check git log, re-fetch related PRs — the codebase may have evolved). User picks one of:
   - `accept` the recommendation → fold into the relevant REQ
   - `correct` it → free-form prose; agent folds purpose into REQ Intent and behavior into AC bullets named in the entry's `**Target REQ:**` field (no re-inference)
   - `lost` → one-line Reason required; the related REQ (if any) gets `Notes: intent lost during SDD transition - see TRIAGE-{NNN}`
   - `skip` → stays open, advance to next
   - `quit` → exit; prior decisions are already committed per-item

Only `accept` and `correct` promote anything to the official spec. Each resolved decision is its own commit with exactly one of two subjects: `accept` and `correct` use `[sdd-init] resolve TRIAGE-{NNN}`; `lost` uses `[sdd-init] mark lost TRIAGE-{NNN}`. `skip` writes no commit, and `quit` creates no synthetic decision commit.

**Transition-closure step** after every resolved/lost decision. When zero `**Status:** open` remain:
- `transition: true` is cleared from `sdd/spec/config.yml`
- A closure entry appends to `sdd/spec/changes.md` (e.g., `SDD transition complete. {Total} triage items resolved ({R} accepted, {C} corrected, {L} lost).`)
- `enforce_tdd` is NOT changed (user flips manually when ready)
- `sdd/spec/.init-triage.md` is preserved as the transition audit record
- Agent enters Plan Mode for the first feature work on top of the now-real spec

## Tool surface compatibility (binding for every `/sdd` sub-command)

Use the native tools available in the current runtime. Every phase MUST work when context-mode is absent.

- **Behavioural contract is tool-agnostic.** Skill describes WHAT, not WHICH shell wrapper.
- **Discovery commands** (e.g. `gh pr list --state all --limit 200`, `git log --follow`, full-tree scans, `npm view <pkg> peerDependencies`) run through Bash/Grep/Glob/Read in runtimes without context-mode. Extra output-management tools are optional helpers, never required.
- **File writes always use Write/Edit.** Never construct durable file contents inside shell heredocs unless explicitly writing a throwaway intermediate.
- **Scaffold-only lockfile carveout** (`npm install --package-lock-only --ignore-scripts --no-audit --no-fund` and equivalents) is permitted as a resolution-only call at scaffold time by the `no-local-builds` rule.

## Post-init hard gate: Plan Mode

After `/sdd init` (greenfield OR transition closure on the last triage item), the next action MUST be entering Plan Mode (Claude Code: `EnterPlanMode`). Hard gate. "build now" / "go" / "execute" never authorize skipping. See the `spec-driven-development` skill § Plan Mode integration for the plan structure (RED → GREEN → VERIFY).
