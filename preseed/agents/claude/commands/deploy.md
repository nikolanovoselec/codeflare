# Deploy

Qualify the exact commit, deploy through the repository’s approved workflow, and verify the live target.

## Arguments

$ARGUMENTS can be:
- `integration` (default) — deploy to integration environment
- `production` — deploy to production environment

## Shell execution (applies to every step)

When context-mode is active, use `mcp__context-mode__ctx_execute` for shell commands or `mcp__context-mode__ctx_batch` for a batch of command strings. Otherwise use Bash. Follow the same approval and execution rules in both paths.

Check each command’s result before proceeding. A batch can report an earlier nonzero exit, a signal or commands that never ran. Search results alone do not prove deployment success.

## Instructions

1. Resolve the repository, exact commit and target. Present pending changes and any automatic deployment effects. Confirm the release before the first write, and require explicit authorization for Production.
2. Push the authorized branch only if needed. Honor the repository’s branch protection and review workflow. If the push starts the intended deployment, monitor that run rather than dispatching again.
3. Qualify the exact commit through required review and CI. Match CI by repository, workflow, branch and SHA; branch-only results do not qualify. Cancel only specifically identified superseded CI runs when authorized. If there is no eligible PR, use the existing exact-commit check path, including fail-closed inline CI where supported. Use the approved background monitor; do not block the main session on CI.
4. Use the existing approved deployment workflow for that commit and target, with `deploy-credentials` for account and credential routing. Required checks must pass before deployment steps run. Before dispatch with inline CI, verify that the approved workflow binds the run to the confirmed commit. If it cannot, stop without dispatching. Without an approved path, report what is missing; do not switch to a local build or unpinned Wrangler, another target, or a new credential.
5. Verify the workflow outcome and deployment identity, then read the approved hostname and check the intended content or health contract. Report workflow success separately from live verification.
