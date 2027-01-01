---
name: safe-local-checks
description: "Lint: shellcheck, GitHub workflow actionlint; parse syntax, Node tests, Vitest."
---

# Safe local checks

Use this skill for bounded local static, syntax or explicit test-file checks and managed Operator packaging. This managed wrapper is the only permitted route for local tests in a session container. Except for the fixed `operator-build` mode, builds, package test scripts, type checks, dependency-graph analysis, installs, servers, and watch processes remain CI-only regardless of deployment resource allocation.

Managed Node and Vitest checks leave the shared runtime compile cache alone. Remove disposable fixtures after use; do not purge prewarmed runtime files.

## When it is useful

- After editing JavaScript modules, run `syntax` to catch parser errors quickly.
- After editing TypeScript or TSX, run `ts-syntax` on the touched files using existing repository-local or image-baked `esbuild`.
- After editing JSON, YAML, shell scripts, package locks, or Pi preseed files, run the matching parse or consistency mode.
- Run one lightweight check at a time (explicit Node unit-test files or one Vitest file). Tests run at low priority (`nice +10`); keep heavy suites in CI.
- Run an existing repository-local analyzer, or its approved image-baked copy when no local copy exists, on changed paths or its full-project read-only scope before pushing when lint feedback would help.
- Do not use this capability for package test scripts, broad integration tests, project build scripts, type checks, Knip, final verification, or dependency installs; those belong to CI.

## Managed runner

Run the seeded wrapper from the repository being checked. For JavaScript analyzers, resolution prefers the nearest existing `node_modules/.bin` copy, searching upward only through that repository's root. If no local analyzer exists, Oxlint, Biome and Prettier may use only their fixed image paths: `/opt/codeflare/oxlint/node_modules/.bin/{oxlint,biome,prettier}`. Compatible updated images preinstall these three analyzers and both parser libraries (`yaml` and `esbuild`). ESLint is repository-only: without an existing local installation, the wrapper refuses and never substitutes another analyzer. Older or incompatible images may lack a required tool; the wrapper fails closed rather than installing it on demand. If neither a local nor an approved image analyzer is available, report the check as unavailable and rely on CI—never install it locally. The wrapper does not search arbitrary ancestors or `PATH`, accept environment-configured tool roots, or download packages.

```bash
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs oxlint [paths...]
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs eslint [paths...]
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs biome check [paths...]
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs prettier --check [paths...]
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs syntax <file...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs ts-syntax <file...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs json <file...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs yaml <file...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs shell-syntax <file...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs shellcheck <file...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs actionlint <workflow...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs node-test [--tail=N] <file...>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs vitest [--tail=N] [--node-suite] <file>
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs lock-consistency [package-lock.json...]
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs pi-preseed
```

Pi path equivalent:

```bash
node ~/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs <mode> [...]
```

## Modes

- `syntax`: runs Node `--check` for JavaScript/module files.
- `ts-syntax`: parses JS/TS/JSX/TSX with repository-local `esbuild` when present, otherwise the exact image-baked parser; no type checking and no output files.
- `json`: parses repository JSON files.
- `yaml`: parses repository YAML with repository-local `yaml` first, otherwise the approved image-baked copy.
- `shell-syntax`: checks Bash syntax with `bash -n`. Use `shellcheck` for shell mistakes such as unquoted expansions. It ignores shell configuration and does not follow external sources.
- `actionlint`: checks GitHub Actions workflow structure and expressions, including Codeflare’s `$/` references. Use `yaml` for parsing alone. It does not run extra linters on embedded shell or Python. CI owns final verification.
- `shellcheck` and `actionlint` require the image binaries. Pass only named repository files, no flags, directories or globs. They run one file at a time at `nice +10`, stop on the first failure and share a 15-second deadline per invocation. Exit `124` means timeout, not success. If unavailable, use CI; never install a substitute.
- `node-test`: runs the explicitly named test files with Node's test runner. Without a repository the current directory is the boundary.
- `operator-build <tested-source-sha256>`: only for an authorized Dispatcher build. Follow `operator-authoring` → `references/verify.md` in the project directory. The pinned image compiler packages the tested TypeScript entry and descriptor as data in a fresh directory, without Git or a project build script. No install or activation. No other arguments.
- `vitest`: runs one exact file in one matching project using the repository’s config. The wrapper prefers the owning package’s contained Vitest (including a contained hoisted copy if the package declares Vitest); otherwise it uses the pinned image bundle, with one worker, serial tests, no watch, and no coverage. Run from the directory owning the Vitest configuration. Use `--node-suite` from the repository root to select its existing `vitest.node.config.ts`. No arbitrary runner flags or runtime installs. The `/opt/codeflare/npm-tools` bundle also resolves missing `typebox` imports, including `typebox/value`, in configs and tests. Project copies take precedence. Other plugins and dependencies must resolve in the project.
- In either test mode, put `--tail=N` before the file(s) to see the last 1–200 lines (at most the last 64 KiB of combined runner output). It preserves the runner exit status on normal completion; if the runner or output drain exceeds the deadline, it returns `124`. Do not pipe the command through shell `tail`.
- `lock-consistency`: checks npm lockfile root dependency mirrors, exact pinned entries, tarball URL/version shape, and SHA-512 integrity. Defaults to `package-lock.json`.
- `pi-preseed`: checks Codeflare Pi preseed package lock consistency, `entrypoint.sh` required package specs, and generated seed embedding.
- `oxlint`, `eslint`, `biome check`, `prettier --check`: run existing analyzers through the bounded wrapper, preferring repository-local copies; among these, Oxlint, Biome and Prettier have fixed image fallbacks; ESLint requires a repository-installed copy.

Examples:

```bash
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs shellcheck entrypoint.sh
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs actionlint .github/workflows/test.yml
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs node-test host/__tests__/npm-platform-pruning.test.js
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs json package.json preseed/agents/pi/package.json
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs lock-consistency package-lock.json preseed/agents/pi/package-lock.json
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs pi-preseed
node ~/.claude/skills/safe-local-checks/scripts/safe-local-check.mjs ts-syntax scripts/patch-pi-plan-mode-tool-policy.mjs host/__tests__/safe-local-check.test.js
```

## Safety envelope

The wrapper:

- permits full-project scope for JavaScript analyzers only; prefer changed files on one vCPU;
- resolves JavaScript analyzers only from the repository's existing `node_modules/.bin` tree, then the fixed image path for Oxlint, Biome or Prettier when no local copy is installed; ESLint remains repository-only;
- runs external analyzers at low priority and stops the complete process group after at most three minutes;
- rejects mutation, watch, output-file, cache-writing, and analyzer-concurrency flags;
- rejects repository-file modes that target paths outside the repository;
- runs Node tests only from explicit canonical repository file paths;
- never installs or downloads a package.

Biome is limited to `check`. Prettier requires `--check`. Syntax mode runs Node's parser against each named file within one shared deadline. `ts-syntax` and `yaml` use repository-local `esbuild` and `yaml`, respectively, first, then resolve only those parser libraries within the fixed image roots: `/opt/codeflare/npm-tools/node_modules` for esbuild and `/opt/codeflare/oxlint/node_modules` for YAML. No arbitrary package names or module roots are accepted. Both fail closed when neither approved parser copy is available.

## Verification boundary

Read the diagnostics and exit status. Fix reported issues, then rerun the same check. A missing tool, timeout or skipped check is not a pass.

Treat output as supplemental preflight evidence only. Focused test results provide local behavioral evidence but never replace broader required CI, type checks, Knip, or builds. One vCPU is supported by the serial settings, but slow or memory-heavy suites, including workerd-backed tests, can still need hosted CI. Report exactly what ran and reserve final verification claims for CI.

Invoke the wrapper as a standalone command (optionally after one `cd`); shell composition and redirection are blocked. Direct analyzer commands remain blocked so the resource envelope cannot be skipped. The user-created, consume-on-use `/tmp/local-build-bypass` remains the only exceptional route; never create it yourself.
