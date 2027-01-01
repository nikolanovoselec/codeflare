# CI/CD & Testing

GitHub Actions workflows, test verdicts, deployment pipeline, security-probe methodology, and load-testing methodology.

**Audience:** Developers, Operators, Security reviewers

**Owns:** workflow triggers, permissions, job topology, gates, artifacts, suite methods, thresholds and interpretation limits. **Does not own:** product capacity guarantees, API limits, security-control policy, operator promotion/rollback, private environment values or Pi review-session mechanics.

## Contents

- [Workflow Catalogue](#workflow-catalogue)
- [Merge and Promotion Gates](#merge-and-promotion-gates)
- [Deployment Pipeline Contract](#deployment-pipeline-contract)
- [Pull Request Verification](#pull-request-verification)
- [Security Probes](#security-probes)
- [Load Testing](#load-testing)
- [Test Suite Catalogue](#test-suite-catalogue)
- [Requirement and Source Map](#requirement-and-source-map)
- [Related Decisions](#related-decisions)
- [Related Documentation](#related-documentation)

<a id="cicd-github-actions"></a>
## Workflow Catalogue

GitHub repository settings separately enable secret scanning with push protection and Dependabot security updates; source cannot prove live settings.

### Repository supply-chain acceptance

Read-only manual method for [Scorecard assessment](../../sdd/spec/operations.md#req-ops-009-supply-chain-security-monitoring) and [repository controls](../../sdd/spec/operations.md#req-ops-169-repository-supply-chain-controls). Do not trigger workflows or change repository settings to produce evidence.

1. Inspect the Scorecard workflow's main-push and weekly triggers, then inspect existing runs for completed push and scheduled executions. Missing executions are unavailable evidence; configured triggers alone are not execution receipts.
2. Find the corresponding Scorecard analysis in GitHub Security, matching its repository, commit and tool identity. PASS requires the uploaded analysis, not merely an upload step present in YAML.
3. For REQ-OPS-169, read repository security settings: secret scanning, secret-scanning push protection and Dependabot security updates are explicitly enabled. A disabled value fails its check; an absent/permission-hidden setting is BLOCKED, never assumed enabled.

Retain run/analysis identifiers and observed setting states in existing PR/CI evidence or the applicable audit commit. These manual observations do not replace the linked default/non-default dispatch-routing tests or authorize another scan.

### Dependabot Configuration

Dependabot runs weekly against `develop` for `/`, `/.github/npm-tools/wrangler`, `/image/oxlint`, `/web-ui`, `/host`, `/landing` and `/openvscode/agent-sidebar`, plus Docker and Actions. Npm cooldown is seven days by default and thirty for majors; Docker/Actions use their supported seven-day default. <!-- @impl: .github/dependabot.yml::updates --> Root npm owns application Wrangler; the dedicated workflow Wrangler manifest/committed lock owns Container Image's privileged pin and is installed by `npm ci`. Stress Test does not install Wrangler or mutate deployment state.

Node Docker major proposals are ignored; Node LTS migration is manual, not an automatic move to Current.

| Workflow | Trigger | Contract |
|---|---|---|
| `deploy.yml` | Green main-push PR Checks `workflow_run`; manual four-target dispatch, registry selector, optional `verified_run_id` | Exact-head/tree reuse or inline checks, prepare → parallel asset/image jobs → deploy → outcome; no Gate 1 fixture dispatch |
| `container-image.yml` | Reusable call from Deploy | Input-hash/weekly identity; provenance-verified digest reuse or fresh build/smoke/scan/SBOM/push |
| `sign-release.yml` | Published GitHub release; existing-tag recovery dispatch | Main-reachable semantic tag, deterministic archive/checksum, keyless signatures and provenance |
| `test.yml` | PR to main/develop, main push, merge_group, manual/reusable call | Parallel path-filtered lanes, fail-closed report/coverage/completeness and required `test` summary |
| `cleanup-pr-caches.yml` | :17 and :47 UTC every hour | Remove closed PR merge caches and superseded `main`/`develop` caches by ID. The scheduled job uses default-branch code with `actions: write`, `contents: read` and `pull-requests: read`. |
| `nightly-pr-checks.yml` | Daily 03:30 UTC | Full reusable matrix under distinct identity, not a Deploy-authorizing event |
| `promotion-source.yml` | PR to main/master | Required canonical-repository exact `develop` head check (REQ-OPS-036) |
| `zizmor.yml` | Workflow-surface PR/main-push and manual | SARIF history; required blocking audit is separately inside PR Checks |
| `codeql.yml` | Main push, main/develop PR, Monday 06:00 UTC | JavaScript/TypeScript analysis; vendored Impeccable scripts excluded from wholesale upstream analysis (REQ-OPS-019) |
| `fuzz.yml` | Main/develop PR, Sunday 04:00 UTC, manual | 50,000 fast-check iterations, shared bounded installer (REQ-OPS-018) |
| `scorecard.yml` | Main push, Monday 06:00 UTC, manual | Default-branch posture/SARIF; non-default dispatch is explicit successful unsupported-ref no-op |
| `pentest.yml` | Monday 05:00 UTC, manual | Six external lightweight probes, normalized production-environment target and issue reporting |
| `stress-test.yml` | Manual | Read-only target setup, then selected mutating k6 integration workloads; opposite mode prerequisites make `all` unsuitable |
| `bump-shadow-pins.yml` | Monday 06:00 UTC, manual | Governed non-Dependabot release pins and coupled artifacts |

**Registry bypass:** `registry: dockerhub` uses the same Deploy/Image workflows rather than a duplicate. It requires the private registry credentials and a public pullable repository after first push. The scan preparation frees runner disk, preserves the target image and prunes dangling layers. The owning workflows pin runner images and support explicit `RUNNER` overrides rather than a floating default.

### Stock pi-web pin

Dependabot owns the dedicated `/image/pi-web` npm manifest and consumer lock; Shadow Pins does not update it. After `npm ci`, PR Checks run `node prepare-client.mjs` in `image/pi-web`; the Pi-enabled image build runs it in `/opt/codeflare/pi-web`. Review this client patch against the new artifact before qualifying a pin change. The packaged image exercises stock transcript interchange against the installed Pi SDK. PR Checks separately exercise the production supervisor, live stop-and-switch with an isolated Host and native TUI, and the shipped Classic launcher ([PR Checks workflow](../../.github/workflows/test.yml)). The fixtures do not publish images or configure a hosted workspace. Use [Pi Chat handoff acceptance](terminal-and-ide.md#pi-chat-handoff-acceptance) for complete image entrypoint, UI, and workspace evidence.

The Chromium smoke checks that the [Vibe composer controls](../../sdd/spec/agents.md#req-agent-316-vibe-loop-and-goal-composer-controls) fit and are reachable at phone width. It does not publish screenshots by default. For visual work, set `CI_PI_WEB_COMPOSER_SCREENSHOTS` to an output directory when running the fixture in an approved browser environment.

### Shadow-pin ownership and mutation boundaries

The [Shadow Pins workflow](../../.github/workflows/bump-shadow-pins.yml) owns context-mode, graphify, checksum-backed binaries/uv, shared npm tools and agent CLIs, Browser Run MCP's dedicated lock, Pi preseed pins, Impeccable, code-server/Code gitlink, official Claude extension, Antigravity, Herdr, actionlint and zizmor. Image/CI matrices also cover Go, Rust, GitHub CLI, rclone/gRPC/compress, k6, Trivy and governed CI Node patches; security matrices own image overlays and explicit override/floor pins. <!-- @impl: scripts/ci/update-shadow-image-pins.mjs::IMAGE_PIN_IDS --> <!-- @impl: scripts/ci/update-npm-security-pins.mjs::SECURITY_PIN_OWNERS -->

Eligible validated candidates use separate PRs. A source check is not a successful release-job run.

For every newer Pi runtime, [REQ-OPS-020 AC6](../../sdd/spec/operations.md#req-ops-020-shadow-pin-version-bump-automation) requires `agent-clis` to prepare the candidate and run the [SDK and CLI preview tests](../../preseed/agents/pi/test/session-preview.test.mjs) offline before the existing-branch check. **Pi CPU patch qualification failed** identifies the version and phase. For preparation failures, inspect the first error and compare the candidate’s SDK and CLI source with the reviewed hashes and [preview transforms](../../scripts/pi-session-preview.mjs). For behavior failures, check both complete and prefix-trimmed histories. Do not refresh hashes alone, skip the tests or publish the candidate on failure. <!-- @impl: .github/workflows/bump-shadow-pins.yml::agent-clis -->

A compatibility failure stops that candidate before push and marks the workflow red ([REQ-OPS-020](../../sdd/spec/operations.md#req-ops-020-shadow-pin-version-bump-automation)). Check the Actions error for the component and candidate version, then inspect that job’s failed step. Other matrix candidates still run. No newer release, an existing branch or a deliberate review deferral is not a compatibility failure.

Before pushing, the workflow runs the image patchers on both locked [context-mode](../../scripts/patch-context-mode-bundles.mjs) copies and on [Chrome DevTools MCP](../../scripts/patch-chrome-devtools-timeouts.mjs). The [rclone source probe](../../scripts/ci/rclone-bookkeeping-source.py) rejects a candidate that differs from its reviewed source before downloading anything. Review the source digest and both transforms before retrying. Codex Fast, Evaluate, Open TUI and Web Access use the image’s Pi loader check inside the [isolated qualification job](../../scripts/ci/qualify-pi-extension.sh).

Strict numeric semver comparison skips older/equal cooldown candidates and fails malformed candidates before branch mutation ([REQ-OPS-033](../../sdd/spec/operations.md#req-ops-033-lock-backed-npm-bump-coherence)). Npm jobs update the owning manifest and use `scripts/regenerate-npm-package-lock.mjs` with lifecycle scripts disabled and bounded integrity corrections. All eight Claude platform packages match the exact CLI manifest pin (REQ-OPS-054). Pi bumps align direct dependency/override, both owning runtime manifests/locks, installation specifications and embedded seed (REQ-OPS-025). Flattened installed npm layout is not the committed seed layout.

Checksums resolve authoritative release digests or deliberately invalidate the previous checksum for review. SilverBullet verifies the archive and served version before atomically updating the Docker pins and vendored native worker. Cross-major releases are deferred for manual migration qualification ([REQ-OPS-032](../../sdd/spec/operations.md#req-ops-032-silverbullet-coupled-release-automation)). <!-- @impl: .github/workflows/bump-shadow-pins.yml::silverbullet --> Actionlint resolves `checksums.txt`; Dependabot does not discover its separate version and checksum data. Zizmor/actionlint, governed CI Node/Trivy versions and rclone CI archive pins read one validated `.github/workflow-tool-pins.json`; bumping that data file avoids workflow-write permission (REQ-OPS-041). <!-- @impl: scripts/ci/workflow-tool-pins.mjs::readWorkflowToolPin -->

Top-level permission is `contents: read`; only branch/PR-writing jobs elevate to `contents: write` and `pull-requests: write`. `pi-extensions-discover` remains read-only. Herdr and workflow-tool bumps do not rewrite workflows ([REQ-OPS-055](../../sdd/spec/operations.md#req-ops-055-herdr-release-integration)). Herdr packaged-image qualification checks the exact version from committed provenance ([REQ-OPS-174](../../sdd/spec/operations.md#req-ops-174-packaged-herdr-runtime-conformance)). Checkouts use `persist-credentials: false`; pushes authenticate explicitly and public branch probes use unauthenticated `ls-remote`.

Pi extension qualification uses a GitHub token limited to `contents: read`. For forward bumps, trusted steps record the selected version and file digests before running candidate code in a container without runner credentials or a writable checkout mount. Passing forward-bump qualification uploads a candidate receipt; a no-op uploads a skip receipt with only package, base, and the skip flag. Qualification failures upload neither. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions -->

For forward bumps, the publisher reconstructs the bump and seed from the same base without installing the candidate. It validates a [Goal skip receipt](#shadow-pin-goal-no-op-record-inspection) without reconstructing a bump. A missing or mismatched receipt blocks that package. For a missing receipt, check qualification and receipt upload for the same package and run attempt first. If a publisher needs a retry, choose **Re-run all jobs** so qualification and publication use the same attempt. Do not reuse a receipt from an earlier attempt. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions-publish -->

The code-server job validates release versions, extracts/cross-checks artifact package/product commit and Code version, derives the embedded Code source commit from the immutable gitlink, and invalidates the checksum. Validated metadata enters quoted environment variables, never shell source (REQ-OPS-027).

Pi extension discovery reads the owning preseed manifest except context-mode and the separately managed Pi runtime. The installed `pi-mcp-adapter` and managed Todo Loop use that matrix, not separate updaters. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions-discover --> Each package qualifies independently. Its publisher validates the matching receipt, updates the pins, and regenerates the seed. Plan Mode, [Goal](../references/pi-packages.md#goal), and Subagents candidates must pass their respective exact-version transforms before the update PR opens.

When no newer Goal release is eligible or its bump branch already exists, the qualifier checks the existing locked Goal instead. Verify the archive identity, behavior suite and offline cache replay under both the prewarm and runtime Pi CLIs for the same package and run attempt. Both load the transformed prewarm Goal entrypoint. A no-op receipt cannot publish a bump. If qualification fails, the receipt is not uploaded; diagnose the qualifier first when the publisher reports a missing artifact.

Plan Mode releases without a reviewed archive are deferred before branch creation. If an archive is present, a mismatch with the candidate lock's version or SHA-512 fails the bump before installation or publication. Source-layout drift fails the candidate instead of opening an unverified pin PR. Before publishing a Plan Mode bump, the job runs policy fixtures for the candidate version and verifies that its installed entrypoint loads in locked Pi. Todo Loop uses the same lock-backed path and must pass its version- and source-guarded default-pause transform. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> Candidate-transform acceptance remains qualified by [REQ-OPS-025](../../sdd/spec/operations.md#req-ops-025-pi-preseed-bump-artifact-coherence), not by version prose in this reference.

A Smart Compact, Smart Memory or Smart Session bump must pass the image transform and the disposable Block, SQLite and navigation suite with all three packages locked. [Qualification diagnostics](../../sdd/spec/operations.md#req-ops-178-smart-compact-qualification-diagnostics) keep both output streams inside the suspended Actions command region. On failure, a trusted error then names the candidate and `scripts/patch-pi-smart-compact-repair.mjs`. Count a rejection as a sole-entrypoint failure only when the isolated log identifies that check. A version, digest or behavior-suite failure also blocks receipt upload and publication but does not prove the entrypoint check failed. <!-- @impl: scripts/ci/qualify-pi-extension.sh::pi-smart-compact -->

Impeccable's one-minute no-container PR probe verifies pinned source, compiles the exact raster/wait logic into probes, reproduces upstream regressions, and verifies idle-grace/no-symlink fixes. Deployment still compiles and tests the complete binary before publication. Shadow Pins defers unreviewed skill versions until the bundle and its image-owned engine are qualified together. <!-- @impl: .github/workflows/bump-shadow-pins.yml::impeccable -->

Pi Web’s npm pin is owned by [Dependabot](../../.github/dependabot.yml), which checks `/image/pi-web` weekly against `develop`. The packaged Pi Web lanes verify the locked package with Codeflare’s pinned Pi, including startup, handoff, and composer behavior. <!-- @impl: .github/workflows/test.yml::pi-web -->

Pi Web’s read-only shadow-pin job skips an absent or non-forward candidate without reporting qualification. For an eligible release it installs the candidate with lifecycle scripts disabled and runs the production preparer with only the expected version changed in memory. Drift in replacement sites or required stock helpers fails before client writes. <!-- @impl: image/pi-web/prepare-client.mjs::replaceReviewed --> <!-- @impl: image/pi-web/prepare-client.mjs::requireReviewedBinding -->

The job then mounts that prepared installation and the checkout’s Codeflare plugin in Chromium. It checks a paused reader from before loading through 13 hidden or mixed pages, a streaming reply, gestures, Events, keyboard cycles, questionnaire swaps and live task edits. Missing Chromium, failed assertions and absent, partial or wrong-version results fail the job. No pin is published. PR Checks retain the separate offline drift smoke and full browser suite. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-web -->

### Shadow-pin acceptance record inspection

For [OPS-020/055/025](../../sdd/spec/operations.md), inspect existing shadow-pin runs, generated PRs and exact candidate checks under [pipeline prerequisites](#pipeline-record-inspection). Record owner/matrix leg, upstream identity, candidate/parent revision and outcome. Missing no-op, duplicate or rejected-candidate cases are unavailable. Do not dispatch, create PRs, update pins, install packages or run transforms.

| Scope | Required existing observation |
|---|---|
| OPS-020 owners | Enumerate every required dedicated tool/job and applicable matrix leg at that revision. Newer releases produce separate compatibility PRs and owned checks; equal/older versions explicitly no-op. Parallelism needs timestamps, not graph shape. |
| [OPS-020 AC6 Pi runtime](../../sdd/spec/operations.md#req-ops-020-shadow-pin-version-bump-automation) | In `agent-clis`, verify **Qualify Pi session previews** precedes the existing-branch check. Check rejection errors for version and phase (runtime preparation or offline SDK and CLI preview tests). Confirm workflow failure and skipped push and PR. Mark missing records unavailable. |
| [OPS-020 Pi Web](../../sdd/spec/operations.md#req-ops-020-shadow-pin-version-bump-automation) | Distinguish a no-candidate skip from a versioned mounted pass. Verify that patch drift or a mounted regression identifies the candidate and failure without publishing a bump. Version rejection alone is insufficient. Mark missing rejection evidence unavailable. |
| OPS-020 integrity | Inspect authoritative checksum verification. Where unavailable, invalidate the old checksum for review rather than trust it. Actionlint resolves and verifies `checksums.txt`. Existing same-tool/version branches skip without another branch, PR or mutation. |
| OPS-055 | Herdr PR couples version, commit, checksum, provenance and launcher without workflow edits. Inspect duplicate-release skip. |
| OPS-174 | Inspect exact-version complete-image API checks, including scroll/status schemas. Incompatible-candidate refusal needs an actual retained rejection. |
| OPS-025 AC1–5 | Compare coupled plugin/runtime/prewarm pins, owning locks, manifest/install identities and embedded seed. Actual commands must show lifecycle-disabled lock generation. Runtime integrity and shared toolchain pins move together; unrelated dependencies remain unchanged. |
| OPS-025 AC6 | Verify hosted transform acceptance and rejection for locked Plan Mode, Goal, Todo Loop, and Subagents candidates. A present Plan Mode archive’s version or SHA-512 mismatch fails before install. Confirm rejection uploads no receipt, pushes no branch, and opens no PR. |
| OPS-025 AC6: Goal no-op | Follow [Goal no-op record inspection](#shadow-pin-goal-no-op-record-inspection) for each skip reason. |
| OPS-025 AC6: Smart Compact, Memory and Session | Match each matrix candidate’s locked version and integrity to the isolated transform and suite results. Record the failed gate and confirm no receipt upload, push or PR. Mark missing hosted records unavailable; PR Checks alone cannot establish qualification. |
| OPS-025 Subagents loader | Confirm the same prepared, locked candidate loads in offline locked Pi before receipt upload. Inspect a loader rejection after a successful transform separately from a transform rejection. Confirm loader rejection uploads no receipt, pushes no branch, and opens no PR. |
| OPS-025 Plan Mode deferral | For a hosted run with an unreviewed candidate, verify a deferral notice and skipped branch lookup, bump application, and PR steps. Confirm the candidate branch and PR were not created. A gate-output fixture alone does not establish this outcome. |
| [OPS-025 Plan Mode qualification](../../sdd/spec/operations.md#req-ops-025-pi-preseed-bump-artifact-coherence) | Match the passing Plan Mode policy suite and logged Jiti cache path to the same locked candidate. For a policy-suite failure and a separate locked-Pi loader failure, verify no receipt, branch push, or PR for that leg. Mark missing evidence unavailable. |
| OPS-025 locked Plan Mode | [PR quality record inspection](#pr-quality-record-inspection) verifies the checked-out lock, not Shadow Pins publication. |
| OPS-025 AC7 | Inspect the candidate check outcome for generated-artifact drift; an accepted bump does not establish refusal on drift. |

<a id="shadow-pin-goal-no-op-record-inspection"></a>
**Goal no-op record inspection.** Check both reasons separately: no eligible newer release and an existing bump branch. Use the Goal leg’s **Diff @narumitw/pi-goal against npm latest** decision or **Skip if a branch for this bump already exists** notice to identify the reason. The branch notice names the newer candidate, not the version being qualified.

At that leg’s checked-out base, read the Goal version in `preseed/agents/pi/package-lock.json`. Match it to `LAT` in the environment of **Qualify candidate in isolated container**, not the receipt-recording step. Confirm the isolated step succeeded in the same Goal leg and attempt. A skip receipt alone does not prove qualification ran.

In the matching publisher leg, confirm **Validate receipt and reconstruct bump** succeeded on the skip receipt for that package and base, then confirm **Push bump branch** and **Open PR** were skipped. A failed validation does not establish an intentional no-op. Mark either missing hosted case unverified.

For the [Pi extension publication boundary](../../sdd/spec/operations.md#req-ops-025-pi-preseed-bump-artifact-coherence), verify that a forward-bump receipt binds the package, base, version, and digests before container execution. The entire workspace is readable through a read-only mount; `.git` is excluded only from the container’s scratch copy. Verify that no runner credentials or writable host paths are passed to the container.

Match the receipt upload and download by package and attempt. For a forward bump, confirm that the fresh publisher validates the receipt and reconstructs the bump before publication, and that only push and PR creation bind the publication token. Check retained mismatch evidence for no push or PR. In a mixed-result run, confirm that a passing package can publish and a failed package has no uploaded receipt, branch, or PR. Mark missing observations unavailable.

Record each hosted outcome separately, including each Goal no-op reason, each candidate transform, both Plan Mode qualification gates, and the Subagents locked-Pi loader. Record acceptance and rejection only when the corresponding Actions evidence exists; mark missing cases unverified. Fixtures, source-only checks, and complete-image qualification do not establish hosted Shadow Pins outcomes.

<a id="keyless-release-signing"></a>
<a id="keyless-release-signing-req-ops-034-req-ops-035"></a>
### Keyless release signing

[REQ-OPS-034](../../sdd/spec/operations.md#req-ops-034-github-release-signing-eligibility) and [REQ-OPS-035](../../sdd/spec/operations.md#req-ops-035-keyless-signed-release-artifacts) govern the four assets: deterministic `codeflare-vMAJOR.MINOR.PATCH.tar.gz`, `SHA256SUMS`, and one `.sigstore.json` bundle per file. `scripts/ci/sign-release.sh` validates source, builds, signs and uploads; drafts, malformed tags and commits not reachable from main fail. Recovery runs only from main and accepts an existing tag without creating/retargeting releases.

GitHub OIDC supplies a short-lived Cosign certificate; no stored signing key/password is required. Independent artifact attestations bind archive/checksum to repository/workflow/source. Source signatures do not replace deployment image provenance. <!-- @impl: .github/workflows/sign-release.yml::sign -->

After downloading all four assets, set `TAG` to the release's leading-v tag:

```bash
sha256sum --check SHA256SUMS
cosign verify-blob "codeflare-${TAG}.tar.gz" \
  --bundle "codeflare-${TAG}.tar.gz.sigstore.json" \
  --certificate-identity-regexp '^https://github\.com/nikolanovoselec/codeflare/\.github/workflows/sign-release\.yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+|heads/main)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com'
cosign verify-blob SHA256SUMS \
  --bundle SHA256SUMS.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/nikolanovoselec/codeflare/\.github/workflows/sign-release\.yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+|heads/main)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com'
gh attestation verify "codeflare-${TAG}.tar.gz" --repo nikolanovoselec/codeflare
```

Checksum integrity alone does not prove signer identity.

## Merge and Promotion Gates

### GitHub Environments

`production` is used by Deploy/Pentest; `integration` by Deploy/Stress Test. Only Deploy's green main-push path automatically promotes. Probe schedules and stress dispatches are not deployments. Non-default account/environments belong to private [modes and environments](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/modes-and-environments.md) and [Enterprise deployment](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md).

Production's branch policy permits main only and mirrors the workflow guard. It has no required reviewer rule; exact-head checks are the gate.

### Branch protection

| Branch | Required checks before protected merge/push | History boundary |
|---|---|---|
| main | `test`, `CodeQL`, `Property-based fuzzing`, `Develop promotion source` | Squash PR only, complete latest-state checks, stale-review dismissal, no deletion/non-fast-forward or bypass |
| develop | No pre-push PR/status requirement | Direct pushes, including force pushes, are permitted; branch deletion remains blocked. |

Rulesets [13219234](https://github.com/nikolanovoselec/codeflare/settings/rules/13219234) and [19216590](https://github.com/nikolanovoselec/codeflare/settings/rules/19216590) are live authority, inspectable with `gh api repos/nikolanovoselec/codeflare/rulesets/<id>`. Neither requires approving reviews under the current single-maintainer configuration. A feature-to-main or fork-`develop` PR may exist but cannot satisfy canonical promotion (REQ-OPS-036/037). Workflow `uses:` references are repository-wide SHA-required.

### Branch-protection inspection

This read-only check covers [REQ-OPS-036](../../sdd/spec/operations.md#req-ops-036-develop-only-main-promotion) AC3 and [REQ-OPS-037](../../sdd/spec/operations.md#req-ops-037-develop-direct-fast-forward-repairs). Prerequisite: authorized repository-rules read access. Never test enforcement by force-pushing, deleting a branch, changing rules or dispatching CI.

1. Use `gh api 'repos/nikolanovoselec/codeflare/rulesets?includes_parents=true&per_page=100'` and inspect each active applicable ruleset with `gh api repos/nikolanovoselec/codeflare/rulesets/<id>`. Check ref conditions, exclusions and bypass actors; do not infer protection from the ruleset name.
2. For the fixed branch names `main`, `master` where applicable, and `develop`, read `repos/nikolanovoselec/codeflare/rules/branches/<branch>` and `repos/nikolanovoselec/codeflare/branches/<branch>/protection` with `gh api`. Inspect inherited effective rules plus classic force-push/admin enforcement; an absent field or weaker classic rule is not evidence of a stronger prohibition.
3. Compare the actual controls with the following outcomes and record only non-secret observations in the existing cleanup/review record. Missing access or uninspected applicable controls are unverified, not passing results.

| Scope | Pass/fail observation |
|---|---|
| OPS-036 AC3 | Every applicable existing main/master protection requires `Develop promotion source` with no applicable bypass. A workflow definition alone does not prove this live gate. |
| OPS-037 AC1/AC2 | Effective develop controls permit direct pushes without a pull-request rule or required pre-push status contexts. |
| OPS-037 AC3 | Branch deletion is prevented by the effective controls without an applicable bypass. |
| OPS-037 AC4 | Effective develop controls permit force pushes: classic protection has `allow_force_pushes: true` and no applicable rule prohibits non-fast-forward updates. |

Force pushes on develop are an intentional maintainer policy, not a missing safeguard. This inspection authorizes neither a force push nor any protection change; main/master promotion and history protections remain separate.

`test.yml` supports `merge_group`, but that alone does not make the merge queue usable: other required checks need appropriate queue triggers too. Do not infer queue readiness from the trigger catalogue.

### GitHub Secrets and Variables

Default deployment uses repository `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Configuration owns public contracts; optional/non-default operational matrices remain private in [Shared settings](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/reference/core-settings.md) and [Deployment verification](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/verification/deployment-testing.md).

<a id="deploy-workflow-detail"></a>
## Deployment Pipeline Contract

Top-level PR Checks/Deploy permission is `contents: read`. The PR Checks summary needs job-scoped `actions: read` for suite artifacts; Deploy inline verification and Nightly PR Checks grant it on their reusable caller jobs. <!-- @impl: .github/workflows/test.yml::summary --> <!-- @impl: .github/workflows/deploy.yml::verify --> <!-- @impl: .github/workflows/nightly-pr-checks.yml::full-matrix -->

PR Checks receives no container-cache credentials. Deploy's container job alone receives `packages: write`, `id-token: write` and `attestations: write`; only fresh-image runs create provenance. Login failure disables cache and export errors do not restart/fail builds. <!-- @impl: .github/workflows/deploy.yml::container --> <!-- @impl: .github/workflows/container-image.yml::image -->

Graph: `verify-existing` → optional `verify` → `prepare` → (`build-worker` ∥ `container`) → `deploy` → `outcome`. No retired Gate 1 fixture dispatch. <!-- @impl: .github/workflows/deploy.yml::outcome --> Manual dispatch discovers successful head-matching PR Checks newest-first, validates repository/workflow/head/completed result/required test job and immutable tested-tree receipt, and reuses the first valid receipt. No valid retained receipt runs inline checks; explicit `verified_run_id` checks only that run and fails closed without fallback. <!-- @impl: .github/workflows/deploy.yml::verify-existing -->

If GitHub returns 502, 503, or 504 for the jobs list and the run has a valid check-suite ID, the resolver finds the required `test` job in that suite and verifies it through the Actions job endpoint ([REQ-OPS-029](../../sdd/spec/operations.md#req-ops-029-automatic-manual-deploy-verification-reuse)). A check listing alone cannot authorize reuse. <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::loadJobs -->

The automatic path already carries its exact green gate. Same-repository successful push checks are repeated downstream because an `if:`-skipped dependency is not an authorization gate. Eligible non-cancelled verified runs that deploy nothing fail `outcome`; cancellation remains cancelled. Same-environment mutations serialize without cancelling active work; different environments have distinct concurrency. <!-- @impl: .github/workflows/deploy.yml::outcome --> <!-- @impl: scripts/ci/assert-deploy-outcome.mjs::deployOutcome --> Run names expose target/ref and inline verification uses the dispatch run ID as a concurrency discriminator (REQ-OPS-001/026/028/029/031/042; REQ-OPERATOR-009).

1. **prepare:** rejects non-main production dispatch; resolves exact SHA, environment, Worker, cache bust and canonical selected-agent set once.
2. **build-worker:** web UI first, then landing into `web-ui/dist/landing/` because the UI build wipes `dist`; one-day dist artifact. <!-- @impl: .github/workflows/deploy.yml::build-worker -->
   - Because `main` can advance during checks, automatic builds use the upstream-tested commit if it matches the event’s `main` checkout or is an ancestor; otherwise the build stops. See [REQ-OPS-001](../../sdd/spec/operations.md#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline). <!-- @impl: .github/workflows/deploy.yml::build-worker -->
   - Manual builds keep the verified dispatch commit. Neither path persists checkout credentials. <!-- @impl: .github/workflows/deploy.yml::build-worker -->
   - Keep unversioned public files outside `/assets/` and any path containing `/_astro/`. Those paths are for fingerprinted build output: the Worker marks `200` responses whose `Content-Type` does not start with `text/html` immutable for one year, without validating filename hashes. <!-- @impl: src/index.ts::dispatch -->
   - HTML (including SPA fallback) retains its existing cache policy; session renewal can override caching with `no-store`. [REQ-OPS-175](../../sdd/spec/operations.md#req-ops-175-worker-served-build-asset-caching) <!-- @impl: src/index.ts::dispatch --> <!-- @impl: src/index.ts::renewSessionCookie -->
3. **container:** input identity covers Dockerfile, workflow/ignore/scan policy, entrypoint, host production manifests/config/source, IDE/preseed/seed, npm pruning, image smoke, Pi lockstep verification, canonical agents and ISO week.
   - Host tests do not invalidate the image. An existing tag is reusable only after registry-digest provenance verifies against `container-image.yml`; deployment binds that exact digest. Invalid/missing provenance, cache bust or uncovered COPY disables reuse.
   - Fresh images record exact bytes and image identity when available; missing data only warns. There is no size ceiling. Optional inventory covers only the fresh image and times out after two minutes without blocking deployment. Reuse retains the original scan and SBOM.
   - At the exception cutoff, [reuse selection](../../sdd/spec/operations.md#req-ops-042-retained-container-image-provenance) falls back to a fresh build and scan that must pass. A deploy with an already-selected expired digest stops and requires a fresh run.
   - The first deploy under a new ISO-week identity rebuilds and rescans. It does not imply a scheduled weekly deployment.
   - BuildKit cache/layer timing remains deployment-owned; plain timing evidence is retained fourteen days. Late Pi extensions still invalidate Jiti prewarm while retaining dependency layers; IDE/generated-seed assembly does not invalidate unrelated installs (REQ-OPS-050).
   - Node bases resolve approved immutable manifests through `mirror.gcr.io/library/node`; embedded IDE stages retain their separately pinned Node boundary. Publication still requires construction/smoke/scan/provenance, not availability checks alone (REQ-OPS-011).
   - Before scan/push, run selected launcher version commands with ten-second bounds plus Pi and unsupported inventory, cold-readiness, process, resource and prefixed-proxy smoke. Verify official Claude inventory and host startup when selected; otherwise verify the Claude inventory is empty.
   - Locked Trivy primes daily vulnerability/Java databases, then scan, CycloneDX SBOM and registry-tool preparation run concurrently against isolated writable caches. All are awaited; prerequisite failure blocks publication.
   - Apply `ignore-unfixed: true` and reviewed `.trivyignore`, validate exact bounded exceptions, upload SBOM, then push (REQ-OPS-052; [Security gate](security.md#container-image-scanning-req-sec-011)).
   - Immutable artifacts with fixable embedded dependencies receive integrity-verified overlays. Packaged smoke checks both versions and runtime behavior for overlays with explicit version assertions. [Image overlay installation](../../Dockerfile#L353-L503); [packaged tar version and archive checks](../../scripts/ci/smoke-openvscode-sidebar-image.mjs#L382-L415).
     - The bundled brace-expansion and Undici checks exercise runtime behavior but do not independently read installed versions (REQ-OPS-046 AC2/AC5/AC6). <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyBundledSecurityRuntimes -->
   - Retire the `tar` and pacote overlays only when upstream ships compatible fixed versions. IDE `tar` uses a fixed version; npm `tar` remains a separate compatibility pin. At the [bounded exception deadline](security.md#container-image-scanning-req-sec-011), the gate rejects the listed findings and refuses image reuse. <!-- @impl: Dockerfile::NODE_TAR_VERSION --> <!-- @impl: Dockerfile::PACOTE_VERSION -->
   - Push retries thirty times at thirty-second intervals. COPY coverage guards reuse; ignore/scan policy is hashed. Registry credentials are masked/step-scoped away from build/scan actions.
4. **deploy:** downloads assets, resolves/creates KV, prepares one environment-local usage D1 binding and additive migrations, patches Worker/container configuration, and applies reviewed authorization/config before Worker promotion (REQ-OPS-056/060).
   - D1 creation requires a valid inventory without the exact database name. Blank or malformed output is not an empty inventory; an unreadable post-create listing stops before binding or migration. <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 -->
   - Applies the selected [container allocation profile and instance cap](configuration.md#container-specs); allocation is not an observed capacity result. [Deployment configuration](../../.github/workflows/deploy.yml#L442-L510).
   - Binds a fresh image by its content-addressed tag, or a retained reused image by its required provenance-verified digest. [Image binding step](../../.github/workflows/deploy.yml#L517-L553).
     - Downstream digest readback/attestation is separate from that binding choice; neither branch permits an unverified image identity. Wrangler makes up to 30 deployment attempts, 30 seconds apart, reusing the completed build. [Readback and attestation](../../.github/workflows/container-image.yml#L1131-L1145); [deploy retry](../../.github/workflows/deploy.yml#L613-L634).
   - One secret-bulk call follows Worker creation; optional mode-gated secrets remain Configuration/private-owned. Configured service auth gets bounded fail-closed user seeding; absent service auth skips it. Optional VAPID is all-or-none and validated before promotion.
   - Best-effort registry pruning retains ten newest tags, deployed tag, aliases of its digest and unresolved-creation-time tags. Uncertain creation time never authorizes deletion.
   - Always publishes environment/Worker/image/reuse summary.

User-extension persistence, lazy restoration and warning acknowledgement (REQ-IDE-036–038) use GitHub Actions suites and complete-image smoke, without additional local, browser-automation, Chromium or manual test gates.

Application suites are not rerun after exact-tree verification. Packaged-image smoke is independently deployment-owned because PR Checks builds no image. A green deployment receipt is not proof that every changed protected user path works; [Deployment](deployment.md#standard-deployment) owns post-secrets verification.

<a id="test-workflow-detail"></a>
## Pull Request Verification

After classification every affected workload starts directly; required summary is the fan-in. Backend/frontend/host matrices expose their configured legs concurrently. REQ-OPS-045's affected exact-head feedback target is under three minutes, not a user-runtime guarantee.

PR classification uses the files API without a working-tree checkout; push filtering keeps full history. If the API fails, fallback checks out depth 2, fetches missing exact base/head commits at depth 1, verifies both, records changed files and selects every lane. Missing or malformed commits fail closed. <!-- @impl: scripts/ci/path-filter-fallback.sh::changed_files --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (REQ-OPS-003: executes the fallback against exact commits and emits every lane) -->

Quality saves clean Node 22 root and frontend installs before testing. Fuzz reads those caches but retains its own Host cache because Host PR checks run Node 26. <!-- @impl: .github/actions/install-deps/action.yml::runs --> <!-- @impl: .github/workflows/test.yml::quality --> <!-- @impl: .github/workflows/test.yml::host-tests --> <!-- @impl: .github/workflows/fuzz.yml::fuzz -->

Workflow audit and the Chrome SDK check verify individual npm archives against their lockfiles before extraction. The Impeccable and rclone probes verify cached source archives against reviewed digests. <!-- @impl: scripts/ci/verified_archive.py::locked_package --> <!-- @impl: scripts/ci/verified_archive.py::read_archive --> <!-- @impl: .github/workflows/test.yml::workflow-audit --> <!-- @impl: .github/workflows/test.yml::browser-run-timeouts --> <!-- @impl: .github/workflows/test.yml::impeccable-engine --> <!-- @impl: .github/workflows/test.yml::rclone-bookkeeping -->

Pi prompt and Pi Web cache npm downloads by lockfile, not patched installs. Graphify caches pip downloads by its compatibility fixture. Each job still installs and verifies its inputs. <!-- @impl: .github/actions/prepare-pi-web/action.yml::runs --> <!-- @impl: .github/workflows/test.yml::pi-prompt --> <!-- @impl: .github/workflows/test.yml::host-tests -->

[Scheduled cleanup (REQ-OPS-179 AC2)](../../sdd/spec/operations.md#req-ops-179-scheduled-cache-reclamation) preserves all dependency or tool versions for a branch and platform if none matches the branch inputs. A failed input lookup stops cleanup before deletion. <!-- @impl: scripts/ci/cleanup-pr-caches.py::obsolete_ids -->

Cleanup keeps the latest Trivy database day and sandbox week per branch and platform. It never targets open PRs or unknown branch keys. <!-- @impl: scripts/ci/cleanup-pr-caches.py::obsolete_ids -->

- **changes:** backend, webui, landing, host, pi, ide, workflows and production dependencies; `full` means no filtering. Nightly skips filtering under its distinct identity.
- **quality:** seed drift, backend/frontend oxlint/knip, `bash -n` over tracked shell scripts (REQ-OPS-003).
- **typecheck:** Wrangler types and backend/frontend `tsc --noEmit`.
- **backend-tests:** twelve duration-weighted Workers shards when frontend also runs, otherwise eleven. The selector puts the most expensive files first, assigning each to the lightest group without fixed shard overrides. <!-- @impl: .github/workflows/test.yml::backend-tests --> <!-- @impl: scripts/ci/select-weighted-backend-tests.mjs::selectBackendGroup -->
  - Workers shards load the compressed seed document array as a native ES module so Vitest need not serialize it for each test file. Each isolate decodes its own copy. The Host check compares all decoded exports with the original module. <!-- @impl: scripts/ci/load-worker-seed.mjs::loadWorkerSeed --> <!-- @test: host/__tests__/ci-suite-deadline.test.js (reduces the generated seed payload without changing any exported data) -->
- **backend-node-tests:** separate `native`, `flue`, and `rest` Node legs through the shared suite action. <!-- @impl: .github/workflows/test.yml::backend-node-tests -->
- **frontend-tests:** two duration-weighted groups when backend also runs, otherwise three. Each coverage merge requires every report from its selected matrix. Measured weights guide assignment, not a runtime guarantee. <!-- @impl: .github/workflows/test.yml::frontend-tests --> [Capacity validation](../../web-ui/src/__tests__/operators/operator-capacity-validation.test.tsx) and [source-response controls](../../web-ui/src/__tests__/operators/operator-source-response.test.tsx) register separately.
- **frontend-build:** independent frontend production-build gate, separate from the test matrix. <!-- @impl: .github/workflows/test.yml::frontend-build -->
- **landing-tests:** rendering/unit tests plus Astro production build. **Verify SVG selector optimization** checks that the locked SVGO removes a targeted attribute and preserves a nonmatching element’s attribute. <!-- @impl: .github/workflows/test.yml::landing-tests -->
- **pi-prompt:** **Verify Pi HTML extraction** exercises locked LinkeDOM and Defuddle, checking that article text is retained and navigation is omitted. <!-- @impl: .github/workflows/test.yml::pi-prompt -->
- **pi-web:** `services`, `handoff`, and `handoff-retry` feed required `test` on Pi changes and full runs. <!-- @impl: .github/workflows/test.yml::pi-web --> <!-- @impl: .github/workflows/test.yml::summary -->
  - When backend and Pi checks overlap, Chromium uses the existing `bundle-size` runner and Classic runs in `services`. On Pi-only runs, Chromium runs in `services` and Classic in `handoff-retry`. <!-- @impl: .github/workflows/test.yml::bundle-size --> <!-- @impl: .github/workflows/test.yml::pi-web -->
  - The stock Chromium fixture retries once with a fresh profile only after one document request and no module request or result through confirmed browser closure. Assertion failures, later timeouts, and second failures still fail CI. <!-- @impl: scripts/ci/smoke-pi-web-startup.mjs::startStockFixture -->
  - The two locked npm trees and the disposable `handoff` image prepare in parallel. Every selected preparation must succeed before qualification. <!-- @impl: .github/actions/prepare-pi-web/prepare.sh::pids -->
  - `handoff` requires three offline containers to pass on one runner. The startup container keeps both 26-second waits on the same attachment alongside the main and secondary journeys; `handoff-retry` stays unsplit. <!-- @impl: .github/workflows/test.yml::pi-web -->
  - [Managed-check qualification](../../host/__tests__/safe-local-check-image.test.js) uses the pinned Node base and selected image inputs before rollout. Skipped host tests do not count. The packaged image must pass separately; neither check establishes deployment. <!-- @impl: .github/workflows/test.yml::pi-web -->
  - See the [stock pin](#stock-pi-web-pin) and [browser acceptance](terminal-and-ide.md#pi-chat-handoff-acceptance).
- **plan-mode-qualification:** full runs and Pi-affecting diffs qualify the locked Plan Mode release against its reviewed archive, managed-policy suite, and locked-Pi loader. A failure blocks the required `test` check; this lane does not publish bumps. <!-- @impl: .github/workflows/test.yml::plan-mode-qualification --> <!-- @impl: .github/workflows/test.yml::summary -->
- **host-tests:** six nonempty Node-runner partitions; `6/6` runs the rclone filter test alone. Each partition requires a JUnit `<testcase>`, not a count of assertions. The selector honors `ci-excluded.txt`. <!-- @impl: .github/workflows/test.yml::host-tests --> <!-- @impl: scripts/ci/select-host-tests.mjs::selectHostGroup -->
  - Only shards selecting Graphify compatibility tests prepare its pinned Python runtime. Every Host shard still requires approved Ubuntu sandbox package sources and a real sandbox probe. <!-- @impl: .github/workflows/test.yml::host-tests -->
- **browser-ide:** clean install with the pinned IDE Node runtime, owned dependency/license audit, typecheck, deterministic bundle, context/RPC/approval and official Claude behavior, coverage and JSON gate.
- **dependency-review:** fail-closed PR vulnerability/license checks with visible available OpenSSF scores; six exact historical Codex 0.147.0 platform-release license exceptions, backed by Apache-2.0 metadata in the historical committed lock, not equivalence to the current lock or exceptions for future versions (REQ-OPS-053). <!-- @impl: .github/workflows/test.yml::dependency-review -->
  - The historical evidence is `preseed/npm-tools/package-lock.json` at `88a0dddbf2a4da18222ccda21f5a15e2c49d65ea^`, for darwin/linux/win32 × arm64/x64.
  - Versioned PURLs retain future-release review; current-lock integrity checks are a separate assertion, not proof that historical exception identities equal current locked releases.
- **workflow-audit:** pinned/checksummed zizmor/actionlint over `.github/**` inside required `test`; standalone SARIF is not a bypass (REQ-OPS-021).
- **impeccable-engine:** pinned-source focused native regressions, one-minute probe timeout, no image build (REQ-OPS-058).
- **bundle-size:** Wrangler dry-run with container configuration repointed away from Dockerfile; one unambiguous measurement, valid positive budget or explicit opt-out sentinel (REQ-OPS-024).
- **coverage:** affected-package and full-run global floors plus bounded changed-production-line LCOV floors, backend 80%, frontend 70% (REQ-OPS-022). Backend coverage merge requires one report from each configured Workers shard. <!-- @impl: .github/workflows/test.yml::coverage-backend -->
- **summary:** rejects failed or cancelled lanes. Diff-filtered runs permit skipped unaffected lanes; full runs reject unexpected skips, with PR-only Dependency Review exempt. The gate lists test paths from the same Git tree as the receipt, so the sparse checkout need not include test fixtures. <!-- @impl: .github/workflows/test.yml::summary --> <!-- @impl: scripts/ci/check-suite-completeness.mjs::inventoryFiles --> <!-- @test: host/__tests__/ci-suite-deadline.test.js (requires committed tests even when absent from disk and ignores untracked files) -->
- **Suite archive verification:** selects the newest unexpired artifact per name in the workflow run. A rerun may use a retained report from an earlier attempt of that run for a suite it did not rerun. <!-- @impl: scripts/ci/download-suite-reports.py::collect -->
  - Use `coverage-final.json` for shard coverage; a passing suite report may omit its identical `coverageMap` without losing coverage evidence. <!-- @impl: .github/actions/vitest-suite/action.yml::Remove duplicated coverage from the passed report -->
- **Receipt gate:** if collection or archive verification fails after retry, reconciliation and the exact-tree receipt are blocked. The result table is best-effort only ([REQ-OPS-023](../../sdd/spec/operations.md#req-ops-023-suite-results-are-gated-on-machine-readable-reports)). <!-- @impl: .github/workflows/test.yml::summary -->

PR Dependency Review is dependency-security evidence for that reviewed tree and its main squash result; post-merge checks do not repeat registry-backed audits. Explicit full dispatch retains bounded one-minute fail-closed lockfile-only registry audits. Tool archives cache by OS/architecture/version/checksum and reject restored mismatch before execution ([REQ-OPS-165](../../sdd/spec/operations.md#req-ops-165-cached-external-tool-integrity-and-reuse)).

Shared pipeline/manifests/config/selection rules occur in broad filters so a meaning-changing file reselects all lanes. Container inputs select source IDE/host/shell validation but construction waits for Deploy. Workers are workerd/miniflare isolates; shard parallelism divides per-file setup/transform work that extra local workers cannot eliminate.

Zizmor gate exits nonzero on surviving findings; justified suppressions stay on the finding line. Blocking audit scope remains `.github/`; support JavaScript remains under owning tests. Bundle-size patching avoids duplicated image construction. Summary publishes parsed suite results with `scripts/ci/render-test-summary.mjs` and reconciles coverage of the tree with `scripts/ci/check-suite-completeness.mjs`.

Actionlint 1.7.12 predates GitHub’s `$/…` self-repository syntax. The version-bound input bridge uses the locked YAML parser to change only actual action/reusable-workflow `uses` prefixes from `$` to `.` in memory. Original files, script text, comments and diagnostic positions stay intact; `-stdin-filename` retains original-path local metadata validation. Zizmor still audits untouched sources. There is no diagnostic suppression, binary patch or newer-version fallback. A pin change requires requalification. The audit lane checks valid references and negative target/input/expression/shell cases with the checksum-verified real binary. <!-- @impl: scripts/ci/actionlint-input.mjs::actionlintInput -->

### Docs-only synchronization

On `pull_request.synchronize` from a same-repository feature branch into `develop`, PR Checks, Fuzz, and CodeQL independently run the evaluator from the **exact event base**, using read-only contents and Actions access. It proves ancestry and compares the complete Git trees at the event's exact `before` and `after` commits. Both sides of a rename must qualify; only non-executable regular `.md` files under `documentation/` and `sdd/spec/` are eligible. Hidden paths, managed instructions/prompts, settings, scripts, and policy files are excluded. [REQ-OPS-177](../../sdd/spec/operations.md#req-ops-177-verified-docs-only-pr-updates) defines eligibility. <!-- @impl: scripts/ci/docs-only-ci.mjs::evaluateDocsOnly -->

Every evaluator requires successful current attempts of **all three prior-head workflows**. Each needs an exact `normal` marker for the same PR and base and real workload evidence: `test` with a tested-tree receipt whose merge parents are the exact base and prior head, property-based fuzzing, and all CodeQL shards and `Analyze`. Missing, failed, pending, or previously skipped evidence does not qualify. <!-- @impl: scripts/ci/docs-only-ci.mjs::evaluateDocsOnly -->

Each **current** workflow decides independently. If one evaluator cannot verify all the evidence, its workflow runs normally; another may skip if it verifies the complete set. First runs without prior markers or without the evaluator on their exact base run normally. Workflow triggers, `main` protections, promotion, deployments, and the standalone Zizmor publisher do not change ([REQ-OPS-177](../../sdd/spec/operations.md#req-ops-177-verified-docs-only-pr-updates)).

**Jobs API contract.** Read the named job in `GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs`: `Detect changed areas` in `.github/workflows/test.yml`, `Docs-only CI decision` in `.github/workflows/fuzz.yml` and `.github/workflows/codeql.yml`. Require both the marker step and its decision job to be completed successfully. The exact case-sensitive step names are:

```text
codeflare-docs-ci/v1 skip pr=<number> head=<sha> base=<sha> before=<sha> run=<id> attempt=<number>
codeflare-docs-ci/v1 normal pr=<number> head=<sha> base=<sha> before=<sha-or-> run=<id> attempt=<number>
```

IDs and attempts are positive base-10 integers without leading zeros; SHAs are 40 lowercase hex digits. Only a normal marker may use `before=-` when the event lacks a previous head. Match the repository, workflow path, event, and head on the current run, and match the job's `run_id`, `run_attempt`, and `head_sha` and every applicable marker field. Ignore skipped marker steps; missing, duplicate, inconsistent, or stale evidence is not an affirmative decision. The marker supplies PR/base identity even when GitHub's structured `pull_requests` association is empty. Do not infer identity from timestamps or logs.

For a feature push into an existing `develop` PR, the Pi Review launcher checks all three exact decisions before emitting its plan. Three affirmative decisions for the same PR, current head, base and prior head launch reviewers only after the launcher checks the workflow definitions against the base and verifies the exact docs-only diff. Missing, mismatched, or late proof retains normal monitoring. Results after 30 seconds do not change the round. [REQ-AGENT-080](../../sdd/spec/agents.md#req-agent-080-unified-pi-pr-boundary-launch-plan) owns that boundary. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::verifiedDocsCiSkip -->

For hosted verification, look up each workflow (`test.yml`, `fuzz.yml`, `codeql.yml`) via `GET /repos/{owner}/{repo}/actions/workflows/{workflow}/runs?event=pull_request&head_sha={sha}`. Use the follow-up’s `before` SHA for the baseline and its `after` SHA for the skip candidate. Use the matching run’s `id` and `run_attempt` for the Jobs API lookup above. Require complete run and job listings: the number of records retrieved must match each listing’s `total_count`. Leave verification unresolved if a listing is incomplete or a run match is ambiguous. <!-- @impl: scripts/ci/docs-only-ci.mjs::previousNormalRun -->

For both the baseline and skip candidate, the final check must still match each run’s ID, attempt, workflow path, event, head SHA and branch, repository and head repository. Require a `pull_requests` array: it can be empty, but a nonempty array must include the expected PR. <!-- @impl: scripts/ci/docs-only-ci.mjs::evaluateDocsOnly --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::verifiedDocsCiSkip -->

- **Normal baseline:** After inspecting jobs and the receipt, refresh each run by ID with `GET /repos/{owner}/{repo}/actions/runs/{run_id}`. Require `status=completed` and `conclusion=success`. <!-- @impl: scripts/ci/docs-only-ci.mjs::evaluateDocsOnly -->
- **Skip candidate:** After inspecting the decisions, repeat the complete head-filtered run lookup and recheck `GET /repos/{owner}/{repo}/pulls/{pr}`. Require the same open, same-repository PR and unchanged base and head branches and SHAs. A completed run must have `conclusion=success`; an in-progress run need not finish for the launcher to admit a skip. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::verifiedDocsCiSkip -->

Leave verification unresolved if the refreshed evidence is incomplete or ambiguous, or if any required identity, attempt, target, or status check fails. <!-- @impl: scripts/ci/docs-only-ci.mjs::evaluateDocsOnly --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::verifiedDocsCiSkip -->

For the normal baseline, match each successful `normal` marker to the exact PR, head, base, prior head (or `-` when absent), and current run and attempt. Confirm the normal workloads. From the PR Checks run’s **Artifacts**, download `pr-checks-receipt-{run_id}` and open `pr-checks-receipt.json`. Require schema `codeflare.pr-checks-receipt.v3`, the matching `repository`, `workflowPath` of `.github/workflows/test.yml`, and matching `runId` and `runAttempt`. <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::validatePrChecksRun --> <!-- @impl: .github/workflows/test.yml::Upload exact tested-tree receipt -->

Read `GET /repos/{owner}/{repo}/git/commits/{testedCommit}` using the receipt’s `testedCommit`. Verify that the returned `sha` is that commit, its `tree.sha` equals the receipt’s `testedTree`, and its only parents are the exact base and baseline head, in that order. <!-- @impl: scripts/ci/docs-only-ci.mjs::evaluateDocsOnly --> <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::validatePrChecksRun -->

On a real qualifying follow-up with the evaluator on its base, match all three successful current-attempt `skip` decisions. Verify that PR Checks workloads, Dependency Review, `test`, Fuzz, and the CodeQL shards and aggregate did not execute: their jobs can be skipped or absent. Confirm the exact attempt did not upload a receipt: inspect its upload step and the run’s **Artifacts** for `pr-checks-receipt-{run_id}`. Do not count receipts from other attempts or treat unavailable artifact records as proof of absence. Without a real qualifying run, hosted skip acceptance stays unverified. Do not dispatch or create artificial updates.

### Pipeline record inspection

Read-only methods for [REQ-OPS-003](../../sdd/spec/operations.md#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit) and [REQ-OPS-021](../../sdd/spec/operations.md#req-ops-021-workflow-file-static-analysis). Prerequisites: authorized access to retained Actions logs, artifacts and applicable Security analyses; the exact candidate SHA and workflow/package/tool-pin sources at that revision. Use existing completed records only. Do not dispatch, rerun, install tools, change controls or introduce defects. Existing approved negative-case records are required where rejection behavior is being accepted; this method authorizes no new negative runs.

Record repository, workflow path, run URL/ID, attempt, event, source/checkout SHA, relevant jobs/steps and conclusions in existing PR/CI evidence. PR merge refs and head SHAs are distinct: correlate the checked-out tree rather than treating them as identical. Wrong-tree, unavailable or expired records are BLOCKED; failed positive controls are FAIL. A skipped required observation never passes. Definition is not execution; missing retained evidence blocks acceptance, not a source-backed method definition.

#### PR quality record inspection

For OPS-003 AC2, inspect **Quality (lint / knip / audit)**: **Lint backend**, **Lint frontend**, **Dead code check (backend)** and **Dead code check (frontend)** must execute successfully. Trace `npm run lint` to root `oxlint src/ stress/ --deny-warnings` and frontend `oxlint src/ --deny-warnings`; both dead-code commands resolve to `knip`. For AC4, **Typecheck** must complete **Generate Workers runtime types**, **Type check backend** and **Type check frontend**, resolving both package scripts to `tsc --noEmit`. Inspect logs, not job labels alone. Use a record whose classifier actually selected both lanes; an unaffected skip does not qualify these observations.

For OPS-003 AC3, open **Qualify locked Plan Mode / Run existing Plan Mode qualification without publishing** in the exact-tree PR Checks record. From its checkout, read the Plan Mode version and integrity in `preseed/agents/pi/package-lock.json`. Compare the base64 SHA-512 of `host/__fixtures__/narumitw-pi-plan-mode-<version>.tgz` (prefixed `sha512-`) with that integrity. In the same step, look for passing `Plan <version> stays read-only on start and resume` tests for the locked version and the logged `jiti/dist-index.*.mjs` cache path from the locked-Pi loader. For a retained failure, verify **test / Aggregate lane results** names `plan-mode-qualification` as failed and the required check did not pass. Mark missing evidence unavailable; Shadow Pins publication does not substitute.

For AC5 select an existing PR record with an actual production-lockfile change. Inspect **Dependency Review**'s pinned `actions/dependency-review-action` step and changed-dependency results. Vulnerability/license checks must remain enabled; retain the exact versioned license exceptions and available Scorecard display policy. There is no repository `fail-on-severity` input to invent: inspect the pinned action's effective outcome for a changed high-severity dependency. A clean positive record alone cannot establish rejection.

Correlate an approved retained high-severity rejection with **test** / **Aggregate lane results**: dependency review must fail and the required aggregate must not pass. A passing aggregate despite that failure is FAIL; no retained rejection is BLOCKED for rejection acceptance. Push/dispatch audit results cannot substitute for this PR observation. **Security audit (backend)** and **Security audit (frontend)** are bounded one-minute, lockfile-only, high-level production audits on explicit dispatch only; inspect existing dispatch records if accepting those separate controls. Do not dispatch here or reintroduce registry audits after merge.

The hosted sandbox qualification requires an exact-tree GitHub-hosted **Host tests** record. Inspect **Install and verify Graphify runtime and approved-packet sandbox in parallel** for successful official Ubuntu package installation, the bubblewrap version, kernel/AppArmor diagnostics, the final user/PID/network-isolated probe, and zero setup statuses. Custom-runner refusal and existing-profile nonreplacement controls are unchanged. A mock installer test or self-hosted success does not qualify the hosted probe.

For cold-cache qualification, require shard 1 to log APT’s rejection of the tampered index, report `Installed sandbox packages offline from newly verified Ubuntu repository`, and successfully save that repository. For reuse, require a cache restore, `Installed sandbox packages offline from restored Ubuntu repository`, and a passing sandbox probe on the same tree. A cache miss or online fallback may qualify the probe but does not qualify reuse; if no eligible restore record exists, reuse remains unverified.

#### Workflow audit record inspection

For OPS-021 AC2 inspect the standalone `.github/workflows/zizmor.yml` **Audit workflows** job, **Resolve the zizmor pin** and **Run zizmor**. The pinned action owns SARIF publication internally; the repository defines no separate upload step or SARIF filename. Correlate its actual upload/processing output with an accepted GitHub Security analysis for the same repository, revision and zizmor tool. A green job, permission or absence of alerts alone is insufficient. Accepted SARIF can contain findings; missing upload/analysis evidence is BLOCKED, rejected upload is FAIL.

For AC3 inspect PR Checks **Workflow audit**: **Resolve the actionlint pin**, archive checksum verification in **Run actionlint (checksum-pinned binary)**, every `.github/workflows/*.yml` input, then **Verify actionlint syntax compatibility**. Require completed positive validation and the named real-binary test with all six negative subcases executed, not skipped. Existing `ACTIONLINT_BINARY` binds the verified binary; this is not a new flag. Retain shellcheck error-only integration and disabled pyflakes. The version-bound input bridge, untouched zizmor sources and requalification boundary remain as described above; no diagnostic suppression is permitted.

For AC4 correlate **Run zizmor (checksum-pinned binary)** with the shared validated pin, checksum/provenance verification and offline `.github/` scan. Inspect an approved retained surviving-finding record: the audit must fail and **test** / **Aggregate lane results** must not pass. A green standalone SARIF workflow is never a merge-gate substitute. Missing negative records blocks rejection acceptance; a surviving finding reaching a passing required aggregate fails. Projection/real-binary fixtures establish their bounded contracts, not completed exact-head CI or live branch protection. Existing suppressions still require inline reasons.

### Bundle-size gate inspection

For [REQ-OPS-024](../../sdd/spec/operations.md#req-ops-024-worker-bundle-size-is-gated-before-it-can-fail-a-deploy), distinguish authentic measurement provenance from controlled negative probes. Prerequisites are an exact-SHA completed CI record and explicit authorization for a disposable checker copy in CI. Do not build locally, modify the tracked budget, dispatch a protected run or invent a new harness to define this method.

1. Inspect that SHA's **Bundle size** job, **Measure the Worker bundle** and **Check against the budget** steps.
   - Correlate Wrangler's `Total Upload: … / gzip: …` output with the piped log path passed to `node scripts/ci/check-bundle-size.mjs <log>` and the checker's gzip summary.
   - Require the same value, not an independently compressed estimate. Missing provenance is unverified.
2. In the authorized disposable copy, use the existing log positional argument and `BUDGETS.worker.budgetKiB` source setting; these are not new CLI flags. Record candidate source identity; never change tracked configuration. Run probes in CI, not this session container.
3. Record exit status and output for the following cases. Controlled inputs test rejection behavior only; they never prove a real Wrangler measurement, container build or successful deployment.

| Scope | Input/control and required outcome |
|---|---|
| AC2 | One well-formed measurement above a positive budget must exit nonzero and report over-budget; an in-budget positive control must succeed. |
| AC3 | Zero measurements and two measurements must each exit nonzero rather than selecting or estimating a size. |
| AC4 | Omit the budget property, use a non-number, zero and a negative number in separate disposable configurations: each must fail. Literal `null` must produce the explicit opt-out notice and succeed for an otherwise valid measurement. |

Missing authorized copies or retained outputs blocks those observations, not the procedure definition. Existing CI/type/security gates remain separate; this check grants no budget increase or deployment authorization.

### Image acceptance record inspection

For [OPS-002/046/040/039/050/052](../../sdd/spec/operations.md) and [SEC-011](../../sdd/spec/security.md), use existing completed image records under [pipeline prerequisites](#pipeline-record-inspection). Record source/attempt, selection, registry, tag/digest, reuse and artifact identities. Missing cases are unavailable. Do not dispatch, rebuild, inject defects or publish. Reuse requires original producing/scanned provenance; it is not a new scan.

The npm `tar` round trip verifies the compatibility pin and archive behavior, not remediation. Missing packaged version readback leaves REQ-OPS-046 AC2 unverified even if integrity and functional checks passed. Validator fixtures do not establish packaged-image acceptance.

| Scope | Required existing observation |
|---|---|
| OPS-002 cache | Compare same-input/same-week records with and without cache bust, plus a registry-missing tag case. The cache-busted case invokes BuildKit instead of registry reuse at the same tag. A repeated SHA token can still hit the affected layer cache. |
| OPS-046 overlays | Verify integrity before extraction and smoke results at each affected path: fixed version or exact reviewed compatibility pin, module load, both `tar` archive round trips, brace expansion and HTTP-body behavior. |
| [OPS-042](../../sdd/spec/operations.md#req-ops-042-retained-container-image-provenance) exception cutoff | In existing records, an otherwise valid retained digest at or after cutoff must not be reused; look for fresh build and scan selection. If selection preceded cutoff, verify the expired deploy attempt stopped before Wrangler. Mark missing cases unavailable. |
| OPS-040 selection | Compare `agentVersions`, selected launcher pins and absent omitted launchers, including with/without-Antigravity records and complete-image pruning. |
| OPS-039 reduced images | For a selection omitting shared Pi, inspect prewarm, native Pi inventory, shared tools and selected/omitted launcher results. Verify the official Claude extension with Claude selected and an empty Claude inventory without it. For the omitted image, tie the exact build's recorded selection to the official Claude stage's early exit before the VSIX fetch; final inventory or a cache hit alone does not establish that the download was skipped. A full selection cannot substitute. |
| [REQ-OPS-170](../../sdd/spec/operations.md#req-ops-170-complete-image-size-reporting) | For a fresh build, inspect `image_bytes` and `image_id` or the warning when a lookup is unavailable. Verify optional inventory has a two-minute limit and missing size data does not waive smoke or required artifact acceptance. For reuse, match the exact image to retained size evidence if available; do not remeasure. Verify there is no fixed byte ceiling. |
| OPS-050 caching | Compare exact extension-only and IDE/seed-only diffs with same-cache-scope predecessors. Plain BuildKit logs must show affected late assembly rebuilt and unrelated dependencies cached. Require `buildkit-timing-*` plus plain output; expired fourteen-day evidence or mixed dependency changes cannot qualify. |
| OPS-052 preparation | Require one Trivy DB preparation, then scan/SBOM/registry preparation completed before enforcement/publication. Actual overlap needs child timing/output, not a background operator or parent duration alone. Missing timing stays unavailable. |
| OPS-052 cache | Inspect isolated writable scratch/cache, clean daily DB restore without ownership/timestamp warnings or lock collision, bounded enforcement, and uploaded SBOM before push. A cache miss cannot prove restored-cache safety. |
| OPS-002; SEC-011 gates | Match HIGH/CRITICAL ignore-unfixed scanning, runtime floors and reviewed bounded exceptions to the exact revision; inspect scanner paths/PURLs. Require passing gates before selected-registry publication and downstream digest binding. Retained rejection cases prove refusal; clean scans alone do not. |

Existing prerequisite-failure tests supplement actual failed-image records. Never manufacture a failure. A missing full scan artifact is not supplied by the SBOM, and one registry's publication does not establish another's bypass path. [Security](security.md#container-image-scanning-req-sec-011) owns exception expiry and retired tuples.

### PR Checks timing acceptance

Method for [REQ-OPS-045](../../sdd/spec/operations.md#req-ops-045-parallel-pr-checks-performance). Use an existing completed run; this procedure does not authorize a new workflow, deployment or protected test run.

1. Select the PR Checks run and attempt for the exact candidate SHA. Confirm classification included the affected workloads and their required results completed successfully; a cancelled, wrong-head or skipped-workload run cannot qualify.
2. Record run ID, attempt, SHA, workflow start/completion and affected-gate durations from GitHub's recorded timing. Report queued time separately and retain the observations with the existing run/PR evidence, not as current-success prose in this lane.
3. PASS requires both the complete run duration and affected-gate durations below the existing three-minute target. An over-target duration is FAIL; unavailable timing or incomplete affected-workload evidence is BLOCKED. Do not add timeout caps or omit workloads to pass.

For the optimization targets, compare successful exact-head full attempts with the same runner configuration and complete matrix coverage: 12 Workers, 3 Node, 2 frontend, 6 Host, and 3 Pi Web legs. Compare the earlier 11 Workers and 3 frontend allocation separately. Both schedules use 26 matrix slots. Distinguish prior `services` and `node-rest` Chromium runs from `bundle-size` on overlap. Missing legs or timestamps leave the targets unverified.

Measure workflow start through the successful required `test` verdict and workflow completion (target: about 200 seconds end to end). Use the earliest and latest matrix job completion timestamps for the secondary finish spread (target: at most 20 seconds). Distinguish the wait after prerequisites finish from the final job runtime where timestamps allow. Neither target replaces the standing three-minute criterion. Label failed runs and baseline heads separately.

Verify the runner budget, frontend shard coverage, and one Chromium smoke per eligible Pi route on full, overlapping, and single-area runs.

To refresh the weights, use complete passing attempts listed in each weight file’s `sourceRuns`. Take the per-file median across runs, round to milliseconds and floor at one. For Workers use `BACKEND_TIMING` total plus 0.6 times test duration. The extra weight is a scheduling heuristic, not a measured wall-time ratio. For frontend use JSON end minus start; the [selector](../../scripts/ci/select-weighted-frontend-tests.mjs) adds the [configured setup allowance](../../scripts/ci/frontend-test-weights.json) of 300 ms per file. Keep the two package inventories separate even where relative paths match.

### Attached monitor artifact acceptance

For [OPS-049 AC4](../../sdd/spec/operations.md), inspect an existing attached Claude monitor task's exact repo/PR/head, result and before/during/after filesystem/process metadata. Its entry point is the shipped `ci-monitoring/scripts/monitor-ci.mjs monitor` command, not a generated detached script. Require `CI_RESULT` in the attached task with no task-created script, PID or result-log file in its temporary areas. Separate concurrent writers by provenance. Missing during-task inventories or uncertain attribution makes absence unverified. Do not launch the monitor, dump unrelated contents or delete artifacts for this inspection.

### PR Exact-Head Monitoring

[Preseed — Review completion prompt or Remediation is missing](preseed.md#review-completion-prompt-or-fix-is-missing) owns session boundary eligibility, exact-head resolution and recovery, not this workflow lane. Retired checkpoint files are not a recovery mechanism.

<a id="security-probes"></a>
<a id="scheduled-security-probes"></a>
<a id="security-probe-and-penetration-test-evidence"></a>
<a id="pentest-workflow-detail"></a>
<a id="current-weekly-probe-contract"></a>
<a id="test-results"></a>
## Security Probes

Distinct named owner for current security-probe methods formerly in `pentest.md` (REQ-OPS-005). Monday 05:00 UTC/manual `pentest.yml` uses a production-environment `PENTEST_TARGET`; one target job normalizes the origin and six external jobs consume that exact output. Probes use lightweight curl, openssl and the owned Python legacy-TLS handshake helper, not a heavy scanner. <!-- @impl: .github/workflows/pentest.yml::jobs -->

### Scheduled workflow record inspection

Read-only methods for [REQ-OPS-005](../../sdd/spec/operations.md#req-ops-005-weekly-pentest) AC1–AC3, [REQ-OPS-018](../../sdd/spec/operations.md#req-ops-018-weekly-fuzz-testing) AC2–AC4 and [REQ-OPS-019](../../sdd/spec/operations.md#req-ops-019-security-posture-scanning-workflows) AC1–AC3 and AC6, and [REQ-OPS-009](../../sdd/spec/operations.md#req-ops-009-supply-chain-security-monitoring) AC1–AC2. Prerequisites: authorized access to existing Actions metadata, logs and applicable Security analyses; retained completed records for each required native event; workflow/test bodies at each record's exact SHA. Do not dispatch, rerun, attack a target or change settings. Use existing PR/CI records, not a new report lane.

For each execution record repository, workflow path, run URL/ID, attempt, event, branch/SHA, timestamps, conclusion and relevant job/step outcomes. Inspect that revision's workflow, not current YAML. Missing/expired records or denied access leave observations unverified. Failed, cancelled or skipped required execution never passes. Native push/schedule/dispatch records are not interchangeable. Cron is UTC; scheduler delay is not a change of configured cadence.

#### Pentest record inspection

Select separate completed `.github/workflows/pentest.yml` schedule and dispatch records. Verify Monday `0 5 * * 1`, production environment on **Validate target** and all probes, and **Normalize target URL** against the configured production target and consumed normalized output. Retain no private target values. AC1 passes only with both native event records against the intended configured target, not a workflow definition or historical target alone.

In that revision's `.github/workflows/pentest.yml` graph, **Security headers**, **TLS configuration**, **Authentication gate**, **Information disclosure**, **Injection attacks** and **HTTP methods** must depend on **Validate target**, not each other. Correlate timestamps for demonstrated overlap; graph fan-out alone is not executed parallelism. Inspect executed curl, openssl, shell and owned Python-helper commands, not an active scanner. A serialized graph or no observed overlap does not qualify AC2.

For AC3 open each probe's executed step logs and compare outcomes with the [header](#security-header-probe), [TLS](#tls-probe), [authentication](#authentication-gate-probe), [disclosure](#information-disclosure-probe), [injection](#injection-probe) and [method](#http-method-probe) boundaries below. All six categories must execute and pass; green labels or **Report failures** alone are insufficient. These are [REQ-OPS-005](../../sdd/spec/operations.md#req-ops-005-weekly-pentest) observations on one unauthenticated origin, not authenticated/exhaustive certification. Legacy TLS inconclusive results cannot pass. Certificate/CL-TE steps require the intended default HTTPS port; do not infer authenticated storage validation.

#### Fuzz record inspection

Select completed `.github/workflows/fuzz.yml` records with distinct native schedule and dispatch events. Verify Sunday `0 4 * * 0` and completion of **Property-based fuzzing** and all three suites. AC3 requires the native scheduled record; AC4 requires native dispatch. A PR run or YAML alone substitutes for neither.

For AC2 trace `.github/workflows/fuzz.yml`'s `FAST_CHECK_NUM_RUNS: '50000'` through **Run backend fuzz tests (extended iterations)**, **Run frontend fuzz tests** and **Run host fuzz tests**. Inspect root/frontend Vitest commands and host `node --test __tests__/fuzz-host.test.js` following **Build host**. At that SHA verify the actual environment-derived `NUM_RUNS` reaches `fc.assert` as `numRuns`, then correlate completed passing named cases with those suite logs.

Uncapped witnesses are `src/__tests__/fuzz/input-validation.fuzz.test.ts` / **decode(escape(s)) === s for all strings**, `web-ui/src/__tests__/fuzz/frontend-fuzz.test.ts` / **always produces a 32-char hex string**, and `host/__tests__/fuzz-host.test.js` / **returns { command: null } for non-array / empty inputs**. Preserve their source/run/step identity; environment text without executed callers, default local 1,000 runs or a generic green summary cannot establish this chain.

This [REQ-OPS-018](../../sdd/spec/operations.md#req-ops-018-weekly-fuzz-testing) method establishes the configured budget in completed uncapped calls, not an independently instrumented count. Deterministic/capped input-validation, runtime-config, Vault asynchronous and frontend terminal-link cases retain their limits. [REQ-OPS-171](../../sdd/spec/operations.md#req-ops-171-managed-release-activation-fuzz-cases) owns the narrower newer-winner and equal-sequence conflict cases. It does not establish 50,000 trials for every property. A stronger every-case interpretation needs separate judgment, not invented counters or a silently broadened claim.

#### CodeQL and Scorecard record inspection

For `.github/workflows/codeql.yml`, select separate completed native main-push and schedule records; verify Monday `0 6 * * 1` and push SHA. **Analyze (worker)** and **Analyze (container-ui)** must complete **Initialize CodeQL**, **Autobuild** and **Perform CodeQL Analysis**. For **Analyze (actions)**, verify initialization and analysis completed with **Autobuild** skipped. The stable **Analyze** gate must require every shard and pass, but is not itself analysis evidence. AC1/AC2 require their respective native routes, not PR evidence. Historical revisions use their actual topology, not today's shard names.

For AC3 correlate `.github/workflows/codeql.yml`'s upload/processing logs with accepted GitHub Security analyses at the same repository/SHA/tool. Current categories are `/language:actions`, `/language:javascript-typescript/worker`, and `/language:javascript-typescript/container-ui`; For AC6, confirm all three shards passed and all three uploads were accepted. A local SARIF filename, permission, green aggregate or absence of alerts does not prove upload. An accepted analysis may contain findings.

For `.github/workflows/scorecard.yml`, select distinct completed native main-push and schedule records; verify Monday `0 6 * * 1`. Inspect **Run Scorecard**, `results.sarif`, SARIF format/publication, then **Upload to GitHub Security** consuming that file. Correlate accepted Security tool/analysis identity and source SHA. REQ-OPS-009 AC1 requires completed assessments on both native routes, not a minimum score; AC2 requires the corresponding Security upload.

The `.github/workflows/scorecard.yml` **unsupported-ref** / **Explain default-branch requirement** path is a successful no-scan notice, never assessment evidence. Manual default-branch runs or unrelated CodeQL uploads cannot substitute for native Scorecard push/schedule records. These method definitions are not completed-run or Security receipts.

### Target normalization

`normalize-https-origin.mjs` accepts HTTP, HTTPS or a bare DNS host and emits an HTTPS origin. It rejects credentials, non-root paths and nonempty query/fragment values on the parsed URL; controls and padded whitespace are rejected before parsing. The URL parser can normalize away raw path segments or empty delimiters, so this is not a strict check of every component in the original input. IP, single-label and malformed DNS names and port zero are rejected. The step is syntax normalization, not an allowlist or proof of reachability. Use the configured intended public target; do not infer deployment identity from a historical report. Target/TLS jobs receive repository-read permission; the separate report job also has read plus issues-write. Other probes receive no repository permission.

### Security-header probe <!-- @impl: .github/workflows/pentest.yml::security-headers -->

HEAD `/` requires HSTS `max-age`, CSP, framing, `nosniff`, referrer and permissions headers and rejects `X-Powered-By`. It proves the tested response's header patterns, not every route's semantic policy. [Security](security.md#security-headers) owns controls/route exceptions.

### TLS probe <!-- @impl: .github/workflows/pentest.yml::tls -->

TLS 1.3 and exactly TLS 1.2 must return HTTP 200/302. Direct ClientHello probes require a recognized server-originated refusal alert to pass TLS 1.0/1.1. A ServerHello fails, and the current helper conservatively also fails other handshake records rather than treating them as a pass. A close, no answer, short record header, or unclassified alert is inconclusive and fails the job. <!-- @impl: scripts/ci/tls-legacy-probe.py::probe --> HSTS must be present; preload is reported when present but is not a separate workflow failure boundary. Certificate validity must be at least fourteen days.

Target normalization and the direct legacy-TLS helper support explicit host:port. The certificate-expiry and CL/TE openssl steps instead append `:443` and do not correctly handle non-default ports; use the intended default-port origin for the whole workflow. This documents a method limitation, not a runtime or workflow repair. [Certificate expiry](../../.github/workflows/pentest.yml#L162-L177) and [CL/TE check](../../.github/workflows/pentest.yml#L343-L348) are separate steps.

### Authentication-gate probe <!-- @impl: .github/workflows/pentest.yml::auth-gate -->

Samples `/api/sessions`, `/api/storage/files/`, `/api/users`, `/api/preferences`, `/api/container/health`: require 302/401/403, not 404. `/api/setup/status` separately requires 200 without secret-shaped response text. Spoofed identity headers must not bypass the sessions gate. This is a sample, not the dated report's complete protected endpoint inventory, nor proof of authenticated authorization.

### Information-disclosure probe <!-- @impl: .github/workflows/pentest.yml::info-disclosure -->

`/.env`, `/.git/config`, `/.git/HEAD`, `/api/debug`, `/api/internal` fail on 200, no response (000), or secret-shaped body. Invalid-session error prose is checked for stack/path signatures. A SPA 200 on a sensitive-file path fails this current method even if it contains no secret; the old dated observation is not the current pass boundary.

### Injection probe <!-- @impl: .github/workflows/pentest.yml::injection -->

Spoofed Host requires 403/421. `X-Forwarded-Host` must leave response content unchanged. CL/TE probe requires explicit 400/501 rejection. Four encoded URL traversal forms accept 302/400/401/403/404; delete traversal bodies require 302/401/403. Auth-layer rejection and URL 404 do not prove downstream authenticated storage validation or exhaustive parser safety.

### HTTP-method probe <!-- @impl: .github/workflows/pentest.yml::http-methods -->

TRACE requires 405/403. An unauthenticated terminal upgrade requires 302/401/403. The workflow's `/api/terminal/ws` request is a boundary sample, not the canonical authenticated session WebSocket endpoint catalogue.

### Failure reporting

An always-running report job treats any target/probe non-success as failed, opens/comments one exact-title tracking issue, and closes it after later green. Explicit `GH_REPO` is required because that job has no checkout. Scheduled failure is therefore visible operational state, not only an Actions result.

### Coverage and limitations

One unauthenticated origin; no certification of authenticated business logic, account/provider authority, all routes, rate-limit correctness, container isolation or absence of vulnerabilities. Use owning behavioral suites and specialist review. Network/body comparison heuristics have narrower guarantees than ideal exhaustive tests; source-backed constraints above must not be widened into product guarantees.

<a id="penetration-test-report"></a>
<a id="historical-evidence"></a>
<a id="report-2026-03-06"></a>
<a id="historical-report--2026-03-06"></a>
<a id="summary"></a>
### Immutable probe evidence aliases

The retired lane's dated report and summary remain only at [original report](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#historical-report--2026-03-06) and [original summary](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#summary). No present certification, report body or new report collection is created. Original subfragment aliases below retain only immutable navigation:

<a id="tools"></a>
[Tools](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#tools)

<a id="observations"></a>
[Observations](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#observations)

<a id="1-authentication-gate"></a>
[Authentication observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#1-authentication-gate)

<a id="2-header-spoofing"></a>
[Header spoofing observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#2-header-spoofing)

<a id="3-path-traversal"></a>
[Traversal observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#3-path-traversal)

<a id="4-cors-configuration"></a>
[CORS observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#4-cors-configuration)

<a id="5-security-headers-req-sec-008"></a>
[Header observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#5-security-headers-req-sec-008)

<a id="6-tls"></a>
[TLS observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#6-tls)

<a id="7-information-disclosure"></a>
[Disclosure observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#7-information-disclosure)

<a id="8-host-header-injection"></a>
[Host observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#8-host-header-injection)

<a id="9-http-request-smuggling"></a>
[Smuggling observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#9-http-request-smuggling)

<a id="10-endpoint-fuzzing"></a>
[Fuzz observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#10-endpoint-fuzzing)

<a id="11-http-methods"></a>
[Method observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#11-http-methods)

<a id="12-technology-stack"></a>
[Stack observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#12-technology-stack)

<a id="13-rate-limiting"></a>
[Unauthenticated limit observation](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#13-rate-limiting)

<a id="findings-summary"></a>
[Findings summary](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/pentest.md#findings-summary)

<a id="load-testing"></a>
<a id="stress-testing"></a>
## Load Testing

Distinct named owner for current k6 methods formerly in `stress-test.md`; REQ-OPS-008 owns workflow methods and REQ-OPS-044 non-mutating setup. Load measurement is not a supported-user count, production capacity guarantee or canonical rate-limit policy.

<a id="prerequisites"></a>
### Target Modes and Preconditions

Prepare an authorized integration worker through reviewed [Deployment](deployment.md#standard-deployment), not this workflow. Three intended high-load workloads use exact `STRESS_TEST_MODE=active`; enforcement validation uses inactive bypass. Deployment owns matching service-auth secret and fail-closed seed for `e2e-service@codeflare.local`. Integration owns `E2E_BASE_URL`, CF Access client ID/secret and optional `OAUTH_E2E_TEST_SECRET` setup fallback. Optional `STRESS_TEST_CONCURRENCY` defaults zero.

Setup normalizes target, requires public provider discovery 200 and authenticated `/api/sessions` 200 with up to four primary authentication attempts, with 15 seconds between failures. A redirect can also trigger a diagnostic request. <!-- @impl: .github/workflows/stress-test.yml::setup --> It has only checkout, Node, normalization and smoke steps, no resource/deploy repair. Suite traffic is not read-only.

**Credential limitation:** Setup supports OAuth-secret fallback, but current k6 files use `CF_ACCESS_CLIENT_SECRET` for `X-Service-Auth` and do not read `OAUTH_E2E_TEST_SECRET`; setup success alone cannot prove fallback-only suite authentication.

<a id="running"></a>
### Execution Runbooks

<a id="load-suites-against-a-bypass-enabled-target"></a>
**Load:** Record target commit, origin, resource profile, service identity and active bypass. Select `api-throughput`, `session-lifecycle` or `storage-operations` explicitly in Actions → Stress Test. Confirm normalized target/auth, selected thresholds and artifact identity. Abort on wrong target/profile/mode/identity; do not redeploy/repair from the measurement workflow. Session/storage cleanup is attempted, not guaranteed after cancellation/errors/throttled deletion. Throughput/preferences validation changes preferences and does not restore them; use a disposable service identity and check residual records/files/preferences afterward.

<a id="rate-limit-validation-against-a-rate-limited-target"></a>
**Rate limits:** Prepare inactive bypass and select only `rate-limit-validation`. Observe before-limit success, 429 and suite verdict without unexpected status. Cleanup created test sessions where possible and verify leftovers explicitly.

<a id="unsupported-all-selector"></a>
**Unsupported `all`:** Source defaults to and selects all four jobs, which share one unchanged target and opposite intended modes. It cannot prove both intended high-load and enforcement contracts. Load scripts themselves do not assert bypass; their 429 short-circuits/counter floors can allow partial measurements under limits. A green `all` must not be interpreted as high-load saturation plus enforcement proof. No runtime/workflow fix is proposed here.

### Stress acceptance record inspection

For [OPS-008](../../sdd/spec/operations.md), inspect existing authorized Integration records under [Execution Runbooks](#execution-runbooks): target revision/mode/profile, suite, redacted service identity, concurrency, k6 results and summary. Require separate mode-compatible load and limiter records; `all` cannot establish opposing bypass modes. Unset/zero concurrency uses baseline VUs; positive input scales VUs while the existing latency thresholds remain fixed.

For [REQ-OPS-164 AC1–AC3](../../sdd/spec/operations.md#req-ops-164-integration-stress-mode-runtime-boundary), correlate existing bypass-enabled HTTP/WebSocket and warning evidence, plus a separately prepared SaaS-and-stress rejection returning 503. Missing mode or WebSocket cases stay unavailable. Existing authentication-fallback, cleanup and partial-measurement limits remain; this inspection sends no traffic and performs no cleanup.

<a id="test-suites"></a>
### Suite Contracts

#### API Throughput (`api-throughput.js`) <!-- @impl: stress/api-throughput.js::options --> <!-- @impl: stress/api-throughput.js::default -->

Mostly reads, with occasional `PATCH /api/preferences` writes. `sustained_load`: 30s to scaled five, 1m to scaled ten, 2m hold, 30s down; spike starts 4m30s and lasts 50s (10s up, 30s hold, 10s down) at scaled ten. Each cycle requests public `/api/health`, sessions and batch-status; 30% also gets user/preferences and 20% of those cycles patches mode; 20% browses storage. Independent random choices can overlap. Think time uniformly 4–6s.

| Gate | Fixed threshold |
|---|---|
| HTTP request p95 | <5s |
| HTTP failed rate | <5% |
| `errors` | <10% |
| `health_duration` p95 | <1s |
| `session_list_duration` p95 | <5s |

The scripted approximately-five-second dashboard pattern does not model the [product polling contract](../../sdd/spec/operations.md#req-ops-057-bounded-administration-operation-envelope) in REQ-OPS-057 AC1. Individual check failures are not universally aggregated into a `checks` threshold in this suite.

#### Session Lifecycle (`session-lifecycle.js`) <!-- @impl: stress/session-lifecycle.js::options --> <!-- @impl: stress/session-lifecycle.js::default -->

Three-minute create/list/get/delete churn: 30s up, 2m hold, 30s down at baseline three. It does not start containers, stop sessions or exercise terminal readiness. Think ranges: 3–8s after create, 2–5s before get, 5–15s before delete and 10–30s between cycles.

| Gate | Fixed threshold |
|---|---|
| Create p95 | <5s |
| Delete p95 | <3s |
| `errors` | <15% |
| `sessions_created` | >0 |
| `sessions_deleted` | >0 |

429 creates/deletes are counted and sleep fifteen seconds before returning; floors prevent empty-success verdicts. Creation requires 201; deletion 200/204. List/get checks exist but no global checks threshold makes every read check individually fatal. A failed/throttled delete can leave a created session.

#### Storage Operations (`storage-operations.js`) <!-- @impl: stress/storage-operations.js::options --> <!-- @impl: stress/storage-operations.js::default -->

Three-minute 30s/2m/30s workload at baseline five (initial ramp target three). Simple upload/browse/download/delete with 60% 1-KB, 30% 20-KB, 10% 50-KB payloads. About 20% of iterations additionally upload three folder objects and delete their prefix. Think ranges: 3–8s after upload, 2–5s between browse/download/delete, 5–15s between cycles, and 1–3s before folder deletion.

| Gate | Fixed threshold |
|---|---|
| Upload p95 | <10s |
| Download p95 | <5s |
| Browse p95 | <3s |
| `errors` | <15% |
| `files_uploaded` | >0 |

429 uploads sleep ten seconds/return; successful-upload count prevents empty-success verdict. Browse/download/delete and folder checks are reported, but no global checks gate turns every check into a failing verdict and custom `errors` records upload outcomes only. Deletion/content persistence coverage must not be overstated.

#### Stress Test with Rate Limits (`rate-limit-validation.js`) <!-- @impl: stress/rate-limit-validation.js::options --> <!-- @impl: stress/rate-limit-validation.js::sessionLimitTest --> <!-- @impl: stress/rate-limit-validation.js::preferencesLimitTest -->

One VU/one session scenario (max three minutes) bursts fifteen creates against scripted cap ten. One VU preferences scenario starts at 3m10s (max two minutes) bursts twenty-five patches against scripted cap twenty. These are suite assumptions to reconcile with [API Reference](api-reference.md), not a second endpoint policy owner.

`rate_limit_429s count>0`, `checks rate>0.99`, and `unexpected_errors rate<0.05` gate. Session checks require some 201s, at least one 429, successful creates ≤ ten and 429 advisory information. Preferences checks require at least one 429, not a separate success/cap assertion. `unexpected_errors` only receives true on unexpected statuses, so any recorded unexpected status fails rather than representing a measured five-percent tolerance. Cleanup reads `{ sessions: [...] }`, attempts deletion of `ratelimit-test-*` and warns on parse failure; it is not transactional and can encounter delete limits. Mode preferences are not restored.

<a id="session-lifecycle-rate-limits-detail"></a>
#### Session Lifecycle Rate Limits Detail

Current create/delete limits are API-owned. A shared service identity aggregates every VU into one limiter key; intended saturation measurement needs bypass. Stop, container-start and WebSocket behavior are not exercised by this CRUD suite. Counter floors prove nonempty create/delete observations, not representative capacity or complete cleanup.

### Load Model

#### Think Time Model

All load scripts sleep uniformly `min + random * (max-min)` seconds. Concurrency changes VU targets only, not per-VU request sequencing, random file distribution or think times.

<a id="vu-to-real-user-mapping"></a>
#### Load Interpretation Limits

VU counts are workload inputs. No conversion to real users or supported capacity is maintained. Interpret request rate, latency/error distributions, exact suite revision, target resource profile/configuration and identity. Request-rate examples are only rough scripted estimates; network time/random branches mean they are not guarantees. Dated runs prove only the tested revision/configuration/workload.

<a id="concurrency-input"></a>
#### Concurrency Scaling

`CONCURRENCY = parseInt(value || '0', 10)`; per-suite `SCALE = positive ? CONCURRENCY / BASE_VUS : 1`; each target is `max(1, round(vus * SCALE))`. Baselines are ten/three/five. Zero/unset keeps baseline; fifty/two hundred/one thousand scale target VUs proportionally. The override is disabled by default. Positive concurrency changes VU targets only; all existing latency thresholds remain fixed, as required by REQ-OPS-008 AC3. This is the retained approved contract, not an unresolved normative ambiguity or a measured capacity claim.

<a id="rate-limit-bypass"></a>
### Target Safety and Rate-Limit Bypass

Only exact `active` skips HTTP/WS limiter storage and emits one shared isolate warning. SaaS plus stress is invalid and returns 503. This is an operator-prepared integration mode, **not** a source-enforced hostname restriction; production must never enable it. [Security](security.md#rate-limiting) owns bypass/failure posture; [API Reference](api-reference.md) owns exact limits. Session/quota admission bypass is Session Lifecycle/Billing-owned, not a CI guarantee.

<a id="configuration-reference"></a>
### Configuration and Workflow Aliases

<a id="worker-environment-variable"></a>
<a id="github-variables-integration-environment"></a>
<a id="github-secrets"></a>
Configuration owns Worker `STRESS_TEST_MODE`; private deployment owns preparation. Integration workflow variable `STRESS_TEST_CONCURRENCY` defaults zero and `E2E_BASE_URL` identifies normalized origin. Probe credentials are CF Access client ID/secret and optional OAuth setup fallback; secrets are not copied into documentation.

#### Workflow Architecture

Setup → four selected-or-all parallel jobs → always-running summary. Summary rejects failed/cancelled suite jobs, permits deselected skipped jobs, downloads `stress-*`, requires at least one results file and a thresholds key, and rejects any serialized false threshold. This text gate is not a proof that every selected job's artifact is individually reconciled; k6 job exits and reported thresholds are the verdict boundaries. Result artifacts retain thirty days; no report collection is maintained.

<a id="results"></a>
<a id="results-and-historical-evidence"></a>
<a id="latest-results-2026-03-07-50-vus"></a>
<a id="historical-results-2026-03-07-workflow-and-suite-definitions-50-vus"></a>
### Immutable load evidence aliases

These compatibility fragments lead to the [archived load evidence](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/stress-test.md#latest-results-2026-03-07-50-vus), not current capacity or enforcement evidence.

<a id="api-throughput"></a>
[Original throughput result](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/stress-test.md#api-throughput)

<a id="session-lifecycle"></a>
[Original lifecycle result](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/stress-test.md#session-lifecycle)

<a id="storage-operations"></a>
[Original storage result](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/stress-test.md#storage-operations)

#### Files

`stress/api-throughput.js`, `session-lifecycle.js`, `storage-operations.js`, `rate-limit-validation.js` own workload implementation; `stress-test.yml` orchestrates. Middleware/terminal route/core/constants own actual limiter behavior and values, referenced from Security/API owners rather than inventoried as a second policy.

<a id="endpoints-not-yet-stress-tested"></a>
<a id="timekeeper-do-load-characteristics"></a>
<a id="container-start-quota-check"></a>
#### Subscription and Timekeeper Considerations

Current suites do not exercise subscription/tiers/usage/admin/onboarding-config load, active-container Timekeeper ping accounting or quota enforcement. Subscription owns those runtime contracts. Old sixty-second ping/KV quota/cap prose is not a current implementation guarantee; REQ-OPS-057's representative accounting fixture is distinct CI evidence, not coverage from these k6 workloads.

<a id="testing"></a>
## Test Suite Catalogue

### Backend Tests

Root `vitest.config.ts` uses real Workers runtime via `cloudflareTest()` imported from `@cloudflare/vitest-plugin`, not Node. `npm test`; Istanbul coverage because host V8 cannot profile workerd isolates. Floors remain source-owned in package configs; affected PRs/full runs enforce them before promotion. Changed-line LCOV excludes deletions/test-only changes, follows rename destinations, bounds diff/report/line counts and fails absent production records.

Closed Administration material-state owners assigned to user-owned Integration validation are `ActivityPage.tsx`, `AdministrationLayout.tsx`, `AdministrationOverview.tsx`, `AnalyticsPage.tsx`, `AnalyticsUserDetail.tsx`, `EnvironmentAreaFields.tsx`, `EnvironmentIndex.tsx`, `ReportsPage.tsx` and `environment-areas.ts` under `web-ui/src/components/admin/`. The existing gate also exempts the application bootstrap `web-ui/src/index.tsx`. These exceptions do not exempt other backend/shared infrastructure or production code (REQ-OPS-022).

Protected rendered behavior uses deployment-time browser-e2e evidence on phone/tablet/desktop: login content visible before auth settlement, armed Vault success color under sticky touch hover, unclipped Kitt beam geometry, and SplashCursor retirement on WebGL loss with stable dark surface. CSS-source patterns do not prove rendering and no repository browser framework is added by this method.

The known Workers teardown fingerprint can also appear after passing runs. It is accepted for opted-in suites only after parsed nonempty report/no failed tests/suites; coverage additionally requires table/no threshold miss. Missing/corrupt report, unknown nonzero exit or test failure remains fatal. `.github/actions/vitest-suite` runs dot plus JSON reporter and invokes `scripts/ci/check-vitest-report.mjs`, not prose grep. jsdom/Node nonzero exits stay fatal (REQ-OPS-022/023). Piped coverage uses `set -o pipefail` so `tee` cannot mask a failing test command. Generated TypeScript and test fixtures are excluded before diff buffering so large ignored fixtures cannot consume the production diff budget.

Shared `.github/actions/install-deps` uses lock-keyed cache, bounded/retried `npm ci --prefer-offline --no-audit --no-fund` on misses and Node compile cache. Summary reconciles all registered `scripts/ci/suites.mjs` test files against reports; missing/duplicate files and successful lanes without reports fail. `vitest.node-suite.mjs` is shared Node ownership, not duplicated exclude lists.

Use module-level `vi.mock` before imports, `vi.hoisted` for mock-factory mutable state, and silent miniflare logging. Crypto suites exercise KV AES-GCM/migration and R2 SSE-C. Large tests are split along describe boundaries; hoisted scaffolding remains per-file rather than unsafe shared initialization.

### Frontend Tests

`web-ui/vitest.config.ts`, jsdom/`@solidjs/testing-library`; `cd web-ui && npm test`. Getter-based Solid stores are reimported after `vi.resetModules`; render components through the library. Solid 2 uses `@solidjs/web` and `@solidjs/vite-plugin` with the compatible testing-library release candidate. Import jest-dom 8 through the Vitest-only `vitest-jest-dom` alias: the plugin's optional automatic integration accepts only older majors. The test setup flushes `fireEvent` updates. After direct signal writes or native browser events, await the observable result or call `flush()` outside a reactive callback.

### Host Tests

`host/package.json` Node runner; `cd host && npm test`. CI excludes image-only cases through the maintained exclusion ledger. Covers PTY fixed 1.5-second first-output settlement, activity/input tracking, host HTTP/WS/proxy security, sync filters, lifecycle/memory/metrics, entrypoint/agent configuration, graph hooks and migration. Package references own detailed inventories.

For [REQ-OPS-003 AC3](../../sdd/spec/operations.md#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit), the shard selecting `entrypoint-rclone-filters.test.js` runs that file once without forced exit and validates its own JUnit report. A green Node exit or nonzero shard count cannot substitute for the 60 distinct passing matrix cases. Other Host files keep their existing invocation. CI retains available Host reports on failure; the gate detects missing results without attributing their cause. <!-- @impl: scripts/ci/check-host-persistence-report.py::check_report -->

### Property-Based Fuzz Tests

fast-check; workflow fifty thousand iterations, local default one thousand and `FAST_CHECK_NUM_RUNS` override. Owned suites cover backend input-validation, helper/runtime configuration, managed monotonic activation/conflicts, Vault parsing/routing/regimes, frontend adversarial data and terminal-link boundaries, and host prewarm/activity. Tests should exercise production untrusted boundaries, not language/framework guarantees or replica helpers. The retained `replicated-helpers` suite name is existing inventory, not permission to add replica tests.

<a id="bugs-found-by-fuzzing"></a>
**Bugs found by fuzzing:** preserved historical alias only at [original CI subsection](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/ci-cd.md#property-based-fuzz-tests); discoveries are not a present campaign history here.

### Vitest Configuration

Root/web-ui use separate lock-backed installs/configs of Vitest; root Workers plugin versus frontend jsdom/Solid. Root/web-ui/landing choose dot in CI and default locally; suite action supplies JSON report for machine-readable gating.

The Workers suite pairs Vitest 5.1.2 with Cloudflare's plugin 1.13.2. The plugin can build Containers before any Worker test starts. The pool uses a temporary copy beside `wrangler.toml` with [`dev.enable_containers = false`](https://developers.cloudflare.com/workers/wrangler/configuration/#local-development-settings). This keeps the original bindings, relative paths and migrations without building the workspace image in every shard. Interactive development and deployment still use the original file.

The Workers test runner explicitly checks for unhandled rejections after the microtask checkpoint ([workerd #6020](https://github.com/cloudflare/workerd/issues/6020)). This lets V8 finish adopting promise chains before reporting a rejection. The test-only flag changes when reporting runs, not whether genuine unhandled rejections fail CI. The production compatibility date is unchanged. <!-- @impl: vitest.config.ts::CLOUDFLARE_TEST_OPTIONS -->

<a id="specification-coverage"></a>
## Requirement and Source Map

SDD records retain exact IDs/statuses/AC/constraints/evidence. This map does not upgrade manual/Partial acceptance.

| Family | Requirements | Source | Evidence |
|---|---|---|---|
| PR gates | OPS-003/022/023/024/045/053/058 | test workflow, suite actions, CI scripts | Reports, completeness, coverage, exact-tree receipt |
| Deployment/artifacts | OPS-001/002/013/014/026/028/029/031/042/050/052/056/060/061 | Deploy/Image | Provenance/digest, scan/SBOM, order/outcome |
| Promotion | OPS-036/037 | promotion-source and GitHub rulesets | Validator plus live rulesets |
| Supply chain/release | OPS-009/019/020/021/025/027/032/033/034/035/041/054/055/059 | Dedicated workflows/pin helpers | Generated artifacts, release/image receipts |
| Security probes | OPS-005 | pentest and owned target/TLS helpers | Exact run and tracking issue; bounded unauthenticated observations |
| Load methods | OPS-008/044 | stress workflow and four scripts | Selected mode-compatible k6 result, not capacity certification |
| Nightly/fuzz | OPS-018/043 | Reusable matrix/fuzz | Full-run/iteration evidence |
| Product behavior | Session/Storage/Agents/Security/Billing requirements | Actual runtime owners | Owning behavioral suites; not guaranteed by CI methods alone |

## Related Decisions

- [AD112](../decisions/README.md#ad112-ci-runs-as-parallel-path-filtered-lanes-and-deploys-reuse-content-addressed-container-images)
- [AD114](../decisions/README.md#ad114-native-pi-chat-and-the-official-claude-extension-own-editor-integration)

## Related Documentation

- [Deployment](deployment.md) — operator execution/verification/rollback
- [Configuration](configuration.md#secrets) — public variables/secrets
- [Security](security.md) — controls, exceptions, failure posture
- [API Reference](api-reference.md) — endpoints and exact limits
- [Troubleshooting](troubleshooting.md) — diagnostic recovery
