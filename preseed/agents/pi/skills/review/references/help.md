## No-scope help

With no valid scope (`--all` or `--diff`, including `--scope=all` and `--scope=diff` aliases), print the help below and exit. Run no phases - the scope flag is mandatory.

```
review - comprehensive multi-perspective codebase review

USAGE
  /review                                    Show this help
  /review --all  [flags] [scope]             Review the entire codebase
  /review --diff [flags] [scope]             Review the current diff vs base

FLAGS
  --all          Review the entire codebase. Phase 2 subagents run with
                 scope=all; doc-enforce and tdd-enforce run their full
                 manifests against every file. Heavier but exhaustive.
  --diff         Review only changes against the PR base (resolved via
                 gh pr view --json baseRefName, falling back to origin/main).
                 Phase 2 subagents run with scope=diff. Faster, ideal during
                 active feature work before opening a PR.
  --deep         Add Phase 3: behavioral verification of SDD requirements
                 against their implementation. Spawns ceil(N/15) parallel
                 deep-reviewer subagents that read each REQ's ACs + impl +
                 tests and judge whether the code actually does what the AC
                 describes. Expensive - a periodic audit, not a per-PR pass.
  --verify-high  After the Reality Filter (Phase 6), verify surviving HIGH
                 and CRITICAL findings except DEEP-only ones, only
                 with authorized external access and an available
                 tool. Adds Phase 7. Cost-bounded at 2 calls total.
                 Degrades gracefully (skips) when no such surface exists.
  [scope]        Optional free-text scope hint passed to every review
                 subagent. Narrows focus within the chosen --all/--diff mode
                 (e.g., "focus on src/routes/").

EXAMPLES
  /review --all                       Full whole-codebase structural review
  /review --diff                      Quick structural review of in-progress changes
  /review --all --verify-high         Full review with external verification (if available)
  /review --diff --verify-high        Same, narrowed to the current diff
  /review --all --deep                Full review + behavioral verification of all REQs
  /review --diff --deep               Behavioral verification of REQs touched by the diff
  /review --all --deep --verify-high  Kitchen sink
  /review --diff src/routes/          Diff review narrowed to one directory

PHASES
  1   Argument parse + run directory
  2   Parallel subagent dispatch (security, architect, code-reviewer,
      refactor-cleaner, tdd-guide, doc-updater)
  3   REQ behavioral verification (only when --deep)
  4   Cross-reference + dedup
  5   AD filtering against documentation/decisions/README.md
  6   Reality Filter (Q1-Q6)
  7   Root-owned external LLM verification (only when --verify-high AND a surface exists)
  8   Interactive root-owned triage
  9   Root-owned save + append to sdd/.review-decisions.md
  10  Root-owned AD updates + tech-debt GitHub issues
  11  Plan entry for Fix decisions

OUTPUT
  Each run writes to /home/user/Temporary/Review/<timestamp>/, with
  /home/user/Temporary/Review/latest symlinked to the most recent run.

SIBLINGS
  /sdd clean            Rescue a rotted SDD spec
  /sdd clean --all      Same, full corpus
  /sdd clean --diff     Same, diff-scoped
```
