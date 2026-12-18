# Spec-Driven Development

Turn rough product ideas into structured specifications. Keep the spec honest as the project grows. The spec is the single source of truth for **what the product does and why**.

**Route:** with no arguments show help only. Otherwise use the dispatch table below and follow only the selected guidance. `spec-driven-development` owns REQ format, mode transitions, test discipline and templates; read the relevant references when that work begins.

## Execution ownership (binding)

Every sub-command stays in the current root session. The root retains Read/Write/Edit/Bash and Git ownership. For `init` and `clean`, invoke the named enforcement skills inline; never dispatch `spec-reviewer` or `doc-updater` agents to mutate the project.

## When the user types `/sdd` with no arguments

Print this help screen and exit. Do not invoke any sub-command.

```
sdd — spec-driven development

USAGE
  /sdd                              Show this help
  /sdd <subcommand> [arguments]     Run a subcommand

SUBCOMMANDS
  init [idea]            Bootstrap a new project (greenfield) OR derive a spec
                         from existing source (import). Re-running while
                         the active .init-triage.md has open items resumes triage.
  edit <domain>          Add or modify requirements in an existing domain.
  add <domain>           Create a new domain in an existing spec.
  clean                  Refactor a rotted spec. Mode-aware. Flags:
                           --scope=all (default) | --scope=diff
                           --interactive | --auto | --unleashed
  mode <name>            Set autonomy mode: interactive | auto | unleashed
                         (no arg prints current mode).

MODES
  interactive  (default)   Agent confirms every fix.
  auto                     Auto-fix CRITICAL+HIGH+MEDIUM; defer LOW.
                           JUDGMENT → triage file (sdd/spec/.review-queue.md
                           nested, sdd/.review-needed.md flat legacy).
  unleashed                Auto-fix everything including LOW + JUDGMENT
                           (conservative). Refuses to run on enforce_tdd: false.

  Project mode is stored in the layout-resolved config.yml.
  clean's explicit mode flag overrides it for that invocation only;
  conflicting mode flags are rejected. /sdd mode changes the saved mode.

WORKFLOW
  /sdd init              Bootstrap once per project.
  Triage drains          Resolve every open item via Resume Mode.
  /sdd edit/add          Iterate on the spec as features land.
  PR-boundary review     spec-reviewer + doc-updater fire automatically.
  /sdd clean             Run periodically (or after rotted spec is detected).

FILES
  sdd/                   The spec. Nested layout: sdd/README.md + sdd/spec/
                         (per-domain .md + glossary.md + constraints.md +
                         changes.md + .review-queue.md + config.yml). Flat legacy:
                         sdd/*.md at the top level.
  documentation/         The how. Nested layout: documentation/README.md +
                         documentation/lanes/ (architecture, api-reference,
                         configuration, deployment, security, troubleshooting)
                         + documentation/decisions/. Flat legacy: flat files
                         under documentation/.
  pending.md             TODOs / known gaps not yet ready to be REQs.

For full workflow details: invoke the spec-driven-development skill.
```

## When the user types `/sdd <subcommand>`

Parse `$ARGUMENTS`. Match the first token and dispatch:

| Sub-command | Skill to invoke |
|---|---|
| `init [idea]` | `sdd-init` skill |
| `clean [--scope=...] [--mode-override]` | `sdd-clean` skill |
| `edit <domain>` | `spec-driven-development` skill (§ /sdd edit) |
| `add <domain>` | `spec-driven-development` skill (§ /sdd add) |
| `mode [name]` | `spec-driven-development` skill (§ /sdd mode) |

For `init` and `clean`, the sub-command skills reference `spec-driven-development` for format, Status and templates. `sdd-clean` alone owns cleanup's eight-stage order; enforcement skills supply checks, not another loop. Clean is a repair workflow, not an audit: fix and verify findings across spec/docs/anchors. Unresolved debt blocks stage/task completion and the final push; logging or relocating it is not resolution. --unleashed applies all severities and conservative judgment repairs without per-fix confirmation. Debt-free cleanup ends with its authorized current-branch push and immediate turn end. CI follows repository triggers; boundary review requires an open PR to `main`/`master`/`develop`. Never create a PR, dispatch CI or launch reviewers inside cleanup; post-push qualification is separate. A continuation resumes unfinished local stages; explicit stop survives automatic reminders and delayed results.

Unknown sub-command: print the help screen, exit.

## Hard gates (apply before any sub-command runs)

1. On a new invocation, `git status --porcelain` must be empty; refuse otherwise. A same-run continuation uses its existing manifest and known owned edits, reconciling unrelated changes without overwriting them; it is not a fresh invocation.
2. If sub-command is `clean` or `mode`: `sdd/` must exist; otherwise tell the user to run `/sdd init` first.
3. If sub-command is `init` and `sdd/` already exists: enter Resume Mode if the layout-resolved triage file (`sdd/spec/.init-triage.md` nested, `sdd/.init-triage.md` flat) has open items, else inform the user `/sdd init` has already run and suggest `/sdd edit` or `/sdd add`.

The skill body owns everything else.
