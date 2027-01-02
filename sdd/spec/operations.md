# Operations

CI/CD pipeline, testing strategy, deployment workflow, container sizing, and cost model.

**Domain owner:** GitHub Actions workflows, deploy.yml, container-image.yml, sign-release.yml, test.yml, pentest.yml, fuzz.yml, stress-test.yml

### Key Concepts

- **Deploy Pipeline** -- The `deploy.yml` workflow, gated on a green PR Checks run for the same SHA (workflow_run): prepare resolves the target, worker assets build in parallel with the container image (built, scanned, and pushed by the reusable `container-image.yml`, which reuses the existing image when its inputs are unchanged), then the deploy job applies config, runs `wrangler deploy`, and sets secrets in bulk. The single path from code to production.
- **CI/CD** -- Continuous integration via `test.yml` (PR checks), `codeql.yml` (static analysis), `scorecard.yml` (supply chain), and `fuzz.yml` (property-based testing). Continuous deployment via `deploy.yml`.
- **Container Tier** -- Resource allocation profiles (`low`, `default`, `saas`, `high`) that control CPU, memory, and disk per container. Selected via the `RESSOURCE_TIER` GitHub Actions variable and applied by patching `wrangler.toml` at deploy time.

### Out of Scope

- Multi-cloud deployment (Codeflare deploys exclusively to Cloudflare Workers and Containers)
- Custom CI runners (workflows use GitHub-hosted runners with optional self-hosted runner label via `RUNNER` variable)
- Monitoring and alerting dashboards (operational visibility is through GitHub Actions logs and Cloudflare dashboard)

### Domain Dependencies

- **Security** -- CVE scanning ([REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push)) depends on Trivy integration; pentest ([REQ-OPS-005](#req-ops-005-weekly-pentest)) validates security requirements
- **Session Lifecycle** -- Container specs ([REQ-OPS-007](#req-ops-007-container-specs-configurable-per-environment)) define the resource constraints that session containers run under

---

### REQ-OPS-001: Deploy workflow trigger and pre-deploy pipeline

**Intent:** Production deployments are triggered automatically on every push to the `main` branch, with manual dispatch as fallback. Deploys are gated on a green PR Checks run for the exact SHA; the staged pipeline reuses exact-tree evidence when available instead of repeating the test suite.

**Applies To:** User

**Acceptance Criteria:**

1. The deploy workflow triggers automatically from successful main-push PR Checks. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (nightly PR Checks routing) --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (manual deploys cannot skip tests) -->
2. The deploy workflow also supports manual dispatch to production, integration, enterprise, or enterprise integration. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @manual -->
3. The deploy pipeline stages target preparation, parallel worker-asset and container-image builds, and deployment. <!-- @impl: .github/workflows/deploy.yml::prepare --> <!-- @impl: .github/workflows/deploy.yml::build-worker --> <!-- @impl: .github/workflows/deploy.yml::container --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (REQ-OPS-001 AC3/4: deployment artifact-handoff contract builds assets once before the dependent consumer) -->
4. Frontend and landing assets are built once and handed to the deploy job as an artifact. <!-- @impl: .github/workflows/deploy.yml::build-worker --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (REQ-OPS-001 AC3/4: deployment artifact-handoff contract builds assets once before the dependent consumer) -->
5. Deployment reuses the matching KV namespace or creates it only when a valid inventory confirms absence, then binds its ID. Failed or unusable inventory stops deployment before creation or rebinding. <!-- @impl: .github/workflows/deploy.yml::Resolve KV namespace --> <!-- @impl: scripts/ci/resolve-kv-namespace.sh::KV_TITLE --> <!-- @test: host/__tests__/resolve-kv-namespace.test.js (REQ-OPS-001 AC5: reuses the namespace from a valid inventory) --> <!-- @test: host/__tests__/resolve-kv-namespace.test.js (REQ-OPS-001 AC5: creates the namespace only when a valid inventory confirms absence) --> <!-- @test: host/__tests__/resolve-kv-namespace.test.js (REQ-OPS-001 AC5: failed or unusable inventory cannot create or rebind KV) --> <!-- @manual -->
6. Automatic asset builds use the verified upstream commit only if it is reachable from the protected `main` checkout. <!-- @impl: .github/workflows/deploy.yml::build-worker --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (REQ-OPS-001: asset builds start from the event SHA and only select a verified main ancestor) -->
7. Manual asset builds keep the verified dispatch commit. <!-- @impl: .github/workflows/deploy.yml::build-worker --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (REQ-OPS-001: asset builds start from the event SHA and only select a verified main ancestor) -->

**Constraints:**

- Automatic production deployment follows a successful main-branch PR check; manual dispatch supports production, integration, enterprise, and enterprise integration.
- Manual-dispatch verification reuse and fallback are owned by [REQ-OPS-029](#req-ops-029-automatic-manual-deploy-verification-reuse).
- Asset build, container build, and deploy accept a configured runner label, including self-hosted labels. Preparation and outcome jobs use a fixed hosted runner.
- Concurrent dispatches are kept legible and independent by [REQ-OPS-026](#req-ops-026-concurrent-deploy-dispatches-are-legible-and-independently-verified).
- The deploy command, secret-setting, and post-deploy seed steps live in [REQ-OPS-013](#req-ops-013-deploy-command-and-post-deploy-hooks).
- Successful-path gating and no-op outcome failure live in [REQ-OPS-028](#req-ops-028-deploy-verification-and-outcome-gate).

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [deploy-requires-tests](../../host/__tests__/deploy-requires-tests.test.js), [nightly-pr-checks-routing](../../host/__tests__/nightly-pr-checks-routing.test.js), [resolve-kv-namespace.test.js](../../host/__tests__/resolve-kv-namespace.test.js); Manual: [Deploy pipeline record inspection](../../documentation/lanes/deployment.md#deploy-pipeline-record-inspection)

**Status:** Implemented

---

### REQ-OPS-002: Docker image build, vulnerability scan, and registry push

**Intent:** Every deploy resolves a container image whose build inputs are content-hashed into its tag. Changed inputs trigger a build, a HIGH/CRITICAL vulnerability scan with allowlisted exceptions, and a push to the target registry. The pipeline fails before push on any unexcepted finding.

**Applies To:** User

**Acceptance Criteria:**

1. The CI runner builds the image when its hashed inputs and weekly salt produce a registry-missing tag. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: host/__tests__/container-image-input-hash.test.js (deployment container image input hash) -->
2. A cache-bust forces an image rebuild without changing the content-addressed tag. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual -->
3. The built image is scanned for HIGH and CRITICAL severity vulnerabilities. <!-- @impl: .github/workflows/container-image.yml::severity = HIGH,CRITICAL --> <!-- @manual -->
4. Known vulnerability exceptions are tracked in a project-level allowlist. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (Trivy bounded exception gate) --> <!-- @manual -->
5. The pipeline fails before push on an unexcepted vulnerability or when a bounded exception is missing, duplicated, additional, or differs from its reviewed artifact, package path, package URL, package, installed version, fixed version, or severity. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (Trivy bounded exception gate) --> <!-- @manual -->
6. After successful construction, packaged smoke and vulnerability scanning, the image is pushed to the selected registry (Cloudflare managed registry by default; Docker Hub as dispatch-selectable bypass). <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual -->
7. A freshly built image passes packaged Pi inventory, cold-readiness, process, resource, and prefixed-proxy smoke before vulnerability scan or push. Smoke verifies the official Claude inventory and host startup when selected, and an empty Claude inventory otherwise. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::main --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-002 AC7: packaged-image smoke activates an extension through its VS Code EventEmitter shim) --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-002 AC7 + REQ-OPS-003 AC7: PR Checks never build images and deployment runs every packaged smoke gate) -->

**Constraints:**

- Container binding and scaling reconstruct the registry URI from the emitted image tag; the URI is never a workflow output ([REQ-OPS-014](#req-ops-014-container-binding-and-scaling-from-image)).
- The hash covers copied production paths, Dockerfile, deployment image workflow, ignore and scan policy, and the weekly salt.
- Cache-bust disables reuse without changing the content-addressed tag.
- A COPY coverage gap disables reuse.
- The weekly hash salt gives unchanged inputs a new image identity on the first deployment of each ISO week.

**Priority:** P0

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline), [REQ-SEC-011](security.md#req-sec-011-container-image-scanned-for-cves-before-deploy)

**Verification:** Automated: [container-image-input-hash.test.js](../../host/__tests__/container-image-input-hash.test.js), [trivy-exception-gate.test.js](../../host/__tests__/trivy-exception-gate.test.js), [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js), [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts); Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-046: Fixable dependencies in immutable runtime artifacts

**Intent:** Fixable vulnerable dependencies embedded in immutable upstream artifacts must be replaced or covered by a bounded exception without weakening the image vulnerability gate, and the packaged image must prove each replacement is loadable and operational.

**Applies To:** User

**Acceptance Criteria:**

1. Each affected immutable-runtime path uses an exact integrity-verified fix unless covered by the bounded exception policy. <!-- @impl: Dockerfile::CODE_SERVER_WS_VERSION --> <!-- @impl: Dockerfile::NODE_TAR_VERSION --> <!-- @impl: Dockerfile::PACOTE_VERSION --> <!-- @manual: documentation/lanes/ci-cd.md#image-acceptance-record-inspection --> <!-- @impl: Dockerfile::CROSS_SPAWN_VERSION -->
2. Before scan or push, packaged-image smoke verifies the fixed version or bounded exception pin at every affected runtime path. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyShellQuoteRuntime --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC3: packaged-image smoke accepts fixed shell-quote and rejects broken overlays) --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyJsYamlRuntime --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyNodeTarRuntimes --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPacoteRuntime --> <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC3: packaged-image smoke rejects a broken code-server js-yaml overlay) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC4: packaged-image smoke rejects broken node-tar runtimes) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC3: packaged-image smoke rejects a broken npm pacote overlay) --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-002 AC7 + REQ-OPS-003 AC7: PR Checks never build images and deployment runs every packaged smoke gate) --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCrossSpawnRuntimes --> <!-- @test: host/__tests__/image-bundled-security-runtime.test.js (REQ-OPS-046 AC2-AC3: each cross-spawn image runtime must be patched and preserve argv) -->
3. Packaged-image smoke loads each replacement through every affected runtime path. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyShellQuoteRuntime --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC3: packaged-image smoke accepts fixed shell-quote and rejects broken overlays) --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyBundledSecurityRuntimes --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC3: bundled brace runtimes must expand patterns correctly at every path) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC3: bundled undici runtimes must complete an HTTP body round trip at every path) --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyJsYamlRuntime --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyNodeTarRuntimes --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPacoteRuntime --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC3: packaged-image smoke rejects a broken code-server js-yaml overlay) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC4: packaged-image smoke rejects broken node-tar runtimes) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC3: packaged-image smoke rejects a broken npm pacote overlay) --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCrossSpawnRuntimes --> <!-- @test: host/__tests__/image-bundled-security-runtime.test.js (REQ-OPS-046 AC2-AC3: each cross-spawn image runtime must be patched and preserve argv) -->
4. Each archive-capable replacement completes an archive creation and extraction round trip. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyNodeTarRuntimes --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC2-AC4: packaged-image smoke rejects broken node-tar runtimes) --> <!-- @manual: Confirm fresh-image smoke reports both node-tar paths before Trivy scan and image push. -->

5. Every affected bundled brace runtime expands patterns correctly. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyBundledSecurityRuntimes --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC3: bundled brace runtimes must expand patterns correctly at every path) -->
6. Every affected bundled undici runtime completes an HTTP response/body round trip. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyBundledSecurityRuntimes --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-046 AC3: bundled undici runtimes must complete an HTTP body round trip at every path) -->

**Constraints:**

- The overlay is removed once every upstream immutable artifact carries at least the fixed version directly.
- Vulnerability exceptions remain governed by [REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push) and [REQ-SEC-011](security.md#req-sec-011-container-image-scanned-for-cves-before-deploy).

**Priority:** P0

**Dependencies:** [REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push), [REQ-SEC-011](security.md#req-sec-011-container-image-scanned-for-cves-before-deploy)

**Verification:** Automated: [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js), [image-bundled-security-runtime.test.js](../../host/__tests__/image-bundled-security-runtime.test.js), [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts); Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-003: PR checks run lint, test, typecheck, and security audit

**Intent:** Every pull request to `main` must pass comprehensive quality checks before merge.

**Applies To:** User

**Acceptance Criteria:**

1. PR Checks runs for pull requests to main or develop, pushes to main, and manual dispatches. <!-- @impl: .github/workflows/test.yml::pull_request --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (nightly PR Checks routing) -->
2. The workflow runs lint and a dead-code check on the codebase. <!-- @manual -->
3. A failing owned backend, frontend, landing, host, or locked Plan Mode qualification lane prevents the required `test` status from passing. <!-- @impl: .github/workflows/test.yml::summary --> <!-- @test: host/__tests__/required-check-covers-every-lane.test.js (required status context covers every lane (test.yml summary job)) --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-003 AC3: a failed Plan Mode qualification fails required test) -->
4. The workflow runs both backend and frontend typechecks. <!-- @manual -->
5. A PR that changes a production dependency lockfile cannot pass when the changed dependency set contains a high-severity vulnerability. <!-- @impl: .github/workflows/test.yml::dependency-review --> <!-- @impl: .github/workflows/test.yml::summary --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-053: dependency-review evidence policy) --> <!-- @test: host/__tests__/required-check-covers-every-lane.test.js (lists every job except itself in needs, so no lane escapes the merge gate) --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (keeps host transport lock above the patched GHSA-vp8m-p9jh-q5pm floor) --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (keeps UI transport lock above the patched GHSA-vp8m-p9jh-q5pm floor) --> <!-- @manual -->
6. A Browser IDE extension change cannot pass the required PR status unless its owned validation suite succeeds. <!-- @impl: .github/workflows/test.yml::browser-ide --> <!-- @impl: scripts/ci/suites.mjs::SUITES --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-003 AC6: Browser IDE extension suite ownership) -->
7. PR Checks never build, scan, run, or publish the session container image; the deployment image workflow owns the complete-image build, packaged smoke, vulnerability scan, SBOM, and push. <!-- @impl: .github/workflows/test.yml::summary --> <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-002 AC7 + REQ-OPS-003 AC7: PR Checks never build images and deployment runs every packaged smoke gate) -->

**Constraints:**

- Full runs and Pi-affecting diffs exercise the stock MCP client and adapter in the deployment’s isolated test stage without access to the checkout’s root dependencies. <!-- @impl: .github/workflows/test.yml::pi-web --> <!-- @impl: Dockerfile::pi-mcp-qualification --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (routes every real Pi runtime verifier input through its dedicated owner) --> <!-- @test: host/__tests__/pi-mcp-stock.test.js (REQ-AGENT-228: adapter placeholder proxy discovers and executes originating portal wrappers with explicit partial coverage) --> <!-- @test: preseed/agents/pi/test/adapter-proxy.test.mjs (REQ-AGENT-217: native cold discovery is metadata-only until explicit tool invocation and supports exact capability activation) -->
- Full runs and Pi-affecting diffs qualify the checked-out Plan Mode lock against its reviewed archive, managed-policy suite, and locked-Pi loader without publishing a bump. <!-- @impl: .github/workflows/test.yml::plan-mode-qualification --> <!-- @manual: Inspect the exact-head qualification job for all three checks on the same lock. If the lane fails, confirm the required test check fails. -->
- Builds and tests outside `safe-local-checks` are CI-only at every scale.
- Workflows that accept configurable runner labels retain that configuration.
- Hosted Host CI installs sandbox prerequisites offline when the cache is complete and authenticates against signed Ubuntu metadata. <!-- @impl: scripts/ci/install-approved-packet-packages.sh::install_cached_packages --> <!-- @impl: .github/workflows/test.yml::host-tests --> <!-- @test: host/__tests__/ci-sandbox-packages.test.js (installs an authenticated cache hit with only file sources) -->
- Unusable caches fall back to official Ubuntu sources. If the first source fails, try a second official mirror once; missing prerequisites fail the Host lane. <!-- @impl: scripts/ci/install-approved-packet-packages.sh::apt_options --> <!-- @test: host/__tests__/ci-sandbox-packages.test.js (approved-packet sandbox package prerequisites) -->
- Preserve custom-runner policy and the real bubblewrap/AppArmor probe.
- Filtered lanes run in parallel; manual dispatch runs all.
- Diff fallback verifies exact local base/head commits and selects all lanes. <!-- @impl: scripts/ci/path-filter-fallback.sh::changed_files --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (REQ-OPS-003: executes the fallback against exact commits and emits every lane) -->
- Three isolated processes cover Flue native cases without overlap, with fresh workerd per case and unchanged assertions/deadlines. <!-- @test: src/__tests__/ci/flue-case-shard.test.ts (REQ-OPS-003: parallel Flue case ownership) --> <!-- @impl: src/__tests__/operators/fixtures/flue-case-shard.ts::createFlueCaseShard -->
- Dependency Review covers the PR tree/main squash; registry audits require explicit full dispatch.
- `summary` publishes `test`: failure and cancellation fail; full runs exempt only PR-only Dependency Review.
- On filtered runs, only unaffected lanes or the [docs-only exception](#req-ops-177-verified-docs-only-pr-updates) may skip.
- [REQ-OPS-023](#req-ops-023-suite-results-are-gated-on-machine-readable-reports) owns Host receipts and teardown evidence; Workers-pool concurrency is unchanged.
- [REQ-OPS-022](#req-ops-022-coverage-threshold-gate-fails-closed-on-missing-evidence) gates backend/frontend coverage on affected paths or full runs.

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [required-check-covers-every-lane](../../host/__tests__/required-check-covers-every-lane.test.js), [nightly-pr-checks-routing](../../host/__tests__/nightly-pr-checks-routing.test.js), [ci-workflow-hardening](../../host/__tests__/ci-workflow-hardening.test.js), [develop-required-checks](../../host/__tests__/develop-required-checks.test.js), [npm-security-lock-pins](../../host/__tests__/npm-security-lock-pins.test.js), [ci-sandbox-packages](../../host/__tests__/ci-sandbox-packages.test.js), [suite-gates](../../src/__tests__/ci/suite-gates.test.ts); Manual: [PR quality record inspection](../../documentation/lanes/ci-cd.md#pr-quality-record-inspection)

**Status:** Implemented

---

### REQ-OPS-058: Fast Impeccable native-engine regression

**Intent:** Impeccable source corrections receive complete regression feedback within the PR Checks time budget.

**Applies To:** User

**Acceptance Criteria:**

1. The PR lane rejects source that does not match the reviewed engine version, commit, and archive digest. <!-- @impl: scripts/ci/impeccable-engine-source.py::main --> <!-- @test: scripts/ci/impeccable-engine-source.py (main) -->
2. The PR lane reproduces the upstream early-close behavior while the configured idle grace remains open. <!-- @impl: scripts/ci/impeccable-engine-source.py::verify_probe --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
3. The PR lane reproduces upstream traversal through a nested symbolic link. <!-- @impl: scripts/ci/impeccable-engine-source.py::verify_probe --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
4. The corrected wait condition keeps the question open through the configured idle grace and closes it after expiry. <!-- @impl: scripts/ci/impeccable-engine-source.py::verify_probe --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
5. The corrected raster traversal retains ordinary raster discovery and exclusions while skipping nested symbolic links and rejecting linked targets. <!-- @impl: scripts/ci/impeccable-engine-source.py::verify_probe --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
6. The PR lane builds no container. <!-- @impl: .github/workflows/test.yml::impeccable-engine --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-058 AC6-AC7: configures the native source regression without a container build and with a one-minute probe timeout) -->
7. The source probe has a one-minute hard timeout; the job allows two minutes including checkout overhead. <!-- @impl: .github/workflows/test.yml::impeccable-engine --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-058 AC6-AC7: configures the native source regression without a container build and with a one-minute probe timeout) -->

**Constraints:**

- The focused probes compile logic extracted from the checksum-verified source archive.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit), [REQ-AGENT-163](agents.md#req-agent-163-impeccable-browser-question-idle-lifecycle), [REQ-AGENT-164](agents.md#req-agent-164-impeccable-raster-scan-traversal)

**Verification:** Automated: [impeccable-engine-source.py](../../scripts/ci/impeccable-engine-source.py), [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts)

**Status:** Implemented

---

### REQ-OPS-059: Complete Impeccable native-binary verification

**Intent:** Deployment image publication retains executable proof for the complete native engine in addition to focused PR feedback.

**Applies To:** User

**Acceptance Criteria:**

1. The deployment image build compiles and behavior-tests the complete upstream native binary before applying Codeflare corrections. <!-- @impl: Dockerfile::impeccable-builder --> <!-- @test: scripts/ci/impeccable-engine.py (verify_engine) -->
2. The deployment image build compiles and behavior-tests the complete corrected native binary before publication. <!-- @impl: Dockerfile::impeccable-builder --> <!-- @test: scripts/ci/impeccable-engine.py (verify_engine) -->

**Constraints:**

- Focused PR probes do not replace deployment verification of the complete executable.

**Priority:** P1

**Dependencies:** [REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push), [REQ-OPS-058](#req-ops-058-fast-impeccable-native-engine-regression), [REQ-AGENT-163](agents.md#req-agent-163-impeccable-browser-question-idle-lifecycle), [REQ-AGENT-164](agents.md#req-agent-164-impeccable-raster-scan-traversal)

**Verification:** Automated: [impeccable-engine.py](../../scripts/ci/impeccable-engine.py)

**Status:** Implemented

---

### REQ-OPS-005: Weekly pentest

**Intent:** Automated external pentest probes run on a weekly schedule to detect regressions in production security posture.

**Applies To:** User

**Acceptance Criteria:**

1. The pentest workflow runs weekly and on manual dispatch against the configured target URL in the production environment. <!-- @impl: .github/workflows/pentest.yml::tls --> <!-- @manual -->
2. The workflow runs six parallel probes using lightweight external tools (no active scanners) to minimize CI resource consumption. <!-- @manual -->
3. Six probe types cover response headers, TLS posture, authentication gates, information disclosure, injection vectors, and HTTP method handling. <!-- @manual -->
4. A legacy-TLS verdict is derived from the server's own answer to a handshake the probe issues itself. <!-- @impl: scripts/ci/tls-legacy-probe.py::probe --> <!-- @test: host/__tests__/tls-legacy-probe.test.js (passes when the server refuses the version with an alert) --> <!-- @test: host/__tests__/tls-legacy-probe.test.js (fails when the server accepts the version and returns a ServerHello) -->
5. An answer that does not establish whether the version is supported reports inconclusive rather than a pass. <!-- @impl: scripts/ci/tls-legacy-probe.py::probe --> <!-- @test: host/__tests__/tls-legacy-probe.test.js (is inconclusive, never a pass, on an alert that is not about the version) --> <!-- @test: host/__tests__/tls-legacy-probe.test.js (is inconclusive, never a pass, when nothing is listening) -->
6. Target validation rejects paths, credentials, IP or single-label hosts, control characters, queries, and fragments. <!-- @impl: scripts/ci/normalize-https-origin.mjs::raw --> <!-- @impl: scripts/ci/normalize-https-origin.mjs::url.username --> <!-- @impl: scripts/ci/normalize-https-origin.mjs::url.pathname --> <!-- @impl: scripts/ci/normalize-https-origin.mjs::isIP --> <!-- @test: host/__tests__/normalize-https-origin.test.js (pentest target normalization) -->
7. All six probes consume the target job's single normalized output. <!-- @impl: .github/workflows/pentest.yml::target --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (shared CI components) -->

**Notes:** Per-probe checklists are documented in [CI/CD](../../documentation/lanes/ci-cd.md#test-results).

**Constraints:**

- The pentest requires a configured target URL set in the production deployment environment.
- The pentest uses lightweight external tools only; heavy active scanners are excluded.

**Priority:** P1

**Dependencies:** [REQ-SEC-008](security.md#req-sec-008-security-headers-on-every-response), [REQ-SEC-009](security.md#req-sec-009-input-validation-at-system-boundaries), [REQ-SEC-010](security.md#req-sec-010-path-traversal-prevention-on-storage-endpoints)

**Verification:** Automated: [tls-legacy-probe.test.js](../../host/__tests__/tls-legacy-probe.test.js), [normalize-https-origin.test.js](../../host/__tests__/normalize-https-origin.test.js), [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js); Manual: [Pentest record inspection](../../documentation/lanes/ci-cd.md#pentest-record-inspection)

**Status:** Implemented

---

### REQ-OPS-006: Idle containers stop metered container resources

**Intent:** Containers that are not actively in use must stop and go to sleep so Container vCPU, provisioned-memory, and local-disk metering ends. The cost model is operator-facing and distinguishes Container metering from the rest of the Cloudflare platform.

**Applies To:** Admin

**Acceptance Criteria:**

1. After the configured idle period without user input, Codeflare initiates Stop as specified in [REQ-SESSION-004 AC4](session-lifecycle.md#req-session-004-idle-containers-sleep-after-configurable-timeout). <!-- @test: src/__tests__/routes/session-shutdown.test.ts (REQ-SESSION-043: %s Stop shares one save, consolidation and exit with the other trigger) --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/container-metrics.ts::parseSleepAfterMs --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SESSION-004: %s stays alive until its configured idle deadline and then requests SIGTERM) --> <!-- @test: src/__tests__/container-metrics.test.ts (idle timeout resolution (REQ-OPS-006 AC1) / REQ-OPS-017 (sleepAfter fail-safe invariants)) -->
2. After Codeflare stops a Container and it sleeps, its vCPU, provisioned-memory, and local-disk metering stops. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @manual: Record the Container's vCPU, provisioned-memory, and local-disk usage in Cloudflare analytics; let Codeflare idle-stop it; confirm it is sleeping and all three usage totals stop increasing while it remains stopped. -->
3. Local disk is ephemeral and restart restores durable files from R2. <!-- @manual -->
4. Workers, Durable Objects, R2, requests, logs, storage, and network may still incur charges. <!-- @manual -->
5. Operator cost estimates state workload assumptions and applicable current Cloudflare rates, separating Container costs from shared account-level platform costs; no fixed per-user price is promised. <!-- @manual: Use current Cloudflare pricing and the intended active-session workload to calculate Container cost separately from other platform charges before approving spend. -->

**Constraints:**

- CPU is billed on active usage only; Memory and disk are billed on provisioned resources during active time.
- R2 storage is billed by GB-month, with a free tier covering small workspaces.
- Cost scales per active session, not per user.
- Idle defaults, selectable presets and legacy-value handling live in [REQ-SESSION-004](session-lifecycle.md#req-session-004-idle-containers-sleep-after-configurable-timeout) and [REQ-SESSION-014](session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings).
- Idle-timeout persistence + lifecycle mechanics live in [REQ-OPS-016](#req-ops-016-sleepafter-preference-persistence-and-lifecycle).
- Idle-timeout fail-safe invariants live in [REQ-OPS-017](#req-ops-017-sleepafter-fail-safe-invariants).

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts); Manual: [Idle metering and identity lifecycle acceptance](../../documentation/lanes/deployment.md#idle-metering-and-identity-lifecycle-acceptance)

**Status:** Implemented

---

### REQ-OPS-007: Container specs configurable per environment

**Intent:** Container resource allocation (CPU, memory, disk) must be configurable per deployment environment to balance cost and performance.

**Applies To:** Admin

**Acceptance Criteria:**

1. Per-deployment resource profiles (CPU in vCPU, memory in GiB, disk in GB) are low 0.25/1/4, default and saas 1/3/6, and high 2/6/12. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @manual -->
2. All tiers default to 10 concurrent instances. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @manual -->
3. The concurrent-instance cap is overridable per deployment and must be a positive integer. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @manual -->
4. Per-user concurrent session limits are configurable per deployment, with separate defaults for regular users (3) and admins (10). <!-- @impl: src/lib/constants.ts::getMaxSessions --> <!-- @manual -->
5. Tier and instance configuration is applied at deploy time, not at runtime. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @manual -->
6. Only Enterprise Integration restricts container placement to Eastern and Western Europe, near its workspace storage. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @test: host/__tests__/workflow-deploy-max-instances.test.js (REQ-OPS-007 AC6: only Enterprise Integration places containers near its European storage) -->

**Constraints:**

- The default resource tier is used when none is explicitly configured.
- The concurrent-instance cap is passed safely (no shell interpolation).
- Session limits omitted from the deploy fall back to backend defaults.

**Priority:** P1

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [Container allocation](../../host/__tests__/workflow-deploy-max-instances.test.js); Manual: [Allocation and image binding acceptance](../../documentation/lanes/deployment.md#allocation-and-image-binding-acceptance)

**Status:** Implemented

---

### REQ-OPS-008: Stress testing validates rate limits and concurrency

**Intent:** Load testing validates that rate limiting, session lifecycle, storage operations, and API throughput behave correctly under high load.

**Applies To:** User

**Acceptance Criteria:**

1. The stress-test workflow runs on manual dispatch against the integration environment. <!-- @test: host/__tests__/workflow-stress-test.test.js (REQ-OPS-008 AC1: stress-test workflow triggers on workflow_dispatch targeting the integration environment) --> <!-- @manual -->
2. Load tests cover API throughput, rate-limit validation, session-record lifecycle, and storage operations. Integration load and limiter enforcement require separate target modes; selecting all suites does not prove both. <!-- @test: host/__tests__/workflow-stress-test.test.js (REQ-OPS-008 AC2: k6 stress tests cover API throughput, session lifecycle, storage operations, and rate-limit validation) --> <!-- @manual -->
3. The Integration environment's concurrency override defaults to zero. A positive override changes load levels without changing latency thresholds; it is not a per-dispatch input. <!-- @test: host/__tests__/workflow-stress-test.test.js (REQ-OPS-008: Stress testing validates rate limits and concurrency) --> <!-- @manual -->

**Constraints:** Stress testing targets integration environments only.

**Priority:** P2

**Dependencies:** [REQ-SEC-007](security.md#req-sec-007-rate-limiting-infrastructure), [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline), [REQ-OPS-164](#req-ops-164-integration-stress-mode-runtime-boundary)

**Verification:** Manual: [Stress acceptance record inspection](../../documentation/lanes/ci-cd.md#stress-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-164: Integration stress-mode runtime boundary

**Intent:** Integration stress mode permits bounded campaign traffic without admitting the bypass in SaaS.

**Applies To:** User

**Acceptance Criteria:**

1. In stress-test deployment mode, all HTTP and WebSocket rate limits are bypassed to allow high virtual-user counts through a single service-token identity. <!-- @impl: src/middleware/rate-limit.ts::createRateLimiter --> <!-- @test: src/__tests__/middleware/rate-limit.test.ts (createRateLimiter / REQ-SEC-007 AC1 (factory keyed by bucketName with CF-Connecting-IP fallback) / REQ-SEC-007 AC2 (KV primary + in-memory fallback with TTL) / REQ-SEC-007 AC3 (429 with RATE_LIMIT_ERROR) / REQ-SEC-007 AC4 (X-RateLimit headers) / REQ-SEC-019 AC5 (STRESS_TEST_MODE bypass)) -->
2. The HTTP and WebSocket rate-limit bypasses share one warning per Worker instance, emitted when the bypass activates. <!-- @impl: src/middleware/rate-limit.ts::warnStressTestBypass --> <!-- @test: src/__tests__/middleware/rate-limit.test.ts (REQ-OPS-008 AC5: one-time warning per isolate) -->
3. Stress-test mode must not be active alongside SaaS mode; the combination returns 503 to all requests. <!-- @impl: src/index.ts::requestRouter --> <!-- @test: src/__tests__/index.test.ts (REQ-SEC-019 / REQ-OPS-164 AC3: returns secured 503 for $surface with $mode SaaS and active stress) --> <!-- @test: src/__tests__/index.test.ts (REQ-OPS-008 AC6 (SAAS_MODE + STRESS_TEST_MODE conflict guard)) --> <!-- @manual -->

**Constraints:**

- Stress testing targets integration environments only.
- The rate-limit bypass incurs zero additional storage overhead.

**Priority:** P2

**Dependencies:** [REQ-SEC-007](security.md#req-sec-007-rate-limiting-infrastructure), [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [rate-limit.test.ts](../../src/__tests__/middleware/rate-limit.test.ts), [index.test.ts](../../src/__tests__/index.test.ts); Manual: [Stress acceptance record inspection](../../documentation/lanes/ci-cd.md#stress-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-009: Supply chain security monitoring

**Intent:** The project's open-source supply chain security posture must be continuously monitored and reported.

**Applies To:** User

**Acceptance Criteria:**

1. The OSSF Scorecard workflow runs on push to main and weekly. <!-- @manual -->
2. Scorecard results are uploaded to GitHub Security. <!-- @manual -->
3. A manual dispatch on the repository default branch runs Scorecard. <!-- @impl: .github/workflows/scorecard.yml::scorecard --> <!-- @test: host/__tests__/scorecard-workflow.test.js (REQ-OPS-009: Scorecard default-branch dispatch routing) -->
4. A non-default manual dispatch records an explicit successful no-op instead of invoking Scorecard's unsupported branch path. <!-- @impl: .github/workflows/scorecard.yml::unsupported-ref --> <!-- @test: host/__tests__/scorecard-workflow.test.js (REQ-OPS-009: Scorecard default-branch dispatch routing) -->

**Constraints:**

- Push-triggered and weekly scans provide continuous monitoring; default-branch manual dispatch remains available for explicit rescans.
- Repository security controls are independent of a Scorecard run ([REQ-OPS-169](#req-ops-169-repository-supply-chain-controls)).
- High-severity dependency audits and dependency-review enforcement are owned by [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit); not duplicated here.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [scorecard-workflow.test.js](../../host/__tests__/scorecard-workflow.test.js); Manual: [repository supply-chain acceptance](../../documentation/lanes/ci-cd.md#repository-supply-chain-acceptance)

**Status:** Implemented

---

### REQ-OPS-169: Repository supply-chain controls

**Intent:** Keep repository-level secret and dependency protection enabled independently of scheduled supply-chain assessments.

**Applies To:** Admin

**Acceptance Criteria:**

1. Repository-level secret scanning with push protection is enabled. <!-- @manual -->
2. Dependabot security updates are enabled at the repository level. <!-- @manual -->

**Constraints:** Push protection guards against pushes containing detected secrets; it does not prove a local commit is secret-free.

**Priority:** P1

**Dependencies:** None.

**Verification:** Manual: [repository security settings inspection](../../documentation/lanes/ci-cd.md#repository-supply-chain-acceptance)

**Status:** Implemented

---

### REQ-OPS-010: Graceful container shutdown preserves data

**Intent:** Container shutdown must complete a final sync to R2 before termination to prevent data loss.

**Applies To:** User

**Acceptance Criteria:**

1. The container image declares a graceful-stop signal that the entrypoint trap can catch. <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC1: the container image declares STOPSIGNAL SIGINT) --> <!-- @manual -->
2. The container entrypoint's trap handler catches the graceful-stop signal. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC2: the container entrypoint trap handler catches SIGINT/SIGTERM signals) -->
3. The trap handler terminates the background sync daemon using a durable PID record as the sole mechanism. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC3 / REQ-OPS-048 AC1: trap handler kills services through protected runtime PID files) -->
4. For ordinary sessions, final bidirectional sync to R2 runs before exit, allowing admitted deletions up to 100% without an absolute file-count cap; restricted operator sessions drain only accepted explicit uploads and never start bisync. <!-- @impl: entrypoint.sh::bisync_with_r2 --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC4 / REQ-STOR-003 AC6: final, periodic, and baseline bisync preserve the 100-percent deletion policy) -->
5. The shutdown sync runs even when the initial sync timed out. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC5: bisync-initialized flag is touched on the timeout path to ensure final bisync runs) -->
6. The terminal server is terminated after the final sync completes. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 AC6: terminal server is killed after the final sync completes) -->
7. Fatal startup retains its nonzero exit status through shutdown cleanup. <!-- @impl: entrypoint.sh::shutdown_once --> <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010: fatal startup status survives EXIT cleanup without skipping final sync) --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010: fatal startup before the baseline still tears down without syncing) --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010: failed final sync is reported and fatal startup status still survives cleanup) -->

**Constraints:**

- The sync daemon's PID record is the sole mechanism for shutdown; no in-memory fallback exists.
- Final sync retains persistence filters and recovery exclusions; it has no absolute file-count deletion cap.
- Shutdown kills the background init subshell before the pidfile sweep, then waits for the daemon's rclone to exit before final sync, with a bounded wait and a watchdog shortened to match. <!-- @impl: entrypoint.sh::shutdown_handler --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 constraint3: final sync never races an unsettled daemon) --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPS-010 constraint3: daemon completion beyond five seconds permits final sync) -->

**Priority:** P0

**Dependencies:** [REQ-STOR-001](storage.md#req-stor-001-dedicated-per-user-r2-bucket)

**Verification:** Automated: [entrypoint-shutdown](../../host/__tests__/entrypoint-shutdown.test.js); Manual: [Final persistence acceptance](../../documentation/lanes/storage-and-sync.md#req-stor-005-final-persistence-acceptance)

**Status:** Implemented

---

### REQ-OPS-012: Per-environment container concurrency limit

**Intent:** Operators can control how many containers run concurrently per environment independently of resource tier.

**Applies To:** Admin

**Acceptance Criteria:**

1. Operators can override the default concurrent-instance cap per deployment. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @manual -->
2. The override is independent of resource tier. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @test: host/__tests__/workflow-deploy-max-instances.test.js (keeps the default cap and applies a valid override across resource profiles) --> <!-- @manual -->
3. An empty override leaves the default. A nonempty override must be one positive integer and invalid values fail before the configuration changes. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @test: host/__tests__/workflow-deploy-max-instances.test.js (REQ-OPS-012 AC3: rejects invalid whole values without changing the config) --> <!-- @manual -->
4. The override is applied at deploy time as part of the deployment configuration. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @test: host/__tests__/workflow-deploy-max-instances.test.js (keeps the default cap and applies a valid override across resource profiles) --> <!-- @manual -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [workflow-deploy-max-instances.test.js](../../host/__tests__/workflow-deploy-max-instances.test.js); Manual: [Allocation and image binding acceptance](../../documentation/lanes/deployment.md#allocation-and-image-binding-acceptance)

**Status:** Implemented

---

### REQ-OPS-013: Deploy command and post-deploy hooks

**Intent:** After the staged pipeline succeeds, the deploy job applies the worker name, runs `wrangler deploy`, sets worker secrets in one bulk call, and seeds the service user (stress-test identity) in KV so the deployed worker is fully configured and reachable.

**Applies To:** User

**Acceptance Criteria:**

1. The worker name is configurable per environment. <!-- @impl: .github/workflows/deploy.yml::WORKER_NAME --> <!-- @manual -->
2. The worker is deployed with runtime configuration variables applied. <!-- @impl: .github/workflows/deploy.yml::run_deploy --> <!-- @manual -->
3. Required worker secrets are written after deployment. <!-- @impl: .github/workflows/deploy.yml::Set worker secrets (bulk) --> <!-- @manual -->
4. The service user is seeded only when a service-auth secret is configured. <!-- @impl: scripts/ci/seed-service-user.sh::CF_ACCESS_CLIENT_SECRET --> <!-- @test: host/__tests__/seed-service-user.test.js (does nothing when neither service-auth secret is configured) --> <!-- @test: host/__tests__/seed-service-user.test.js (writes the fixed admin identity once when the first attempt succeeds) -->
5. Three failed seed attempts fail deployment instead of publishing partial configuration as successful. <!-- @impl: scripts/ci/seed-service-user.sh::attempt --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/seed-service-user.test.js (fails after three unsuccessful writes) -->

**Constraints:**

- Worker secrets are written after worker creation.
- Absent service auth skips seeding; configured seeding fails closed.
- [REQ-OPS-173](#req-ops-173-deployment-notification-sender-validation) governs optional notification configuration before promotion.

**Priority:** P0

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [seed-service-user](../../host/__tests__/seed-service-user.test.js); Manual: [Standard deployment verification](../../documentation/lanes/deployment.md#standard-deployment)

**Status:** Implemented

---

### REQ-OPS-173: Deployment notification sender validation

**Intent:** Optional notification configuration must be usable before promotion, with no secret values in deployment logs.

**Applies To:** User

**Acceptance Criteria:**

1. Deployment permits notification sender configuration to be absent; when any sender field is configured, all three fields must be present, valid, whitespace-trimmed, and internally consistent before Worker promotion. <!-- @impl: scripts/ci/validate-vapid-config.mjs::validateSubject --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (allows notifications to be omitted and validates a configured matching P-256 keypair before Worker promotion) -->
2. Deployment logs identify whether notification fields are configured without printing their values. <!-- @impl: scripts/ci/validate-vapid-config.mjs::required --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (rejects partial, whitespace, malformed, and mismatched configuration without printing key values) -->

**Constraints:** One repository-level sender identity is shared across deployment environments.

**Priority:** P0

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [notification deployment contract](../../host/__tests__/deploy-requires-tests.test.js)

**Status:** Implemented

---

### REQ-OPS-014: Container binding and scaling from image

**Intent:** After the image is pushed, deployment binds it to the configured resource tier and instance limit, with cache-buster control over the agent layer; user sessions land on that bound container.

**Applies To:** User

**Acceptance Criteria:**

1. Deployment binds the selected image: a freshly pushed registry tag or the verified digest of a reused image. The deploy step does not rebuild it. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @manual -->
2. Container resource sizing is applied per the configured tier (low, default/saas, or high). <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @manual -->
3. All tiers default to 10 concurrent instances; the cap is overridable per deployment. <!-- @impl: .github/workflows/deploy.yml::Apply container resource tier --> <!-- @manual -->
4. Cache bust bypasses registry reuse and supplies the current commit SHA to agent installation layers. A changed token invalidates affected layers while leaving unrelated BuildKit caching available; rerunning the same token does not guarantee a fresh layer. <!-- @impl: .github/workflows/deploy.yml::cache_bust --> <!-- @impl: .github/workflows/container-image.yml::Write cache buster (force fresh npm install layers) --> <!-- @impl: Dockerfile::.cache-bust --> <!-- @manual -->
5. Source-controlled container configuration disables SSH and contains no authorized key. <!-- @impl: wrangler.toml::containers.ssh --> <!-- @test: host/__tests__/container-ssh-config.test.js (keeps SSH disabled when the repository secret is absent) -->
6. The image workflow captures the content-addressed tag for downstream binding. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual -->

**Constraints:**

- The concurrent-instance cap is a positive integer and is passed safely (no shell interpolation).
- Resource tier is configured at deploy time, not at runtime.

**Priority:** P0

**Dependencies:** [REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push)

**Verification:** Automated: [container-ssh-config.test.js](../../host/__tests__/container-ssh-config.test.js); Manual: [Allocation and image binding acceptance](../../documentation/lanes/deployment.md#allocation-and-image-binding-acceptance)

**Status:** Implemented

---

### REQ-OPS-016: sleepAfter preference persistence and lifecycle

**Intent:** The user-configurable idle-timeout preference must survive container-orchestration resets; on startup the stored preference is validated; on shutdown it is cleaned up.

**Applies To:** Admin

**Acceptance Criteria:**

1. The idle-timeout preference is persisted durably so it survives container-orchestration resets. <!-- @impl: src/container/container-router.ts::dispatchInternalRoute --> <!-- @test: src/__tests__/container/lifecycle.test.ts (persists to DO storage on initial setBucketName) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (loads %s from DO storage on construction (storage key: sleepAfter)) -->
2. The preference is persisted on both initial bucket configuration and any subsequent updates. <!-- @impl: src/container/container-router.ts::dispatchInternalRoute --> <!-- @test: src/__tests__/container/lifecycle.test.ts (persists to DO storage on initial setBucketName) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (persists to DO storage on restart (409 path)) -->
3. Durable Object construction restores a supported idle-timeout preference from storage. An unsupported stored value must not replace the fail-safe default. <!-- @impl: src/container/index.ts::storedIdleTimeout --> <!-- @test: src/__tests__/container/lifecycle.test.ts (loads %s from DO storage on construction (storage key: sleepAfter)) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (rejects invalid values from storage and falls back to fail-safe 12h default) -->
4. On session destruction, the persisted preference is removed. <!-- @impl: src/container/index.ts::destroy --> <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-032 AC1/AC4-AC5: destroy preserves credentials, drains before sync, and clears storage) -->

**Constraints:**

- Persisted preference values are schema-validated on load; invalid values are treated as missing and trigger the fail-safe fallback in [REQ-OPS-017](#req-ops-017-sleepafter-fail-safe-invariants).

**Priority:** P0

**Dependencies:** [REQ-OPS-006](#req-ops-006-idle-containers-stop-metered-container-resources)

**Verification:** Automated: [lifecycle.test.ts](../../src/__tests__/container/lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPS-017: sleepAfter fail-safe invariants

**Intent:** Protect user work by applying valid timeout changes on the next idle check and reporting fallback to the maximum when the authoritative preference cannot be used.

**Applies To:** Admin

**Acceptance Criteria:**

1. An unresolved idle-timeout preference falls back to the maximum supported twelve hours, preserving user work. <!-- @impl: src/container/container-metrics.ts::parseSleepAfterMs --> <!-- @impl: src/container/container-metrics.ts::SLEEP_AFTER_FALLBACK_MS = 43_200_000 --> <!-- @test: src/__tests__/lib/sleep-timer-defaults.test.ts (parseSleepAfterMs - fail-safe direction) -->
2. Every idle-check tick resolves the persisted DO preference afresh; a valid change to that value takes effect within that cycle. Saving the account preference is separate: Start transfers it to the DO under [REQ-SESSION-014](session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings). <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (refreshes idleTimeoutPref from storage on every tick) -->
3. Previously resolved preferences may inform diagnostics or comparison, but never authorize a later idle decision. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (refreshes idleTimeoutPref from storage on every tick) -->
4. A missing, unsupported, malformed or failed read selects 12h for the current idle decision, never a shorter stale value. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/container-metrics.ts::parseSleepAfterMs --> <!-- @test: src/__tests__/lib/sleep-timer-defaults.test.ts (parseSleepAfterMs - fail-safe direction) --> <!-- @test: src/__tests__/container-metrics.test.ts (idle decision diagnostic contract: $provenance / $decision) -->
5. An idle check logs the first or changed missing/invalid preference fallback for that session generation. A failed storage read logs a warning on each failed check. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @manual -->

**Constraints:** None.

**Priority:** P0

**Dependencies:** [REQ-OPS-006](#req-ops-006-idle-containers-stop-metered-container-resources), [REQ-OPS-016](#req-ops-016-sleepafter-preference-persistence-and-lifecycle)

**Verification:** Automated: [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [sleep-timer-defaults.test.ts](../../src/__tests__/lib/sleep-timer-defaults.test.ts); Manual: [idle policy record acceptance](../../documentation/lanes/container.md#session-policy-and-preference-record-acceptance)

**Status:** Implemented

---

### REQ-OPS-018: Weekly fuzz testing

**Intent:** Property-based fuzz testing identifies edge-case bugs in input parsing and state transitions on a weekly schedule and in normal CI for PRs to either protected branch.

**Applies To:** User

**Acceptance Criteria:**

1. The fuzz workflow runs on PRs to `main` and `develop`. <!-- @impl: .github/workflows/fuzz.yml::pull_request = branches: [main, develop] --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-018/019: protected branch required-check triggers) -->
2. Fuzz testing uses fast-check with 50,000 iterations for property-based testing. <!-- @manual -->
3. The fuzz workflow runs weekly (Sunday 04:00 UTC). <!-- @manual -->
4. The fuzz workflow supports `workflow_dispatch`. <!-- @manual -->
5. Root, frontend, and host fuzz dependencies use the shared lock-keyed, bounded-retry installer before their suites execute. <!-- @impl: .github/actions/install-deps/action.yml::runs --> <!-- @impl: .github/workflows/fuzz.yml::fuzz --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (shared CI components) --> <!-- @test: host/__tests__/install-deps.test.js (shared dependency installer contract) -->

**Constraints:**

- Extended runs retain the workflow timeout; dependency installation remains bounded and retryable.
- The [docs-only exception](#req-ops-177-verified-docs-only-pr-updates) skips the fuzz job without changing its triggers.

**Priority:** P1

**Dependencies:** [REQ-SEC-008](security.md#req-sec-008-security-headers-on-every-response), [REQ-SEC-009](security.md#req-sec-009-input-validation-at-system-boundaries), [REQ-SEC-010](security.md#req-sec-010-path-traversal-prevention-on-storage-endpoints)

**Verification:** Automated: [develop-required-checks.test.js](../../host/__tests__/develop-required-checks.test.js), [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js), [install-deps.test.js](../../host/__tests__/install-deps.test.js); Manual: [Fuzz record inspection](../../documentation/lanes/ci-cd.md#fuzz-record-inspection)

**Status:** Implemented

---

### REQ-OPS-171: Managed release activation fuzz cases

**Intent:** The managed release activation tests check that concurrency and conflicting identities cannot displace a valid winner.

**Applies To:** User

**Acceptance Criteria:**

1. Managed release activation fuzzing preserves a newer compatible winner. <!-- @impl: src/lib/remote-curation-cache.ts::activateCachedManagedRelease --> <!-- @test: src/__tests__/fuzz/runtime-config.fuzz.test.ts (never replaces a newer compatible active release with an older candidate) -->
2. Managed release activation fuzzing rejects conflicting identity at the same sequence. <!-- @impl: src/lib/remote-curation-cache.ts::activateCachedManagedRelease --> <!-- @test: src/__tests__/fuzz/runtime-config.fuzz.test.ts (rejects conflicting release identity at the same sequence) -->

**Constraints:** Deterministic and capped cases retain their existing execution bounds.

**Priority:** P1

**Dependencies:** [REQ-OPS-018](#req-ops-018-weekly-fuzz-testing)

**Verification:** Automated: [runtime-config.fuzz.test.ts](../../src/__tests__/fuzz/runtime-config.fuzz.test.ts)

**Status:** Implemented

---

### REQ-OPS-019: Security-posture scanning workflows

**Intent:** CodeQL continuously checks the codebase for known vulnerability patterns outside the per-PR quality suite. [REQ-OPS-009](#req-ops-009-supply-chain-security-monitoring) owns the independent Scorecard assessment.

**Applies To:** User

**Acceptance Criteria:**

1. CodeQL runs on pushes to `main`. <!-- @manual -->
2. CodeQL runs on a weekly schedule. <!-- @manual -->
3. CodeQL uploads results to GitHub Security. <!-- @manual -->
4. CodeQL runs on PRs to `main` and `develop`. <!-- @impl: .github/workflows/codeql.yml::pull_request = branches: [main, develop] --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-018/019: protected branch required-check triggers) -->
5. CodeQL initialization, autobuild, and analysis run one compatible action release rather than mixing state formats across releases. <!-- @impl: .github/workflows/codeql.yml::github/codeql-action --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-019 AC7: CodeQL init, autobuild, and analyze use one compatible action release) -->
6. The CodeQL workflow uploads a GitHub Actions analysis alongside both JavaScript/TypeScript shards; its gate requires all three. <!-- @impl: .github/workflows/codeql.yml::analyze --> <!-- @test: host/__tests__/develop-required-checks.test.js (scans Actions and both disjoint CodeQL source shards behind the stable Analyze gate) --> <!-- @manual: documentation/lanes/ci-cd.md#codeql-and-scorecard-record-inspection -->

**Constraints:**

- CodeQL runs independently of the per-PR quality gates.
- The [docs-only exception](#req-ops-177-verified-docs-only-pr-updates) skips CodeQL jobs without changing its triggers.
- CodeQL supplies the required status on `main`; native CodeQL is distinct from the Actions `Analyze` aggregate.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [develop-required-checks.test.js](../../host/__tests__/develop-required-checks.test.js); Manual: [CodeQL and Scorecard record inspection](../../documentation/lanes/ci-cd.md#codeql-and-scorecard-record-inspection)

**Status:** Implemented

---

<a id="req-ops-020-agent-toolchain-shadow-pin-freshness"></a>
### REQ-OPS-020: Shadow-pin version bump automation

**Intent:** Every release pin outside a package manifest has one explicit weekly update owner and a fail-closed verification path.

**Applies To:** Operator

**Acceptance Criteria:**

1. Zoxide, yazi, and lazygit each have a parallel release-check job. <!-- @impl: .github/workflows/bump-shadow-pins.yml::zoxide --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::yazi --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::lazygit --> <!-- @manual -->
2. Actionlint and Antigravity each have a dedicated release-check job. <!-- @impl: .github/workflows/bump-shadow-pins.yml::actionlint --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::antigravity-cli --> <!-- @manual -->
3. The official Claude extension and supported agent CLIs each have a dedicated bump job whose compatibility PR runs the owned verification path. <!-- @impl: .github/workflows/bump-shadow-pins.yml::agent-clis --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::claude-vscode-extension --> <!-- @impl: .github/dependabot.yml::updates --> <!-- @manual -->
4. A binary bump without an authoritative upstream checksum invalidates its pinned artifact checksum for operator verification. <!-- @impl: .github/workflows/bump-shadow-pins.yml::lazygit --> <!-- @manual -->
5. Actionlint resolves its release-manifest checksum and re-verifies the artifact. <!-- @impl: .github/workflows/bump-shadow-pins.yml::actionlint --> <!-- @manual -->
6. Skip duplicate tool-version branches, but first qualify newer Pi runtimes against reviewed bytes and offline SDK and CLI preview tests; failure identifies the version and phase, fails the workflow and blocks publication. <!-- @impl: .github/workflows/bump-shadow-pins.yml::agent-clis --> <!-- @test: host/__tests__/shadow-pin-compatibility.test.js (REQ-OPS-020 AC6: Pi preparation and preview failures block the candidate before branch reuse) --> <!-- @manual -->
7. Graphify, Bun, Pi extensions, Impeccable, chrome-devtools-mcp, browser-run-mcp, uv, Go, Rust, GitHub CLI, rclone/gRPC/compress, image security overlays, k6, Trivy, security floors and governed CI Node patches each have a release-check job or matrix. <!-- @impl: scripts/ci/update-shadow-image-pins.mjs::updateShadowImagePins --> <!-- @impl: scripts/ci/update-npm-security-pins.mjs::updateNpmSecurityPins --> <!-- @test: host/__tests__/shadow-image-pin-update.test.js (REQ-OPS-020 AC4: rclone source checksum invalidates while matching CI archive remains authenticated) --> <!-- @test: host/__tests__/npm-security-pin-update.test.js (REQ-OPS-020: atomic Undici 7 overlay/floor/override candidate preserves separate major and unrelated packages) --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::graphify --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::bun --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::impeccable --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::chrome-devtools-mcp --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::browser-run-mcp --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::uv --> <!-- @manual -->

**Notes:** Release qualification procedures are documented in the [CI/CD lane](../../documentation/lanes/ci-cd.md).

**Constraints:**

- A failed candidate compatibility check fails the bump and identifies the affected component and version in an Actions error before publication. <!-- @impl: .github/workflows/bump-shadow-pins.yml::Report failed shadow pin --> <!-- @test: host/__tests__/shadow-pin-compatibility.test.js (REQ-OPS-020: failed update jobs identify their own candidate without publishing a successful status) -->
- Independent matrix candidates keep their own outcomes. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions-publish --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-025: Plan Mode qualification must succeed before publishing) -->
- Check both context-mode installations, the Chrome DevTools MCP timeout patch and reviewed rclone source against the candidate, not the previous pin. <!-- @impl: .github/workflows/bump-shadow-pins.yml::chrome-devtools-mcp --> <!-- @test: host/__tests__/shadow-pin-compatibility.test.js (REQ-OPS-020: ${name} rejects an incompatible locked candidate before push) --> <!-- @impl: scripts/ci/rclone-bookkeeping-source.py::main --> <!-- @test: host/__tests__/shadow-pin-compatibility.test.js (REQ-OPS-020: an unreviewed rclone bump must not qualify against the previous source) -->
- Without a bump, Chrome still qualifies the checked-out image lock without publishing. <!-- @impl: .github/workflows/bump-shadow-pins.yml::chrome-devtools-mcp --> <!-- @test: host/__tests__/shadow-pin-compatibility.test.js (REQ-OPS-020: ${name} rejects an incompatible locked candidate before push) -->
- Pi extensions without a dedicated patch or qualification suite must load their image entrypoint under the locked SDK. <!-- @impl: scripts/ci/qualify-pi-extension.sh::pi-web-access --> <!-- @test: host/__tests__/shadow-pin-compatibility.test.js (REQ-OPS-020: Pi loader diagnostics fail extension bumps even when Pi exits zero) -->
- The owned Browser IDE extension's npm dependencies remain Dependabot-owned.
- The read-only Pi Web preflight runs the production preparer against the newer eligible candidate in a disposable checkout, rejecting source drift. <!-- @impl: scripts/ci/prepare-pi-web-candidate.mjs::--qualify --> <!-- @test: scripts/ci/smoke-pi-web-candidate.mjs (Pi Web candidate preflight accepted compatible source and refused patch drift) --> <!-- @impl: image/pi-web/prepare-client.mjs::replaceReviewed --> <!-- @impl: image/pi-web/prepare-client.mjs::requireReviewedBinding -->
- Chromium must verify that installation with the checkout’s Codeflare plugin for reading position, concurrent output, Events, keyboard cycles, questionnaires and task edits. <!-- @impl: scripts/ci/smoke-pi-web-system-rows.mjs::verifyHandsOffHistory --> <!-- @test: host/__tests__/pi-web-candidate.test.js (REQ-OPS-020: read-only Shadow Pins runs mounted qualification only for newer eligible Pi Web) -->
- Failed or incomplete checks report the Pi Web candidate version and failed phase without publishing a bump. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-web --> <!-- @manual: documentation/lanes/ci-cd.md#shadow-pin-acceptance-record-inspection -->
- Impeccable automation defers an unreviewed skill release until its matching engine and bundle are qualified together. <!-- @impl: .github/workflows/bump-shadow-pins.yml::impeccable --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (defers an unreviewed Impeccable release before preparing a bump) -->
- Configured release-metadata credentials go only to the GitHub API, never public archive or checksum downloads. <!-- @impl: scripts/ci/update-shadow-image-pins.mjs::request --> <!-- @test: host/__tests__/shadow-image-pin-resolution.test.js (REQ-OPS-020: GitHub release metadata uses the configured token rather than anonymous rate limits) --> <!-- @test: host/__tests__/shadow-image-pin-resolution.test.js (REQ-OPS-020: release metadata authentication never reaches public checksum downloads) -->
- GitHub CLI support files and the rebuilt executable advance together with the exact source commit, digest and build epoch. <!-- @impl: scripts/ci/update-shadow-image-pins.mjs::updateShadowImagePins --> <!-- @test: host/__tests__/shadow-image-pin-update.test.js (REQ-OPS-020: GitHub CLI support package and rebuilt runtime advance together) -->

**Priority:** P2

**Dependencies:** None.

**Verification:** Manual: [Shadow pin acceptance record inspection](../../documentation/lanes/ci-cd.md#shadow-pin-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-055: Herdr release integration

**Intent:** Herdr release automation keeps the version, release provenance and launcher pin coherent.

**Applies To:** Operator

**Acceptance Criteria:**

1. Herdr has one weekly release-check job that skips an existing bump branch for the same release. <!-- @impl: .github/workflows/bump-shadow-pins.yml::herdr --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (keeps current Herdr pins coherent and wires release and packaged-runtime jobs) --> <!-- @manual -->
2. A Herdr bump advances its version, commit, checksum, provenance, and launcher pin in one pull request. <!-- @impl: .github/workflows/bump-shadow-pins.yml::herdr --> <!-- @manual: Review the files changed by a generated Herdr bump pull request. -->
3. A Herdr bump does not rewrite workflow files. <!-- @impl: .github/workflows/bump-shadow-pins.yml::herdr --> <!-- @manual: Review the generated Herdr bump pull request and confirm it contains no workflow-file changes. -->

**Constraints:** Herdr remains a coordinated GitHub release binary outside Dependabot ownership.

**Priority:** P1

**Dependencies:** [REQ-OPS-020](#req-ops-020-shadow-pin-version-bump-automation)

**Verification:** Manual: [Shadow pin acceptance record inspection](../../documentation/lanes/ci-cd.md#shadow-pin-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-174: Packaged Herdr runtime conformance

**Intent:** An incompatible or mismatched Herdr binary fails image qualification before deployment, whether or not it was built from an automated bump.

**Applies To:** Operator

**Acceptance Criteria:**

1. Packaged-image CI rejects a Herdr release whose consumed pane-scroll or agent-status subscription API is incompatible. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Container-image CI executes the pinned Herdr binary's schema command and enforces the consumed fields, subscription type, and semantic statuses. -->
2. Packaged-image CI derives the expected Herdr version from committed provenance and requires an exact output match. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @impl: scripts/ci/verify-herdr-version.mjs::actualOutput --> <!-- @test: host/__tests__/herdr-version-verifier.test.js (REQ-OPS-055: accepts the exact version recorded in provenance) --> <!-- @test: host/__tests__/herdr-version-verifier.test.js (REQ-OPS-055: rejects output that merely contains the provenance version) -->

**Constraints:** A generated bump or upstream release ID is not packaged-binary evidence.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [herdr-version-verifier.test.js](../../host/__tests__/herdr-version-verifier.test.js); Manual: [Shadow pin acceptance record inspection](../../documentation/lanes/ci-cd.md#shadow-pin-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-041: Least-privilege workflow-tool pin updates

**Intent:** Routine workflow-tool bumps remain pushable by the standard GitHub Actions token without granting automation permission to rewrite workflow logic.

**Applies To:** Operator

**Acceptance Criteria:**

1. Zizmor, actionlint, governed CI Node/Trivy pins and rclone CI artifact pins update only validated non-workflow data, allowing the least-privilege GitHub Actions token to push their branches without workflow-write permission. <!-- @impl: scripts/ci/workflow-tool-pins.mjs::updateWorkflowToolPin --> <!-- @impl: scripts/ci/workflow-tool-pins.mjs::stageDefaultManifest --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::zizmor --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::actionlint --> <!-- @test: host/__tests__/workflow-tool-pins.test.js (REQ-OPS-041: least-privilege workflow-tool pin updates) --> <!-- @impl: scripts/ci/update-shadow-image-pins.mjs::updateShadowImagePins --> <!-- @test: host/__tests__/shadow-image-pin-update.test.js (REQ-OPS-020: CI-only pins update data rather than executable workflows; Node remains patch-only) --> <!-- @test: host/__tests__/shadow-image-pin-update.test.js (REQ-OPS-020 AC4: rclone source checksum invalidates while matching CI archive remains authenticated) -->

**Constraints:** GitHub Actions referenced through `uses:` remain pinned directly to immutable commits in workflow files.

**Priority:** P1

**Dependencies:** [REQ-OPS-020](#req-ops-020-shadow-pin-version-bump-automation), [REQ-OPS-021](#req-ops-021-workflow-file-static-analysis)

**Verification:** Automated: [workflow-tool-pins.test.js](../../host/__tests__/workflow-tool-pins.test.js), [shadow-image-pin-update.test.js](../../host/__tests__/shadow-image-pin-update.test.js)

**Status:** Implemented

---

<a id="req-ops-033-generated-seed-and-prewarm-lock-integrity"></a>
<a id="req-ops-033-build-dependencies-have-committed-integrity"></a>
### REQ-OPS-033: Lock-Backed NPM Bump Coherence

**Intent:** Automated npm release bumps must reject stale inputs and move each exact manifest pin with its owning committed lock.

**Applies To:** Operator

**Acceptance Criteria:**

1. For non-Pi packages, the shared manifest updater changes only the requested dependency after an exact current-value match. <!-- @impl: scripts/update-npm-tool-manifests.mjs::updateNpmToolManifests --> <!-- @test: host/__tests__/npm-tool-manifest-update.test.js (REQ-OPS-033: lock-backed npm bump manifest updates) -->
2. Npm-tool bump jobs regenerate and commit each changed manifest's owning lock through one lifecycle-safe helper. <!-- @impl: scripts/regenerate-npm-package-lock.mjs::packageDirectory --> <!-- @impl: scripts/update-pi-runtime-artifacts.mjs::updatePiRuntimeArtifacts --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::context-mode --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::bun --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::chrome-devtools-mcp --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::browser-run-mcp --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::agent-clis --> <!-- @test: host/__tests__/npm-package-lock-regeneration.test.js (REQ-OPS-033: lifecycle-safe npm lockfile regeneration) --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions-publish -->
3. Jobs that publish npm bumps may open a bump only for a strictly newer numeric semantic version. <!-- @impl: scripts/ci/semver-forward.mjs::strictSemverUpgrade --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: host/__tests__/semver-forward.test.js (strictSemverUpgrade) --> <!-- @test: host/__tests__/semver-forward.test.js (shadow-pin workflow forward-only routing) -->
4. Equal or older npm-cooldown candidates do not open a bump. <!-- @impl: scripts/ci/semver-forward.mjs::strictSemverUpgrade --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: host/__tests__/semver-forward.test.js (strictSemverUpgrade) --> <!-- @test: host/__tests__/semver-forward.test.js (shadow-pin workflow forward-only routing) -->
5. Malformed npm-cooldown candidates fail before mutation. <!-- @impl: scripts/ci/semver-forward.mjs::strictSemverUpgrade --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: host/__tests__/semver-forward.test.js (strictSemverUpgrade) --> <!-- @test: host/__tests__/semver-forward.test.js (shadow-pin workflow forward-only routing) -->

**Constraints:** Package updates remain subject to the configured supply-chain cooldown and normal PR review.

**Priority:** P2

**Dependencies:** [REQ-OPS-020](#req-ops-020-shadow-pin-version-bump-automation)

**Verification:** Automated: [npm-package-lock-regeneration.test.js](../../host/__tests__/npm-package-lock-regeneration.test.js), [npm-tool-manifest-update.test.js](../../host/__tests__/npm-tool-manifest-update.test.js), [semver-forward.test.js](../../host/__tests__/semver-forward.test.js)

**Status:** Implemented

---

<a id="req-ops-054-committed-npm-runtime-lock-integrity"></a>
### REQ-OPS-054: Committed NPM Runtime Lock Integrity

**Intent:** Committed npm runtime locks must preserve reviewed dependency security floors and release-family coherence.

**Applies To:** Operator

**Acceptance Criteria:**

1. Committed runtime locks and overrides cannot reinstall versions below the reviewed security floors. <!-- @impl: preseed/npm-tools/package.json::"ip-address" = "10.7.8" --> <!-- @impl: preseed/agents/pi/package-lock.json::node_modules/ip-address --> <!-- @impl: preseed/agents/claude/browser-run-mcp/package-lock.json::node_modules/ip-address --> <!-- @impl: preseed/npm-tools/package.json::overrides --> <!-- @impl: preseed/agents/pi/package.json::overrides --> <!-- @impl: host/package-lock.json::"node_modules/dompurify" = "3.5.1" --> <!-- @impl: landing/package.json::overrides = "devalue": "5.9.4" --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (pins patched versions across every affected committed runtime tree) --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (REQ-OPS-054: excludes the reviewed DOMPurify advisory ranges) --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (REQ-OPS-054: excludes the six devalue serialization advisory ranges) --> <!-- @impl: package-lock.json::"node_modules/source-map-js" = "1.3.0" --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (REQ-OPS-054: excludes the indexed source-map section-offset advisory range) -->
2. Every Claude platform package in the privileged npm runtime lock matches the exact Claude CLI manifest pin. <!-- @impl: preseed/npm-tools/package-lock.json::node_modules/@anthropic-ai/claude-code --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (locks every Claude platform package at the exact CLI release) -->
3. The Browser Run MCP, shared npm-tools, and Pi runtime locks contain no fast-uri or resolve only fast-uri 3.1.8 or later. <!-- @impl: preseed/agents/claude/browser-run-mcp/package-lock.json::"node_modules/fast-uri" = "3.1.9" --> <!-- @impl: preseed/agents/pi/package-lock.json::"node_modules/fast-uri" = "3.1.9" --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (pins patched versions across every affected committed runtime tree) -->
4. Affected npm runtime dependency trees exclude the reviewed high-severity libheif out-of-bounds write exposure. <!-- @impl: package-lock.json::"node_modules/sharp" = "0.35.5" --> <!-- @impl: .github/npm-tools/wrangler/package-lock.json::"node_modules/sharp" = "0.35.5" --> <!-- @impl: landing/package-lock.json::"node_modules/sharp" = "0.35.5" --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (pins patched versions across every affected committed runtime tree) -->
5. Root Wrangler, Workers Utils and Miniflare requesting Undici 8 resolve 8.13.1+ on that major. Legacy root consumers and workflow Wrangler retain patched Undici 7 (7.29.1+); Landing retains Undici 8 (8.10.2+); manifest overrides cannot restore a vulnerable version. <!-- @impl: package.json::overrides --> <!-- @impl: .github/npm-tools/wrangler/package.json::overrides --> <!-- @impl: landing/package-lock.json::node_modules/undici --> <!-- @impl: scripts/apply-npm-security-lock-pins.mjs::main --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (pins patched versions across every affected committed runtime tree) --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (replaces every vulnerable bundled security pin and preserves unrelated packages) -->

6. Npm lock regeneration preserves reviewed security floors and unrelated package records rather than restoring vulnerable versions. <!-- @impl: scripts/apply-npm-security-lock-pins.mjs::main --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (replaces every vulnerable bundled security pin and preserves unrelated packages) -->
7. The shared npm-tools 3.1.9 fast-uri override remains in place even when that dependency is absent. <!-- @impl: preseed/npm-tools/package.json::"fast-uri" = "3.1.9" --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (pins patched versions across every affected committed runtime tree) -->

**Constraints:**

- Runtime-lock changes remain subject to normal PR review.

- Root, workflow Wrangler and Landing require `ws` 8.x ≥8.23.4. <!-- @impl: package.json::overrides --> <!-- @impl: .github/npm-tools/wrangler/package.json::overrides --> <!-- @impl: landing/package.json::overrides --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (keeps ws outside the advisory ranges in the root, workflow Wrangler and Landing locks) -->
- Root and Pi Web: `glob` ≥15.0.14. <!-- @impl: package.json::overrides --> <!-- @impl: image/pi-web/package.json::overrides --> <!-- @test: scripts/ci/smoke-pi-web-candidate.mjs (verifyGlobConsumers) --> <!-- @impl: package-lock.json::node_modules/glob --> <!-- @impl: image/pi-web/package-lock.json::node_modules/glob --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (REQ-OPS-054: excludes vulnerable glob versions in the root override and lock) --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (REQ-OPS-054: excludes vulnerable glob versions in Pi Web) -->
- Root, Pi agent, shared npm-tools and Pi Web: `minimatch` 11.x ≥11.0.25, `@isaacs/nonrecursive-glob-match` 1.x ≥1.1.11. <!-- @impl: scripts/apply-npm-security-lock-pins.mjs::main --> <!-- @impl: image/pi-web/package-lock.json::node_modules/minimatch --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (locks patched minimatch and its compatible matcher in all four affected trees) -->
- Host: `es-toolkit` ≥1.53.1. <!-- @impl: host/package-lock.json::node_modules/es-toolkit --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (REQ-OPS-054: keeps domutils and es-toolkit above their security floors) -->
- Landing and Pi preseed: `domutils` ≥4.1.0 and `css-what` ≥8.1.0 (excludes GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff). <!-- @impl: landing/package.json::overrides --> <!-- @impl: preseed/agents/pi/package.json::overrides --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (REQ-OPS-054: keeps domutils and es-toolkit above their security floors) --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (REQ-OPS-054: keeps every Landing and Pi css-what resolution above the advisory floor) -->
- Security floors: affected ip-address 10.x ≥10.5.1 for NAT64 local-use classification; Pi undici 8.x ≥8.10.2 for decompression error handling.
- Host DOMPurify resolves 3.5.0 or later, excluding GHSA-p98j-92pf-mc4p, GHSA-qm7q-q8h9-jg8q, and GHSA-hrxw-jjj6-2g2j.
- Landing devalue resolves 5.9.3 or later, excluding the reviewed serialization advisory ranges.
- Root, workflow Wrangler and Landing require sharp ≥0.35.5 with bundled libvips ≥1.3.4 (librsvg GHSA-wq5f-xc86-pv6w).
- Root and Host require every source-map-js resolution ≥1.2.2 (indexed source-map denial of service GHSA-68fv-2mgg-jv7q).
- Every `semver` copy (including dev and optional): root, workflow Wrangler, Landing, Pi prewarm and shared npm-tools 7.x ≥7.8.6; Web UI absent or 6.x ≥6.3.2 (GHSA-rfgr-cjwv-66j6). <!-- @impl: preseed/agents/pi/package.json::overrides --> <!-- @impl: preseed/npm-tools/package.json::overrides --> <!-- @impl: package-lock.json::node_modules/semver --> <!-- @impl: .github/npm-tools/wrangler/package-lock.json::node_modules/semver --> <!-- @impl: landing/package-lock.json::node_modules/semver --> <!-- @impl: web-ui/package-lock.json::node_modules/@solidjs/vite-plugin --> <!-- @test: host/__tests__/npm-security-lock-pins.test.js (REQ-OPS-054: excludes vulnerable semver range parsers from all six affected locks) -->

**Priority:** P2

**Dependencies:** [REQ-OPS-033](#req-ops-033-lock-backed-npm-bump-coherence)

**Verification:** Automated: [dockerfile-dependency-integrity.test.js](../../host/__tests__/dockerfile-dependency-integrity.test.js), [npm-security-lock-pins.test.js](../../host/__tests__/npm-security-lock-pins.test.js), and [hosted Landing SVG and Pi HTML compatibility checks](../../documentation/lanes/ci-cd.md#test-workflow-detail). <!-- @test: host/__tests__/ci-workflow-hardening.test.js (REQ-OPS-054: routes Landing dependency inputs to the Host integrity guard) -->

**Status:** Implemented

---

### REQ-OPS-032: SilverBullet coupled-release automation

**Intent:** A SilverBullet release bump moves the server binary, authoritative digest, and vendored native worker as one verified unit so browser and server releases cannot drift.

**Applies To:** Operator

**Acceptance Criteria:**

1. The dedicated SilverBullet release job defers unsupported major upgrades and accepts only the authoritative asset integrity digest for a compatible Linux server archive. <!-- @impl: .github/workflows/bump-shadow-pins.yml::silverbullet --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (resolves the authoritative release digest through the workflow command boundary) -->
2. Applying the bump atomically updates the server version, artifact digest, vendored worker bytes, worker version annotation, and worker drift hash. <!-- @impl: .github/workflows/bump-shadow-pins.yml::silverbullet --> <!-- @impl: scripts/ci/update-silverbullet-pins.mjs::updateSilverBulletPins --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-032: SilverBullet coupled-pin automation) -->

**Constraints:**

- The downloaded archive is checksum-verified before execution, and its served version must match the release before its worker is accepted.
- Malformed metadata, an incomplete pin contract, or a worker without cache-bypassing precache fails closed.

**Priority:** P1

**Dependencies:** [REQ-OPS-020](#req-ops-020-shadow-pin-version-bump-automation), [REQ-VAULT-017](vault.md#req-vault-017-silverbullet-native-service-worker)

**Verification:** Automated: [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts)

**Status:** Implemented

---

### REQ-OPS-025: Pi preseed bump artifact coherence

**Intent:** Updating a Pi-owned package pin cannot leave its lockfile or embedded seed stale, and regeneration cannot execute dependency lifecycle scripts.

**Applies To:** Operator

**Acceptance Criteria:**

1. The context-mode job bumps its Claude-plugin and Pi-prewarm pins atomically in one PR. <!-- @impl: .github/workflows/bump-shadow-pins.yml::context-mode --> <!-- @manual -->
2. Context-mode and Pi-extension bumps regenerate the Pi package lock without executing runtime-layout package lifecycle scripts. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @impl: scripts/regenerate-npm-package-lock.mjs::packageDirectory --> <!-- @test: host/__tests__/npm-package-lock-regeneration.test.js (REQ-OPS-033: lifecycle-safe npm lockfile regeneration) -->
3. Those jobs regenerate the embedded agent seed from the updated manifest and lockfile. <!-- @impl: .github/workflows/bump-shadow-pins.yml::context-mode --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions-publish --> <!-- @manual -->
4. A Pi runtime-agent bump updates the shared image-tools lock, both prewarm dependency/override pins and lock, bundled-dependency integrity corrections, and embedded seed atomically. <!-- @impl: .github/workflows/bump-shadow-pins.yml::agent-clis --> <!-- @impl: scripts/update-pi-runtime-artifacts.mjs::updatePiRuntimeArtifacts --> <!-- @test: host/__tests__/npm-tool-manifest-update.test.js (REQ-OPS-025 AC4: updates every Pi runtime and prewarm artifact through one fail-closed operation) -->
5. A Pi-extension bump aligns matching pins in both runtime manifests and installation specifications, preserving unrelated dependencies. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-025 AC5: Pi extension bumps align both runtime manifests and install specs) -->
6. Plan Mode, Goal, Todo Loop, Subagents, Smart Compact, Smart Memory and Smart Session require exact locked image transforms. Rejection blocks receipt upload, push and PR creation. Todo Loop and all three Smart packages check version and source; each Smart entrypoint must be exclusive and behavior-tested. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @impl: scripts/ci/qualify-pi-extension.sh::pi-smart-compact --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-OPS-025: Smart Compact rejects incompatible candidates without writing) --> <!-- @manual: Inspect hosted transform acceptance and rejection on exact locked candidates; local fixtures do not establish non-publication. -->
7. Generated-artifact validation rejects drift in context-mode bump candidates. <!-- @impl: .github/workflows/test.yml::agent-seed.generated.ts is stale --> <!-- @manual -->

**Notes:** See [Shadow pin acceptance record inspection](../../documentation/lanes/ci-cd.md#shadow-pin-acceptance-record-inspection).

**Constraints:**

- Goal must match the reviewed archive and pass behavior tests. <!-- @impl: scripts/ci/qualify-pi-extension.sh::GOAL_CANDIDATE --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-OPS-025 AC6: the locked Goal matches the reviewed behavior fixture) -->
- Before receipt upload, both installed Pi CLIs load the same prepared Goal entrypoint offline and independently replay caches. <!-- @impl: scripts/ci/qualify-pi-extension.sh::GOAL_CANDIDATE --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-025: Plan Mode qualification must succeed before publishing) --> <!-- @manual: Inspect both offline loader runs and the matching hosted receipt. -->
- If no newer Goal is eligible or its branch exists, qualify the current lock without publishing. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-025: Plan Mode qualification must succeed before publishing) --> <!-- @manual: Inspect the locked Goal qualification and nonpublication for each hosted no-op in the linked acceptance procedure. -->
- Without a reviewed archive, defer Plan Mode branching, bump application and PR publication. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @manual: Inspect the hosted deferral result; a local test of the gate output alone does not establish that later steps were skipped. -->
- Verify Plan Mode’s locked version and integrity against that archive before installation. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-AGENT-152: Plan Mode shadow bumps execute the locked tool-policy preflight) -->
- Bind inputs before isolated qualification; a fresh publisher rejects receipt mismatches, reconstructs forward bumps and scopes tokens to push/PR creation. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions-publish --> <!-- @test: host/__tests__/rpiv-bump-gate.test.js (REQ-OPS-025: rejects candidate-modified locks before publication) --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-025: Plan Mode qualification must succeed before publishing) --> <!-- @manual: Inspect the hosted input-binding order, container boundary and matching publication receipt. -->
- Failure blocks only that extension; qualified siblings can publish that run. <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-025: Plan Mode qualification must succeed before publishing) --> <!-- @manual: Verify both outcomes in a hosted mixed-result run. -->
- Neither qualification nor publication checkout persists credentials. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions-publish -->
- The exact Plan Mode candidate must pass managed policy tests before publication. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @manual: Inspect the hosted policy result for the locked candidate. -->
- Load Plan Mode’s installed entrypoint in locked Pi before publication. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @manual: Inspect the hosted locked-Pi loader result for the same candidate. -->
- Offline locked Pi loads Subagents’ exact prepared entrypoint before receipt upload. <!-- @impl: scripts/ci/qualify-pi-extension.sh::patch-pi-subagents-notifications.mjs --> <!-- @manual: Inspect the hosted loader result for the same locked candidate. -->
- Either gate failure blocks pushes and PRs. <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-025: Plan Mode qualification must succeed before publishing) --> <!-- @manual: Verify the hosted publication boundary independently of the workflow fixture. -->

**Priority:** P2

**Dependencies:** [REQ-OPS-020](#req-ops-020-shadow-pin-version-bump-automation), [REQ-OPS-033](#req-ops-033-lock-backed-npm-bump-coherence), [REQ-AGENT-006](agents.md#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Automated: [npm-package-lock-regeneration.test.js](../../host/__tests__/npm-package-lock-regeneration.test.js), [npm-tool-manifest-update.test.js](../../host/__tests__/npm-tool-manifest-update.test.js), [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts), [semver-forward.test.js](../../host/__tests__/semver-forward.test.js), [pi-smart-compact-repair.test.js](../../host/__tests__/pi-smart-compact-repair.test.js); Manual: [Shadow pin acceptance record inspection](../../documentation/lanes/ci-cd.md#shadow-pin-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-178: Smart Compact qualification diagnostics

**Intent:** Operators can identify a blocked Pi extension bump without treating candidate output as workflow commands.

**Applies To:** Operator

**Acceptance Criteria:**

1. Both candidate output streams remain inside the suspended Actions command region, even without trailing newlines. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: host/__tests__/pi-shadow-pin-update.test.js (REQ-OPS-178: Shadow Pins reports Smart Compact qualification failure after restoring Actions commands) -->
2. Every isolated qualification failure, including setup, retains its exit status and reports the package and version after restoring any suspended Actions commands. For Smart Compact, Smart Memory and Smart Session, the error also names the patch. <!-- @impl: .github/workflows/bump-shadow-pins.yml::finish_qualification --> <!-- @test: host/__tests__/pi-shadow-pin-update.test.js (REQ-OPS-178: Shadow Pins reports Smart Compact qualification failure after restoring Actions commands) -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-OPS-025](#req-ops-025-pi-preseed-bump-artifact-coherence)

**Verification:** Automated: [pi-shadow-pin-update.test.js](../../host/__tests__/pi-shadow-pin-update.test.js)

**Status:** Implemented

---

### REQ-OPS-021: Workflow-file static analysis

**Intent:** Defects in the CI workflows themselves — injection vectors, unpinned actions, invalid workflow files — are caught by automation instead of being discovered as failed or silently misbehaving runs.

**Applies To:** Operator

**Acceptance Criteria:**

1. The standalone zizmor SARIF audit runs on every pull request touching workflow files and on workflow-touching pushes to `main`. <!-- @impl: .github/workflows/zizmor.yml::zizmor --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-021 AC1: audits workflow changes on pull requests and main pushes and gates merges through workflow-audit) -->
2. The audit's findings upload as SARIF to code scanning. <!-- @impl: .github/workflows/zizmor.yml::zizmor --> <!-- @manual -->
3. An actionlint check validates every workflow file using a checksum-pinned binary, catching errors GitHub reports only as jobless validation failures. <!-- @impl: scripts/ci/actionlint-input.mjs::actionlintInput --> <!-- @test: host/__tests__/actionlint-input.test.js (REQ-OPS-021 AC3: real pinned actionlint retains local target, input, expression and shell failures) --> <!-- @impl: .github/workflows/test.yml::workflow-audit --> <!-- @manual -->
4. The required `workflow-audit` lane enforces the same audit in PR Checks and fails the merge gate on any surviving finding. <!-- @impl: .github/workflows/test.yml::workflow-audit --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-021 AC1: audits workflow changes on pull requests and main pushes and gates merges through workflow-audit) --> <!-- @manual -->

**Constraints:**

- The zizmor audit runs offline; its online known-vulnerable-actions audit fails fatally on advisory-API outages.
- Correct findings carry reasoned inline suppressions, and the auditor version is pinned.
- Actionlint checks workflow `run:` syntax with ShellCheck at `--severity=error` (syntax/error class only).
- Pyflakes stays disabled; zizmor owns deeper script checks.
- [REQ-OPS-020](#req-ops-020-shadow-pin-version-bump-automation) owns weekly updates to the actionlint version and checksum shadow pins.

- Version-bound lint input changes only self-repository use-prefix scalars in memory, preserving source bytes, scripts and diagnostics while zizmor audits originals.

**Priority:** P2

**Dependencies:** None.

**Verification:** Automated: [develop-required-checks](../../host/__tests__/develop-required-checks.test.js), [actionlint-input](../../host/__tests__/actionlint-input.test.js); Manual: [Workflow audit record inspection](../../documentation/lanes/ci-cd.md#workflow-audit-record-inspection)

**Status:** Implemented

---

### REQ-OPS-022: Coverage-threshold gate fails closed on missing evidence

**Intent:** Every affected pull request runs the existing package coverage gate, and coverage evidence fails closed when it is missing, malformed, below the practical global floor, or below the bounded changed-production-line floor.

**Applies To:** Operator

**Acceptance Criteria:**

1. The shared coverage action asserts the reporter produced its summary table before evaluating anything else, so a run that died before emitting coverage fails instead of passing on the absence of a failure string. <!-- @impl: scripts/ci/check-coverage-result.mjs::evaluateCoverageResult --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (fails closed on coverage evidence and bounds the backend crash exception) -->
2. A reported coverage-threshold miss is fatal regardless of exit status. <!-- @impl: scripts/ci/check-coverage-result.mjs::evaluateCoverageResult --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (fails closed on coverage evidence and bounds the backend crash exception) -->
3. A reported test failure inside the coverage run is fatal regardless of exit status. <!-- @impl: scripts/ci/check-coverage-result.mjs::evaluateCoverageResult --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (fails closed on coverage evidence and bounds the backend crash exception) -->
4. The known teardown-crash fingerprint is tolerated only for backend coverage and only after the table, test-failure, and threshold checks have all passed. <!-- @impl: scripts/ci/check-coverage-result.mjs::evaluateCoverageResult --> <!-- @impl: .github/actions/merge-coverage/action.yml::Merge shard coverage and enforce thresholds --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (fails closed on coverage evidence and bounds the backend crash exception) -->
5. Pull requests run backend and frontend coverage when their package path is affected; push, merge-group, scheduled, and manually dispatched full runs retain both package threshold gates. <!-- @impl: .github/workflows/test.yml::coverage-backend --> <!-- @impl: .github/workflows/test.yml::coverage-frontend --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-022 AC5: merges affected package coverage only after matrix tests) -->
6. Affected pull-request packages enforce bounded changed-line coverage against sub-100% floors and reject missing, malformed or incomplete evidence. Existing Administration material-state UI exceptions and the application bootstrap are excluded from that gate. <!-- @impl: scripts/ci/check-coverage-result.mjs::evaluateChangedLineCoverage --> <!-- @impl: .github/actions/merge-coverage/action.yml::Merge shard coverage and enforce thresholds --> <!-- @impl: .github/workflows/test.yml::coverage-frontend --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (REQ-OPS-022 AC6: bounded changed-production-line LCOV gate) -->

**Constraints:**

- The teardown fingerprint alone never permits a non-zero exit.
- The piped coverage command requires `set -o pipefail`.
- Changed-line enforcement is package-scoped and thresholded; it does not require 100% coverage per file and does not replace the existing global thresholds.
- Changed-line evidence follows destination paths for renames; deletions and test-only changes require no evidence.
- Exclude generated TypeScript and `__tests__` fixture trees before Git diff buffering; uncovered production lines still fail the existing floor. <!-- @impl: scripts/ci/check-coverage-result.mjs::changedCoverageFromGit --> <!-- @test: host/__tests__/changed-coverage-fixtures.test.js (REQ-OPS-022 AC6: ignored large test fixtures preserve covered production coverage enforcement) --> <!-- @test: host/__tests__/changed-coverage-fixtures.test.js (REQ-OPS-022 AC6: ignored large test fixtures preserve uncovered production coverage enforcement) -->
- Manual-validation exceptions do not extend to backend contracts, shared frontend infrastructure, or non-Administration production code.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts), [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js)

**Status:** Implemented

---

### REQ-OPS-023: Suite results are gated on machine-readable reports

**Intent:** A lane's verdict comes from a parsed report rather than an exit code or reporter prose, so a suite cannot pass by crashing in the right way, running nothing, or losing files to a mis-sharded run.

**Applies To:** Operator

**Acceptance Criteria:**

1. Each suite covered by the Vitest gate requires its machine-readable JSON report: zero failures, no zero-test files, and a missing or corrupt report fails closed. <!-- @impl: scripts/ci/check-vitest-report.mjs::failedTests --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-023 AC1: vitest report gate) --> <!-- @test: host/__tests__/ci-suite-deadline.test.js (REQ-OPS-023 AC1: rejects contradictory report evidence before normal or tolerated success) -->
2. A non-zero exit is accepted only for the suite that opts into Workers-pool teardown-crash tolerance, and only with the exact fingerprint. <!-- @impl: scripts/ci/check-vitest-report.mjs::tolerantOfPoolCrash --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-023 AC2: teardown-crash tolerance) -->
3. The aggregate job reconciles each covered Vitest suite’s reports against that suite's test files in the tree, failing when a file ran nowhere or when a lane succeeded without uploading reports. <!-- @impl: scripts/ci/check-suite-completeness.mjs::SUITES --> <!-- @impl: scripts/ci/suites.mjs::SUITES --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-023 AC3: cross-suite completeness gate) -->
4. The Host shard that selects the storage persistence matrix requires a completed JUnit suite with 60 distinct passing cases from that file; a nonzero shard total alone is insufficient. <!-- @impl: scripts/ci/check-host-persistence-report.py::check_report --> <!-- @test: host/__tests__/host-test-inventory.test.js (requires a completed Host persistence matrix with all 60 passing cases) -->
5. The aggregate job exposes collected reports for reconciliation only after every selected archive passes integrity verification. A missing or mismatched digest prevents publication. <!-- @impl: scripts/ci/download-suite-reports.py::collect --> <!-- @test: host/__tests__/download-suite-reports.test.js (PR report collection publishes only the current run’s verified suite JSON) -->
6. For each suite artifact name, the aggregate job selects the newest unexpired artifact in the current workflow run, regardless of listing order. <!-- @impl: scripts/ci/download-suite-reports.py::collect --> <!-- @test: host/__tests__/download-suite-reports.test.js (PR report collection publishes only the current run’s verified suite JSON) -->

**Constraints:**

- Only the Workers pool may opt into teardown-crash tolerance; non-zero jsdom and Node exits remain fatal.
- Coverage-threshold evidence is gated separately in [REQ-OPS-022](#req-ops-022-coverage-threshold-gate-fails-closed-on-missing-evidence).

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts), [ci-suite-deadline.test.js](../../host/__tests__/ci-suite-deadline.test.js), [host-test-inventory.test.js](../../host/__tests__/host-test-inventory.test.js), [download-suite-reports.test.js](../../host/__tests__/download-suite-reports.test.js)

**Status:** Implemented

---

### REQ-OPS-024: Worker bundle size is gated before it can fail a deploy

**Intent:** Cloudflare rejects an oversized Worker at deploy time, so without a pre-merge check the discovery point for "the bundle grew too much" is a failed production deploy. The gate moves that to the pull request that caused it.

**Applies To:** Operator

**Acceptance Criteria:**

1. The measured size comes from wrangler's own dry-run output — the same figure the platform applies — rather than an independently computed estimate that can drift from it. <!-- @impl: scripts/ci/check-bundle-size.mjs::matches --> <!-- @manual -->
2. A gzipped bundle over the configured budget fails the check. <!-- @impl: scripts/ci/check-bundle-size.mjs::gzipKiB --> <!-- @manual -->
3. Zero or more than one size measurement in the log fails the check rather than gating on whichever was printed first. <!-- @impl: scripts/ci/check-bundle-size.mjs::matches --> <!-- @manual -->
4. A budget that is missing, non-numeric or not positive fails the check; only an explicit opt-out sentinel skips enforcement. <!-- @impl: scripts/ci/check-bundle-size.mjs::budgetKiB --> <!-- @manual -->

**Constraints:**

- The bundle budget sits below the platform limit with headroom.
- The size dry run uses a non-Dockerfile image reference and does not rebuild the container image.

**Priority:** P2

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Manual: [Bundle-size gate inspection](../../documentation/lanes/ci-cd.md#bundle-size-gate-inspection)

**Status:** Implemented

---

### REQ-OPS-026: Concurrent deploy dispatches are legible and independently verified

**Intent:** Several environments are deployed off one branch in the same window. Every run rendered identically in the run list, and every dispatch's inline verification shared one concurrency group, so a second dispatch cancelled the first's verification and its deploy failed a gate the commit had actually passed.

**Applies To:** Operator

**Acceptance Criteria:**

1. The run title resolves and displays the environment being deployed, so dispatches are distinguishable in the run list without opening them. <!-- @impl: .github/workflows/deploy.yml::run-name --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (names each run after the environment it resolved) -->
2. Each dispatch verifies in its own concurrency group, keyed by that run's id, so a later dispatch cannot cancel an earlier one's verification and turn a verified commit into a failed gate. <!-- @impl: .github/workflows/deploy.yml::verify --> <!-- @impl: .github/workflows/test.yml::concurrency --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (gives each dispatch its own verify concurrency group) -->
3. Deployments targeting the same environment are serialized without cancelling the active run, so a newer run cannot interrupt worker, secret, KV, or registry mutation mid-sequence. <!-- @impl: .github/workflows/deploy.yml::concurrency --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (deployment workflow safety) -->

**Constraints:** Called verification uses a per-run discriminator; deploy serialization remains environment-scoped.

**Priority:** P2

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js), [deploy-requires-tests.test.js](../../host/__tests__/deploy-requires-tests.test.js)

**Status:** Implemented

---

### REQ-OPS-027: code-server coupled-pin automation

**Intent:** A code-server release update preserves the immutable relationship between its artifact, embedded Code source, and compatibility evidence.

**Applies To:** Operator

**Acceptance Criteria:**

1. code-server has a dedicated bump job whose compatibility PR runs the Browser IDE verification path. <!-- @impl: .github/workflows/bump-shadow-pins.yml::code-server --> <!-- @impl: .github/workflows/test.yml::browser-ide --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (routes owned Browser IDE paths through the workflow classifier while leaving docs-only changes inert) -->
2. The bump derives the packaged code-server commit and embedded Code version from the immutable release artifact. <!-- @impl: .github/workflows/bump-shadow-pins.yml::code-server --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (derives and cross-checks packaged provenance through the workflow command boundary) -->
3. The packaged code-server and Code metadata must agree with the product metadata before their pins are emitted. <!-- @impl: .github/workflows/bump-shadow-pins.yml::code-server --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (derives and cross-checks packaged provenance through the workflow command boundary) -->
4. The bump derives the embedded Code source commit from the immutable release gitlink. <!-- @impl: .github/workflows/bump-shadow-pins.yml::code-server --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (derives and cross-checks packaged provenance through the workflow command boundary) -->
5. Updating the coupled pins invalidates the code-server artifact checksum for operator review. <!-- @impl: scripts/ci/update-code-server-pins.mjs::updateCodeServerPins --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (updates every coupled runtime pin and invalidates the checksum atomically) -->

**Constraints:**

- Release metadata is validated before it enters a write-enabled shell step.
- A checksum placeholder cannot pass the container build.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts)

**Status:** Implemented

---

### REQ-OPS-028: Deploy verification and outcome gate

**Intent:** A deployment proceeds only after one authoritative verification path succeeds, and a run that deploys nothing cannot appear successful.

**Applies To:** Operator

**Acceptance Criteria:**

1. The deploy job runs only after exactly one authoritative verification path succeeds. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (allows exactly one authoritative verification path to reach deploy) -->
2. After an authoritative verification path succeeds, the final outcome job fails when no deployment occurred in a non-cancelled run. <!-- @impl: scripts/ci/assert-deploy-outcome.mjs::deployOutcome --> <!-- @impl: .github/workflows/deploy.yml::outcome --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (fails the outcome when no deployment occurred) -->

**Constraints:** Cancelled verification cannot count as successful verification, and workflow cancellation remains cancelled without forcing the outcome job to run.

**Priority:** P0

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [deploy-requires-tests.test.js](../../host/__tests__/deploy-requires-tests.test.js)

**Status:** Implemented

---

### REQ-OPS-029: Automatic manual-deploy verification reuse

**Intent:** A manual deployment safely reuses existing exact-tree verification without requiring the operator to identify a workflow run.

**Applies To:** Operator

**Acceptance Criteria:**

1. Manual dispatch evaluates successful PR Checks runs for the dispatched head in descending creation order and reuses the first run with a valid exact-tree receipt. <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::discoverSuccessfulRunIds --> <!-- @impl: .github/workflows/deploy.yml::verify-existing --> <!-- @test: host/__tests__/validate-pr-checks-run.test.js (automatic exact-tree PR Checks CLI resolution) -->
2. When no automatically discovered receipt validates, manual deployment runs PR Checks inline. <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::resolveReusablePrChecksRun --> <!-- @impl: .github/workflows/deploy.yml::verify --> <!-- @test: host/__tests__/validate-pr-checks-run.test.js (automatic exact-tree PR Checks CLI resolution) --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (manual deploys cannot skip tests) --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-029 AC2: inline deploy verification grants every reusable-workflow permission) -->
3. An optional explicit run id checks only that run and fails closed instead of falling back. <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::resolveReusablePrChecksRun --> <!-- @impl: .github/workflows/deploy.yml::verify-existing --> <!-- @test: host/__tests__/validate-pr-checks-run.test.js (automatic exact-tree PR Checks CLI resolution) --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (manual deploys cannot skip tests) -->
4. On a jobs-list gateway error (502, 503, or 504), reuse an otherwise valid receipt if an independent lookup verifies the successful required summary for the same run, head, and current attempt recorded in the receipt. <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::loadJobs --> <!-- @impl: scripts/ci/validate-pr-checks-run.mjs::validatePrChecksRun --> <!-- @test: host/__tests__/validate-pr-checks-run.test.js (REQ-OPS-029: jobs-list gateway failure) -->

**Constraints:** Reuse requires the expected repository, workflow, head, required summary, receipt identity, and tested tree; status alone is insufficient.

**Priority:** P0

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline), [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit), [REQ-OPS-028](#req-ops-028-deploy-verification-and-outcome-gate)

**Verification:** Automated: [validate-pr-checks-run.test.js](../../host/__tests__/validate-pr-checks-run.test.js), [deploy-requires-tests.test.js](../../host/__tests__/deploy-requires-tests.test.js), [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts)

**Status:** Implemented

---

### REQ-OPS-034: GitHub release signing eligibility

**Intent:** Release signing must accept only published or explicitly recovered source releases that belong to protected `main`.

**Applies To:** Operator

**Acceptance Criteria:**

1. Publishing a GitHub release starts signing automatically. <!-- @impl: .github/workflows/sign-release.yml::sign --> <!-- @test: host/__tests__/release-signing-workflow.test.js (REQ-OPS-034/REQ-OPS-035: keyless GitHub release signing) -->
2. An explicit tag input can recover or repeat signing for an existing release. <!-- @impl: .github/workflows/sign-release.yml::sign --> <!-- @test: host/__tests__/release-signing-workflow.test.js (REQ-OPS-034/REQ-OPS-035: keyless GitHub release signing) -->
3. Signing accepts only an exact semantic-version tag that names an existing non-draft release reachable from `main`. <!-- @impl: scripts/ci/sign-release.sh::validate_release_source --> <!-- @test: host/__tests__/release-signing-workflow.test.js (accepts only an existing semantic release reachable from main) -->
4. Recovery signing accepts dispatches only from `main`. <!-- @impl: scripts/ci/sign-release.sh::validate_release_source --> <!-- @test: host/__tests__/release-signing-workflow.test.js (accepts only an existing semantic release reachable from main) -->

**Constraints:** Repeated recovery signs the same validated tag commit.

**Priority:** P1

**Dependencies:** [REQ-OPS-019](#req-ops-019-security-posture-scanning-workflows)

**Verification:** Automated: [release-signing-workflow.test.js](../../host/__tests__/release-signing-workflow.test.js)

**Status:** Implemented

---

### REQ-OPS-035: Keyless signed release artifacts

**Intent:** Every eligible source release provides artifacts whose origin, exact source revision, and post-publication integrity can be verified without a stored signing key.

**Applies To:** Release consumer

**Acceptance Criteria:**

1. The validated tag commit produces a deterministic, tag-prefixed source archive and checksum manifest. <!-- @impl: scripts/ci/sign-release.sh::build_release_assets --> <!-- @test: host/__tests__/release-signing-workflow.test.js (builds deterministic assets, signs both, and uploads the owned set) -->
2. Signing uses short-lived GitHub OIDC identity and reads no repository signing key or password. <!-- @impl: .github/workflows/sign-release.yml::sign --> <!-- @test: host/__tests__/release-signing-workflow.test.js (REQ-OPS-034/REQ-OPS-035: keyless GitHub release signing) --> <!-- @test: host/__tests__/release-signing-workflow.test.js (builds deterministic assets, signs both, and uploads the owned set) -->
3. The archive and checksum manifest receive self-contained Sigstore bundles. <!-- @impl: scripts/ci/sign-release.sh::sign_release_assets --> <!-- @test: host/__tests__/release-signing-workflow.test.js (builds deterministic assets, signs both, and uploads the owned set) -->
4. GitHub build-provenance attestations bind both release assets to the release workflow, repository, and exact source revision. <!-- @impl: .github/workflows/sign-release.yml::sign --> <!-- @test: host/__tests__/release-signing-workflow.test.js (REQ-OPS-034/REQ-OPS-035: keyless GitHub release signing) -->
5. The archive, checksum manifest, and both bundles upload to the matching release only after signing and attestation succeed. <!-- @impl: scripts/ci/sign-release.sh::upload_release_assets --> <!-- @test: host/__tests__/release-signing-workflow.test.js (builds deterministic assets, signs both, and uploads the owned set) -->

**Constraints:**

- Release signing is separate from deployment container provenance; neither substitutes for the other.
- Workflow dependencies and the Cosign release are immutable pins reviewed in source.
- The signing job alone receives least-privilege write, identity, and attestation permissions; repository-wide permissions remain read-only.
- The GitHub API token is step-scoped to release validation and upload; archive construction, installer, signing, and attestation steps do not receive it. <!-- @test: host/__tests__/ci-workflow-hardening.test.js (least-privilege workflow boundaries) -->
- A repeated recovery dispatch replaces only the four assets owned by this workflow.

**Priority:** P1

**Dependencies:** [REQ-OPS-034](#req-ops-034-github-release-signing-eligibility)

**Verification:** Automated: [release-signing-workflow.test.js](../../host/__tests__/release-signing-workflow.test.js)

**Status:** Implemented

---

### REQ-OPS-036: Develop-only main promotion

**Intent:** Protected production branches accept promotion only from the reviewed `develop` branch, so feature branches cannot bypass the integration boundary.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. Pull requests targeting `main` or `master` receive a `Develop promotion source` status check. <!-- @impl: .github/workflows/promotion-source.yml::promotion-source --> <!-- @test: host/__tests__/promotion-source.test.js (REQ-OPS-036: protected main promotion source) -->
2. The check succeeds only when the pull request head is the canonical repository's exact `develop` branch. <!-- @impl: .github/workflows/promotion-source.yml::promotion-source --> <!-- @test: host/__tests__/promotion-source.test.js (REQ-OPS-036: protected main promotion source) -->
3. Each existing `main` or `master` ruleset requires the `Develop promotion source` status before merge. <!-- @manual: Inspect the active GitHub ruleset and confirm `Develop promotion source` is required without bypass. -->

**Constraints:**

- GitHub permits creating other pull requests.
- The required status blocks noncanonical promotions from merging.
- A fork branch named `develop` cannot satisfy the promotion check.
- The validation command consumes pull-request metadata through environment variables and never executes branch or repository names as shell code.
- The policy check uses only event metadata and receives no repository permission. <!-- @test: host/__tests__/ci-workflow-hardening.test.js (least-privilege workflow boundaries) -->

**Priority:** P0

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [promotion-source.test.js](../../host/__tests__/promotion-source.test.js); Manual: [Branch-protection inspection](../../documentation/lanes/ci-cd.md#branch-protection-inspection)

**Status:** Implemented

---

<a id="req-ops-037-develop-direct-fast-forward-repairs"></a>
### REQ-OPS-037: Develop direct repairs

**Intent:** Maintainers can repair the integration branch directly, including force pushes, without changing production promotion or branch-deletion protection.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. The active `develop` ruleset permits direct pushes without a pull-request requirement. <!-- @manual: Inspect GitHub ruleset 19216590 and confirm no pull_request rule. -->
2. The active `develop` ruleset does not require pre-push status contexts. <!-- @manual: Inspect GitHub ruleset 19216590 and confirm no required_status_checks rule. -->
3. The active `develop` ruleset blocks branch deletion. <!-- @manual: Inspect GitHub ruleset 19216590 and confirm the deletion rule. -->
4. The `develop` branch permits force pushes. <!-- @manual: Inspect effective develop protection and confirm force pushes are permitted. -->

**Constraints:** Production promotion remains governed by [REQ-OPS-036](#req-ops-036-develop-only-main-promotion).

**Priority:** P1

**Dependencies:** [REQ-OPS-036](#req-ops-036-develop-only-main-promotion)

**Verification:** Manual: [Branch-protection inspection](../../documentation/lanes/ci-cd.md#branch-protection-inspection)

**Status:** Implemented

---

### REQ-OPS-038: Build-selected coding-agent CLIs

**Intent:** An operator can build a smaller deployment image containing only the shared coding-agent launchers that environment offers.

**Applies To:** Operator

**Acceptance Criteria:**

1. An environment-scoped deployment value selects a non-empty subset of supported coding agents. <!-- @impl: .github/workflows/deploy.yml::prepare --> <!-- @impl: scripts/ci/coding-agent-selection.mjs::resolveCodingAgents --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-038: deployment coding-agent selection) -->
2. An absent or empty environment-scoped deployment value preserves the full supported coding-agent set; deployment normalizes that case before invoking the selector. <!-- @impl: .github/workflows/deploy.yml::prepare --> <!-- @impl: scripts/ci/coding-agent-selection.mjs::resolveCodingAgents --> <!-- @test: host/__tests__/coding-agent-selection.test.js (defaults to every coding agent and canonicalizes a configured subset) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (passes the environment-scoped selection through deployment and image identity) -->
3. An explicitly empty selector input or any unknown selection fails before image construction. <!-- @impl: scripts/ci/coding-agent-selection.mjs::resolveCodingAgents --> <!-- @test: host/__tests__/coding-agent-selection.test.js (rejects empty explicit sets and unknown agent names) -->
4. Equivalent selections produce one canonical image identity. <!-- @impl: .github/workflows/container-image.yml::hash --> <!-- @test: host/__tests__/container-image-input-hash.test.js (deployment container image input hash) -->
5. Different selected sets produce different image identities. <!-- @impl: .github/workflows/container-image.yml::hash --> <!-- @test: host/__tests__/container-image-input-hash.test.js (deployment container image input hash) -->

**Constraints:** Package versions remain exact, lock-backed or checksum-pinned inputs governed by normal bump review.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](agents.md#req-agent-001-support-multiple-ai-coding-agents), [REQ-OPS-014](#req-ops-014-container-binding-and-scaling-from-image)

**Verification:** Automated: [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js), [container-image-input-hash.test.js](../../host/__tests__/container-image-input-hash.test.js)

**Status:** Implemented

---

### REQ-OPS-040: Selected coding-agent packaging

**Intent:** The image packages exactly the shared coding-agent launchers selected by the operator and excludes foreign native PTY prebuilds from its Linux runtime.

**Applies To:** Operator

**Acceptance Criteria:**

1. Every selected lock-backed npm agent launcher is installed. <!-- @impl: Dockerfile::CODEFLARE_CODING_AGENTS --> <!-- @impl: scripts/ci/coding-agent-selection.mjs::selectedNpmManifest --> <!-- @test: host/__tests__/coding-agent-selection.test.js (derives an npm manifest containing only selected coding agents plus shared tools) --> <!-- @manual: Inspect selected packaged-image agentVersions evidence. -->
2. Every omitted npm agent launcher is absent. <!-- @impl: Dockerfile::CODEFLARE_CODING_AGENTS --> <!-- @impl: scripts/ci/coding-agent-selection.mjs::selectedNpmManifest --> <!-- @test: host/__tests__/coding-agent-selection.test.js (derives an npm manifest containing only selected coding agents plus shared tools) --> <!-- @manual: Inspect omitted packaged-image agentVersions evidence. -->
3. The Antigravity launcher is installed only when selected. <!-- @impl: Dockerfile::CODEFLARE_CODING_AGENTS --> <!-- @manual: Inspect packaged-image agentVersions evidence for selections with and without Antigravity. -->
4. Installed npm agents retain only their canonical Linux x64 runtime payloads; alternate operating-system, architecture, baseline, musl, and nested esbuild payloads are removed from both shared tools and Pi's prewarm installation before image commit. <!-- @impl: scripts/ci/prune-npm-platform-artifacts.mjs::pruneNpmPlatformArtifacts --> <!-- @impl: Dockerfile::CODEFLARE_CODING_AGENTS --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifySelectedAgentPackages --> <!-- @test: host/__tests__/npm-platform-pruning.test.js (REQ-OPS-040: Linux coding-agent package pruning) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (the complete-image smoke rejects alternate platform packages after pruning) --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-002 AC7 + REQ-OPS-003 AC7: PR Checks never build images and deployment runs every packaged smoke gate) -->

5. Native PTY dependencies omit Windows and macOS prebuilds from the Host and Pi runtime installations while retaining Linux payloads and source-built addons. <!-- @impl: scripts/ci/prune-npm-platform-artifacts.mjs::pruneNpmPlatformArtifacts --> <!-- @impl: Dockerfile::builder --> <!-- @test: host/__tests__/npm-platform-pruning.test.js (assembles a PTY runtime artifact without Windows or macOS prebuilds and preserves Linux addons) -->
6. Each coding-agent CLI selected for a deployment is installed in the container image from a committed lock-backed npm tree or a checksum-pinned native artifact; an unspecified selection installs the full supported set. <!-- @impl: Dockerfile::CODEFLARE_CODING_AGENTS --> <!-- @impl: Dockerfile::ANTIGRAVITY_VERSION --> <!-- @impl: scripts/ci/update-shadow-image-pins.mjs::updateShadowImagePins --> <!-- @test: host/__tests__/shadow-image-pin-resolution.test.js (REQ-AGENT-001 AC3: Antigravity resolves the vendor stable native identity, not an installer hash) --> <!-- @test: host/__tests__/shadow-image-pin-update.test.js (REQ-AGENT-001 AC3: Antigravity version, immutable URL and publisher SHA512 advance atomically) --> <!-- @test: host/__tests__/shadow-image-pin-update.test.js (REQ-AGENT-001 AC3: selected native install fixture (${kind}) verifies before extracting or running) --> <!-- @test: host/__tests__/shadow-image-pin-update.test.js (REQ-AGENT-001 AC3: normal helper resolve/apply rejects stale metadata and stale version/digest authorization) --> <!-- @impl: scripts/ci/coding-agent-selection.mjs::resolveCodingAgents --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-038: deployment coding-agent selection) -->

**Constraints:**

- Every packaged launcher remains exact-version lock-backed or checksum-pinned.
- Update agent CLI versions through reviewed lockfile or native-pin bump PRs, applying cooldown only when the owning updater has publication-age data.
- Antigravity’s native-pin updater cannot establish an age gate from its timestamp-free manifest.
- Major version jumps remain compatibility-sensitive and require normal review and CI.

**Priority:** P1

**Dependencies:** [REQ-OPS-038](#req-ops-038-build-selected-coding-agent-clis), [REQ-OPS-033](#req-ops-033-lock-backed-npm-bump-coherence)

**Verification:** Automated: [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js), [npm-platform-pruning.test.js](../../host/__tests__/npm-platform-pruning.test.js), [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts), [shadow-image-pin-resolution.test.js](../../host/__tests__/shadow-image-pin-resolution.test.js), [shadow-image-pin-update.test.js](../../host/__tests__/shadow-image-pin-update.test.js); Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-039: Reduced-image capability preservation

**Intent:** Reducing shared agent launchers does not remove unrelated tools or platform-owned fast-start and Browser IDE capabilities.

**Applies To:** Operator

**Acceptance Criteria:**

1. Shared non-agent npm tools remain installed for every valid selection. <!-- @impl: scripts/ci/coding-agent-selection.mjs::selectedNpmManifest --> <!-- @test: host/__tests__/coding-agent-selection.test.js (derives an npm manifest containing only selected coding agents plus shared tools) -->
2. Pi extension startup remains prewarmed even when the shared Pi launcher is omitted. <!-- @impl: Dockerfile::PI_CODING_AGENT_DIR --> <!-- @manual: Run complete-image smoke for a selection without Pi and inspect prewarm evidence. -->
3. The native Pi Browser IDE inventory remains packaged for every selection. The build downloads and packages the official Claude extension only when Claude Code is selected. <!-- @impl: Dockerfile::openvscode-official-claude-extension --> <!-- @impl: openvscode/agent-sidebar/src/package-extension.ts::stageSidebarExtension --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::main --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-OPS-039 AC3: omitting Claude leaves native Pi and editor-only inventories intact) --> <!-- @manual: Compare packaged-image smoke with and without Claude Code selected. -->
4. Packaged-image verification starts every selected launcher. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifySelectedAgentLaunchers --> <!-- @test: host/__tests__/coding-agent-selection.test.js (the packaged-image smoke starts selected launchers and requires omitted launchers to be absent) -->
5. Packaged-image verification rejects an omitted launcher that remains on the shared path. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifySelectedAgentLaunchers --> <!-- @test: host/__tests__/coding-agent-selection.test.js (the packaged-image smoke starts selected launchers and requires omitted launchers to be absent) -->
6. When Claude Code is selected, the deployment image job verifies that its packaged shared CLI starts before publishing the image. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifySelectedAgentLaunchers --> <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Build an image with and without Claude Code and inspect the packaged-image evidence. -->

**Constraints:** Selection controls shared coding-agent launchers and the official Claude IDE extension; Pi prewarm and native Pi IDE assets remain platform-owned (size evidence: [REQ-OPS-170](#req-ops-170-complete-image-size-reporting)).

**Priority:** P1

**Dependencies:** [REQ-OPS-038](#req-ops-038-build-selected-coding-agent-clis), [REQ-IDE-005](browser-ide.md#req-ide-005-selected-native-ide-agent)

**Verification:** Automated: [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js); Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-170: Complete image size reporting

**Intent:** Record complete-image size as deployment evidence without introducing a fixed size gate.

**Applies To:** Operator

**Acceptance Criteria:**

1. A fresh image build records the exact complete-image byte size and identity when both are available. An unavailable lookup warns without blocking deployment. Reuse relies on retained evidence for the exact image when available and never remeasures it. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Inspect image_bytes and image_id in the producing run, or verify the warning if either lookup is unavailable. -->
2. Deployment does not reject an image against a fixed byte ceiling. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Inspect complete-image deployment policy for the absence of a fixed ceiling. -->

**Constraints:**

- Optional fresh-image inventory has its own two-minute timeout and does not block deployment.
- Size reporting does not replace or weaken the independent image acceptance gates.

**Priority:** P1

**Dependencies:** None.

**Verification:** Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

<a id="req-ops-031-shared-deployment-buildkit-cache"></a>
### REQ-OPS-031: Trusted deployment container build cache

**Intent:** Deployment can reuse trusted container build work without exposing mutable cache state to pull requests.

**Applies To:** Contributor

**Acceptance Criteria:**

1. Deployment imports and exports one GHCR BuildKit cache reference. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-031 AC1 + AC2 + AC5: deployment alone imports and publishes the shared cache) -->
2. PR Checks neither authenticate to nor read or write the shared mutable cache. <!-- @impl: .github/workflows/test.yml::summary --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-031 AC3: PR Checks never authenticate to the container cache) -->
3. Fork pull requests and Dependabot therefore receive no container-cache credentials. <!-- @impl: .github/workflows/test.yml::summary --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-031 AC3: PR Checks never authenticate to the container cache) -->
4. Shared-cache login unavailability does not fail deployment image builds. <!-- @impl: scripts/ci/container-build-cache-policy.mjs::sharedCacheEnabled --> <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-031 AC4: cache login unavailability cannot block deployment image builds) -->
5. Deployment cache-export unavailability does not fail the image build. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-031 AC1 + AC2 + AC5: deployment alone imports and publishes the shared cache) -->

**Constraints:**

- Pull-request jobs receive no Cloudflare or Docker Hub deployment credentials.
- Shared cache use is optional and never replaces deployment's complete-image smoke, vulnerability scan, SBOM, digest, provenance, or attestation gates.

**Priority:** P1

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline), [REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push)

**Verification:** Automated: [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts)

**Status:** Implemented

---

### REQ-OPS-042: Retained container image provenance

**Intent:** A retained image can bypass build and scan only when its exact registry digest carries verifiable Codeflare build provenance.

**Applies To:** Operator

**Acceptance Criteria:**

1. Reuse selection operates on a digest-pinned registry URI. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: host/__tests__/container-image-reuse-provenance.test.js (fails closed on missing provenance or malformed identities) -->
2. Provenance verifies against Codeflare's reusable image workflow and SLSA provenance predicate. <!-- @impl: scripts/ci/verify-container-provenance.sh::SIGNER_WORKFLOW --> <!-- @test: host/__tests__/container-image-reuse-provenance.test.js (cryptographically verifies the digest against the owned reusable workflow) -->
3. Successful provenance verification publishes reuse only while the scan exception policy permits it. <!-- @impl: scripts/ci/select-container-reuse.sh::reused=true --> <!-- @test: host/__tests__/container-image-reuse-provenance.test.js (publishes reuse only when provenance verification succeeds) --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (refuses retained-image reuse at the scan exception deadline) -->
4. A reused deployment binds the exact verified digest rather than its mutable tag. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/container-image-reuse-provenance.test.js (binds retained deployments to the verified digest instead of the mutable tag) -->
5. Failed verification publishes no reuse. <!-- @impl: scripts/ci/select-container-reuse.sh::Existing image has no valid Codeflare build provenance --> <!-- @test: host/__tests__/container-image-reuse-provenance.test.js (publishes reuse only when provenance verification succeeds) -->
6. Build, packaged smoke, vulnerability scan, and push are each gated on no reuse. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: host/__tests__/container-image-reuse-provenance.test.js (gates required fresh-image stages on no reuse) -->
7. A fresh image is eligible for deployment only after successful provenance attestation binds its published digest. <!-- @impl: .github/workflows/container-image.yml::Attest build provenance --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @manual -->

**Constraints:** Cache bust and uncovered Dockerfile sources disable reuse before provenance selection; registry credentials remain short-lived and step-scoped; retained-image deployment requires the exported verified digest.

**Priority:** P0

**Dependencies:** [REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push), [REQ-SEC-011](security.md#req-sec-011-container-image-scanned-for-cves-before-deploy)

**Verification:** Automated: [container-image-reuse-provenance.test.js](../../host/__tests__/container-image-reuse-provenance.test.js), [Trivy exception gate](../../host/__tests__/trivy-exception-gate.test.js); Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-OPS-043: Isolated nightly full-matrix verification

**Intent:** Nightly verification reuses the complete PR Checks matrix without sharing the workflow identity that authorizes production deployment.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. A separately named workflow schedules the reusable PR Checks matrix nightly at 03:30 UTC. <!-- @impl: .github/workflows/nightly-pr-checks.yml::full-matrix --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (keeps scheduled verification outside the deploy-triggering workflow identity) -->
2. The nightly call runs the canonical full matrix without copying its lanes. <!-- @impl: .github/workflows/nightly-pr-checks.yml::full-matrix --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (calls the canonical full matrix without copying any test lane) -->
3. Deploy continues listening only to the direct `PR Checks` workflow identity. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (keeps scheduled verification outside the deploy-triggering workflow identity) -->

**Constraints:** The required `test` context and direct PR Checks entry points remain unchanged; the nightly caller receives no secrets.

**Priority:** P1

**Dependencies:** [REQ-OPS-001](#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline), [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [nightly-pr-checks-routing.test.js](../../host/__tests__/nightly-pr-checks-routing.test.js)

**Status:** Implemented

---

### REQ-OPS-044: Read-only stress target verification

**Intent:** Stress Test validates an already provisioned integration deployment without repairing or mutating it before measurement.

**Applies To:** Operator

**Acceptance Criteria:**

1. Stress Test writes its configured target through the validated HTTPS-origin output boundary. <!-- @impl: scripts/ci/normalize-https-origin.mjs::appendFileSync --> <!-- @impl: .github/workflows/stress-test.yml::setup --> <!-- @test: host/__tests__/normalize-https-origin.test.js (writes a validated named workflow output when requested) --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (limits stress setup to probe credentials and validated target steps) -->
2. Smoke verification consumes the validated target output. <!-- @impl: .github/workflows/stress-test.yml::setup --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (limits stress setup to probe credentials and validated target steps) -->
3. Setup contains only checkout, Node setup, target normalization, and smoke verification steps. <!-- @impl: .github/workflows/stress-test.yml::setup --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (limits stress setup to probe credentials and validated target steps) -->
4. Setup receives only the three service-auth probe credentials. <!-- @impl: .github/workflows/stress-test.yml::setup --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (limits stress setup to probe credentials and validated target steps) -->

**Constraints:** The workflow targets integration only; Deploy owns service-auth secret and service-user provisioning.

**Priority:** P2

**Dependencies:** [REQ-OPS-008](#req-ops-008-stress-testing-validates-rate-limits-and-concurrency), [REQ-OPS-013](#req-ops-013-deploy-command-and-post-deploy-hooks)

**Verification:** Automated: [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js), [normalize-https-origin.test.js](../../host/__tests__/normalize-https-origin.test.js)

**Status:** Implemented

---

### REQ-OPS-045: Parallel PR Checks performance

**Intent:** Affected pull requests receive complete required-check feedback within the operational target without serializing independent workloads.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. An affected exact-head PR Checks run completes within three minutes. <!-- @manual: Confirm the monitored exact-head PR Checks run and affected gate both complete in under three minutes; retain the run ID and elapsed durations as reproducible evidence. -->
2. Every workload selected by path classification starts directly after classification, without waiting for an unrelated workload. <!-- @impl: .github/workflows/test.yml::jobs --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-045 AC2: starts every affected workload directly after classification) -->
3. Backend, frontend, and host matrices expose every configured leg concurrently. <!-- @impl: .github/workflows/test.yml::backend-tests --> <!-- @impl: .github/workflows/test.yml::frontend-tests --> <!-- @impl: .github/workflows/test.yml::host-tests --> <!-- @test: src/__tests__/ci/suite-gates.test.ts (REQ-OPS-045 AC3: exposes every backend, frontend, and host matrix leg concurrently) -->
4. Changes to shared landing runtime source trigger the landing verification lane as well as their owning source lane. <!-- @impl: .github/workflows/test.yml::landing --> <!-- @impl: .github/workflows/test.yml::backend --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (REQ-OPS-045 AC4: runs landing verification when the shared design-ready gate changes) -->

5. Chromium smoke retries once in a fresh browser only after one fixture document request, with no module request or result through confirmed shutdown. Assertion failures, later timeouts, and a second failure fail CI. <!-- @impl: scripts/ci/smoke-pi-web-startup.mjs::startStockFixture --> <!-- @test: host/__tests__/ci-suite-deadline.test.js (REQ-OPS-045: bounded Chromium fixture startup recovery) -->

**Constraints:** Path filtering may skip unaffected lanes; full-run coverage policy remains owned by [REQ-OPS-022](#req-ops-022-coverage-threshold-gate-fails-closed-on-missing-evidence). Changes to the Pi Web preparation action select Pi qualification. <!-- @impl: .github/workflows/test.yml::changes --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (routes one Chromium smoke to the bundle job on overlap and services on Pi-only runs) -->

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit), [REQ-OPS-022](#req-ops-022-coverage-threshold-gate-fails-closed-on-missing-evidence), [REQ-OPS-165](#req-ops-165-cached-external-tool-integrity-and-reuse)

**Verification:** Automated: [suite-gates.test.ts](../../src/__tests__/ci/suite-gates.test.ts), [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js); Manual: [PR Checks timing acceptance](../../documentation/lanes/ci-cd.md#pr-checks-timing-acceptance)

**Status:** Implemented

---

### REQ-OPS-165: Cached external tool integrity and reuse

**Intent:** PR Checks reuse valid immutable external tool archives and reject untrusted restored archives before use.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. An unchanged, valid external tool archive is reused without a network download. <!-- @impl: .github/workflows/test.yml::workflow-audit --> <!-- @impl: .github/workflows/test.yml::host-tests --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (REQ-OPS-045 AC5: downloads a missing archive once and reuses the valid archive) --> <!-- @impl: scripts/ci/verified_archive.py::read_archive --> <!-- @test: host/__tests__/ci-suite-deadline.test.js (reuses verified bytes offline and refuses damaged, oversized or mismatched archives) -->
2. A corrupted or mismatched restored external tool archive is rejected before extraction or execution. <!-- @impl: .github/workflows/test.yml::workflow-audit --> <!-- @impl: .github/workflows/test.yml::host-tests --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (REQ-OPS-045 AC6: rejects a corrupted restored archive before extraction or execution) --> <!-- @impl: scripts/ci/verified_archive.py::locked_package --> <!-- @test: host/__tests__/ci-suite-deadline.test.js (checks npm archive integrity and exact manifest agreement even on cache hits) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit), [REQ-OPS-022](#req-ops-022-coverage-threshold-gate-fails-closed-on-missing-evidence)

**Verification:** Automated: [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js), [ci-suite-deadline.test.js](../../host/__tests__/ci-suite-deadline.test.js)

**Status:** Implemented

---

### REQ-OPS-179: Scheduled cache reclamation

**Intent:** Maintainers reclaim obsolete Actions caches regularly without removing active or unrecognized branch caches.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. Schedule cache cleanup every 30 minutes. <!-- @impl: .github/workflows/cleanup-pr-caches.yml::schedule = cron: '17,47 * * * *' --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (restricts cache cleanup to the default-branch schedule) -->
2. Reclaim closed PR merge caches and superseded dependency, pinned tool, Trivy database and sandbox repository versions on `main` and `develop`. Preserve current versions, open PRs and unrecognized branch caches. <!-- @impl: scripts/ci/cleanup-pr-caches.py::obsolete_ids --> <!-- @test: host/__tests__/ci-suite-deadline.test.js (removes closed PR caches and superseded versions across pages without touching current caches) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js), [ci-suite-deadline.test.js](../../host/__tests__/ci-suite-deadline.test.js)

**Status:** Implemented

---

### REQ-OPS-047: Cleanup-safe synchronization state

**Intent:** Clearing disposable temporary files must not break synchronization in a running container.

**Applies To:** Operator

**Acceptance Criteria:**

1. Required synchronization state remains outside disposable temporary storage. <!-- @impl: entrypoint.sh::CODEFLARE_RUNTIME_ROOT --> <!-- @impl: host/src/runtime-paths.ts::SYNC_RUNTIME_DIR --> <!-- @test: host/__tests__/runtime-paths.test.js (keeps required host runtime paths outside disposable /tmp) -->
2. Baseline sync uses its protected work directory after disposable files are cleared. <!-- @impl: entrypoint.sh::establish_bisync_baseline --> <!-- @test: host/__tests__/runtime-paths.test.js (REQ-OPS-047 AC2: passes the protected rclone workdir through establish_bisync_baseline after disposable cleanup) -->
3. Periodic sync uses its protected work directory after disposable files are cleared. <!-- @impl: entrypoint.sh::bisync_with_r2 --> <!-- @test: host/__tests__/runtime-paths.test.js (REQ-OPS-047 AC3: passes the protected rclone workdir through bisync_with_r2 after disposable cleanup) -->
4. The cadence daemon invokes periodic sync from that state. <!-- @impl: entrypoint.sh::start_sync_daemon --> <!-- @test: host/__tests__/entrypoint-bisync-behavior.test.js (runs bisync within one cadence tick of starting (REQ-STOR-003 AC1 / REQ-STOR-002 AC1 / REQ-MEM-004 AC4: cadence trigger)) -->
5. Manual sync requests read the protected daemon PID and signal the daemon (SIGUSR1 for ordinary triggers, SIGUSR2 for explicit recovery). <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-STOR-015: authenticated manual recovery uses SIGUSR2; ordinary triggers use SIGUSR1) -->
6. Sync health reporting reads the protected status file. <!-- @impl: host/src/metrics.ts::getSyncStatus --> <!-- @test: host/__tests__/metrics.test.js (returns parsed sync status from file) -->
7. Final sync uses the same protected daemon state as manual sync. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/final-sync-endpoint.test.js (REQ-SESSION-011 AC2: signals the daemon and waits for syncing-to-success before returning 200) -->

**Constraints:**

- Synchronization runtime state remains container-scoped and is not synced to R2.
- Build-stage files and disposable caches or counters may remain under `/tmp`.

**Priority:** P0

**Dependencies:** [REQ-OPS-010](#req-ops-010-graceful-container-shutdown-preserves-data), [REQ-STOR-002](storage.md#req-stor-002-bidirectional-sync-with-r2)

**Verification:** Automated: [runtime-paths.test.js](../../host/__tests__/runtime-paths.test.js), [entrypoint-bisync-behavior.test.js](../../host/__tests__/entrypoint-bisync-behavior.test.js), [final-sync-endpoint.test.js](../../host/__tests__/final-sync-endpoint.test.js), [metrics.test.js](../../host/__tests__/metrics.test.js)

**Status:** Implemented

---

### REQ-OPS-049: Cleanup-safe coordination and background work

**Intent:** Clearing disposable temporary files must not break agent coordination or background monitoring.

**Applies To:** Operator

**Acceptance Criteria:**

1. Context-mode preload scratch remains under the protected runtime temporary root. <!-- @impl: entrypoint.sh::configure_pi_jiti_runtime_cache --> <!-- @test: host/__tests__/entrypoint-context-mode-runtime.test.js (REQ-OPS-049 AC1: routes context-mode preload scratch through protected runtime TMPDIR) -->
2. Claude semantic Vault updates acquire the protected writer lock. <!-- @impl: preseed/agents/claude/plugins/codeflare-vault/scripts/vault-extract-prompt.md::graphify-global.lock --> <!-- @manual: Qualify both writers under contention and verify retryable timeouts. -->
3. Pi semantic Vault extraction uses the same protected lock. <!-- @impl: preseed/agents/pi/prompts/vault-extract-prompt.md::graphify-global.lock --> <!-- @manual: Qualify both writers under contention and verify retryable timeouts. -->
4. Attached Claude CI monitoring creates no script, PID, or result-log artifact in disposable storage. <!-- @impl: preseed/agents/claude/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @manual -->

**Constraints:**

- Coordination locks remain container-scoped and are not synced to R2.
- [REQ-VAULT-014 AC4](vault.md#req-vault-014-graphify-active-repo-invariant-and-lock-serialisation) owns reader independence from the writer lock.
- Attached monitor state remains task-scoped.

**Priority:** P0

**Dependencies:** [REQ-VAULT-004](vault.md#req-vault-004-unified-global-knowledge-graph), [REQ-AGENT-254](agents.md#req-agent-254-claude-ci-monitor-launch-policy)

**Verification:** Automated: [entrypoint-context-mode-runtime.test.js](../../host/__tests__/entrypoint-context-mode-runtime.test.js); Manual: [Writer contention](../../documentation/lanes/vault.md#req-vault-014-manual-qualification), [Attached monitor artifact acceptance](../../documentation/lanes/ci-cd.md#attached-monitor-artifact-acceptance)

**Status:** Implemented

---

### REQ-OPS-050: Hosted image-build critical-path optimization

**Intent:** Fresh container image assembly retains expensive dependency layers while producing bounded timing evidence on the standard GitHub-hosted runner.

**Applies To:** Operator

**Acceptance Criteria:**

1. Pi extension-only edits retain the expensive Pi dependency/toolchain layer while still invalidating extension Jiti prewarm. <!-- @impl: Dockerfile::preseed/agents/pi/extensions --> <!-- @manual: Confirm exact-head BuildKit output reuses the Pi dependency layer and rebuilds extension prewarm after an extension-only edit. -->
2. Browser IDE source and generated seed edits retain unrelated runtime dependency layers while still invalidating their late final-image assembly. <!-- @impl: Dockerfile::openvscode-agent-sidebar-builder --> <!-- @impl: Dockerfile::agent-seed bake materialized --> <!-- @manual: Confirm exact-head BuildKit output reuses unrelated dependency layers and rebuilds late IDE and seed assembly. -->
3. Every fresh build uploads plain BuildKit output as bounded layer-timing evidence. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Confirm the exact-head deployment retains the uploaded BuildKit timing artifact. -->

**Constraints:**

- Hosted Ubuntu runner defaults are pinned to `ubuntu-24.04`, including reusable-workflow runner inputs; existing explicit runner overrides remain supported.
- No self-hosted or larger-runner dependency is introduced. <!-- @test: host/__tests__/ci-runner-os-pin.test.js (REQ-OPS-050: workflow scheduling defaults pin Ubuntu 24.04 while retaining explicit runner overrides) -->

**Priority:** P1

**Dependencies:** [REQ-OPS-031](#req-ops-031-shared-deployment-buildkit-cache)

**Verification:** Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-051: Image-owned Oxlint lifecycle

**Intent:** Keep the fallback Oxlint version reviewed and reproducible without installing it in every session image.

**Applies To:** Operator

**Acceptance Criteria:**

1. The image-owned Oxlint manifest contains one exact pin. <!-- @impl: image/oxlint/package.json::oxlint --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (image-owned Oxlint has an exact pin and complete committed integrity tree) -->
2. The dedicated Oxlint lock matches that manifest and contains a complete integrity tree. <!-- @impl: image/oxlint/package-lock.json::packages --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (image-owned Oxlint has an exact pin and complete committed integrity tree) -->
3. Packaged-image smoke rejects preinstalled optional check payloads, including compiler dependencies left by MCP qualification. Validate analyzer operation separately after approved setup. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyOptionalChecksAbsent --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-051 AC3: packaged-image smoke rejects optional check payloads even without Pi) --> <!-- @test: host/__tests__/safe-local-check-image.test.js (REQ-AGENT-192 AC4: supported image analyzers work without project dependencies) -->
4. Oxlint remains outside managed and shared runtime manifests. <!-- @impl: scripts/agent-seed-core.mjs::MANAGED_RUNTIME_LOCK_PATHS --> <!-- @impl: preseed/npm-tools/package.json::dependencies --> <!-- @impl: preseed/agents/pi/package.json::dependencies --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (image-owned Oxlint stays outside managed and shared runtime manifests) -->
5. The dedicated Oxlint lock receives cooldown-backed weekly dependency updates. <!-- @impl: .github/dependabot.yml::/image/oxlint --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (image-owned Oxlint has dedicated weekly dependency automation) -->

**Constraints:** Oxlint remains outside the managed seed and shared npm-tool manifest.

**Priority:** P1

**Dependencies:** [REQ-OPS-039](#req-ops-039-reduced-image-capability-preservation)

**Verification:** Automated: [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js), [dockerfile-dependency-integrity.test.js](../../host/__tests__/dockerfile-dependency-integrity.test.js)

**Status:** Implemented

---

### REQ-OPS-052: Concurrent image security preparation

**Intent:** Independent image-security and publication prerequisites run concurrently without weakening vulnerability enforcement, SBOM retention, or scan-before-push ordering.

**Applies To:** Operator

**Acceptance Criteria:**

1. After one vulnerability-database preparation, vulnerability scanning, CycloneDX generation, and registry-tool preparation run concurrently and are all awaited. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Confirm exact-head job timing shows all three prerequisites overlap and complete before enforcement. -->
2. A failure from vulnerability scanning, CycloneDX generation, or registry-tool preparation blocks image publication. <!-- @impl: scripts/ci/image-prerequisite-gate.sh::wait_for_image_prerequisites --> <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: host/__tests__/container-image-speed.test.js (blocks publication when any concurrent image prerequisite fails) -->
3. Bounded vulnerability validation completes before image push. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (Trivy bounded exception gate) -->
4. The SBOM uploads before image push, preserving the inventory if later publication fails. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Confirm exact-head job ordering uploads the SBOM before image publication. -->
5. Trivy scratch and database-cache directories are writable by the runner account. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Confirm exact-head scan and SBOM processes write successfully to their isolated scratch and cache directories. -->
6. Daily Trivy database-cache metadata restores without an ownership or timestamp warning. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Confirm a fresh deployment restores the daily Trivy DB cache without a tar ownership or timestamp warning. -->
7. Concurrent Trivy image traversals complete without a shared cache-lock collision. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual: Confirm exact-head concurrent scan and SBOM generation complete without a cache-lock error. -->

**Constraints:** Image push remains strictly after packaged smoke, vulnerability enforcement, and SBOM generation.

**Priority:** P1

**Dependencies:** [REQ-OPS-002](#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push), [REQ-OPS-050](#req-ops-050-hosted-image-build-critical-path-optimization)

**Verification:** Automated: [container-image-speed.test.js](../../host/__tests__/container-image-speed.test.js), [trivy-exception-gate.test.js](../../host/__tests__/trivy-exception-gate.test.js); Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-OPS-053: Dependency-review evidence exceptions

**Intent:** Dependency Review retains vulnerability, license, and OpenSSF evidence while narrowly handling verified upstream metadata gaps.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. Vulnerability checks, license checks, and available OpenSSF scores remain enabled. <!-- @impl: .github/workflows/test.yml::dependency-review --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-053: dependency-review evidence policy) -->
2. License exceptions contain only the six reviewed historical Codex 0.147.0 platform releases whose lock metadata at `88a0dddbf2a4da18222ccda21f5a15e2c49d65ea^` declares Apache-2.0. <!-- @impl: .github/workflows/test.yml::dependency-review --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-053: dependency-review evidence policy) --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (Codex platform license exceptions match exact Apache-2.0 lock metadata) -->
3. A future Codex platform version does not inherit the current license exception. <!-- @impl: .github/workflows/test.yml::dependency-review --> <!-- @test: host/__tests__/develop-required-checks.test.js (REQ-OPS-053: dependency-review evidence policy) -->

**Constraints:** Unknown OpenSSF scores remain visible and informational; Codeflare does not fabricate or suppress unavailable upstream scores.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [develop-required-checks.test.js](../../host/__tests__/develop-required-checks.test.js), [dockerfile-dependency-integrity.test.js](../../host/__tests__/dockerfile-dependency-integrity.test.js)

**Status:** Implemented

---

### REQ-OPS-175: Worker-served build asset caching

**Intent:** Returning users reuse unchanged build assets without caching fallback HTML or session credentials.

**Applies To:** User

**Acceptance Criteria:**

1. Application and landing asset requests run through the Worker before static asset handling. <!-- @impl: wrangler.toml::run_worker_first --> <!-- @test: host/__tests__/wrangler-static-assets.test.js (runs the Worker before every asset route) -->
2. Successful non-HTML fingerprinted application assets receive immutable browser caching. <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/index.test.ts (REQ-AUTH-022 AC7: serves fingerprinted Vite app assets with immutable caching) -->
3. Successful non-HTML content-hashed landing assets remain reusable for one year without revalidation. <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/index.test.ts (serves content-hashed /_astro/ assets with a long immutable Cache-Control) -->
4. HTML, including missing-asset SPA fallback, and assets outside the immutable build paths retain their existing cache policy. <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/index.test.ts (does NOT immutable-cache the SPA fallback HTML served for %s) --> <!-- @test: src/__tests__/index.test.ts (does NOT mark a non-hashed asset immutable (HTML/other keep the revalidating default)) -->

**Constraints:**

- Reserve `/assets/` and paths containing `/_astro/` for fingerprinted build output. Keep unversioned public files outside those paths: the Worker classifies by path, not by checking filenames for hashes. <!-- @impl: .github/workflows/deploy.yml::build-worker --> <!-- @impl: landing/astro.config.mjs::assets --> <!-- @impl: src/index.ts::dispatch -->
- The session-renewal non-cacheability requirement in [REQ-AUTH-008](authentication.md#req-auth-008-session-cookie-auto-refresh) takes precedence. <!-- @impl: src/index.ts::renewSessionCookie --> <!-- @test: src/__tests__/session-refresh-transparent.test.ts (makes a fingerprinted %s asset private only when issuing renewal) -->

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [wrangler-static-assets.test.js](../../host/__tests__/wrangler-static-assets.test.js), [index.test.ts](../../src/__tests__/index.test.ts), [session-refresh-transparent.test.ts](../../src/__tests__/session-refresh-transparent.test.ts)

**Status:** Implemented

---

### REQ-OPS-056: Non-destructive D1 deployment boundary

**Intent:** Historical usage storage is created and migrated before a D1-aware Worker deploy through the established deployment credential.

**Applies To:** Operator

**Acceptance Criteria:**

1. Every deployment environment owns exactly one deployment-named usage database with one binding; account-specific IDs are never committed. <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (REQ-OPS-056 AC1/6: resolves only %s usage binding and emits no resource-reset commands) --> <!-- @impl: wrangler.toml::USAGE_DB --> <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (D1 deployment boundary (REQ-OPS-056)) -->
2. Deploy preflight requires the established deployment credential, proves D1 list permission, and stops before mutation on missing or insufficient credentials. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (D1 deployment boundary (REQ-OPS-056)) -->
3. Resolve one exact database or create only when a valid list confirms it is absent. Reject duplicate exact names and blank, malformed, or failed listings; reject an invalid post-create listing before binding or migrating. <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @impl: scripts/ci/prepare-usage-d1.mjs::parseDatabaseList --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (creates one absent database with supported Wrangler arguments, resolves its ID, then applies migrations) --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (reuses one exact database and rejects duplicate exact names) --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (fails closed when D1 listing permission is unavailable) --> <!-- @test: host/__tests__/usage-d1-listing.test.js (REQ-OPS-056 AC3: invalid D1 inventory cannot authorize database creation) --> <!-- @test: host/__tests__/usage-d1-listing.test.js (REQ-OPS-056 AC3: a valid empty list authorizes creation but a blank readback blocks binding and migration) -->
4. The temporary Wrangler configuration contains exactly one resolved binding. <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @impl: migrations/usage/0001_initial.sql::usage_users --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (D1 deployment boundary (REQ-OPS-056)) -->
5. Migration failure leaves the deployed Worker unchanged. Later Worker deployment failure leaves applied D1 migrations intact: the legacy pre-D1 Worker ignores the database; after [D1 cutover](session-lifecycle.md#req-session-030-clean-slate-d1-admission-is-live-on-deployment), rollback must keep D1 compatibility. <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (REQ-OPS-056 AC5 / REQ-OPS-166 AC2: awaits migration status %i without compensating mutation) --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @impl: migrations/usage/0003_complete_session_cutover.sql::session_cutover --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (stops on migration failure after provisioning without invoking later mutation) -->
6. Existing KV, R2, Durable Object state, users, sessions, and containers are never reset or migrated by D1 provisioning. <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (REQ-OPS-056 AC1/6: resolves only %s usage binding and emits no resource-reset commands) --> <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (D1 deployment boundary (REQ-OPS-056)) -->
7. After deployment, the established credential remains available to existing Worker runtime operations. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/ci-workflow-hardening.test.js (REQ-OPS-056 AC7: preserves the established credential through deployment and Worker secret upload) -->

**Notes:** Historical usage and report architecture is documented in [AD150](../../documentation/decisions/README.md#ad150-d1-owns-historical-usage-and-report-delivery-records).

**Constraints:**

- GitHub Actions cannot create or widen its own secret.
- Missing D1 permission is an external blocker.

**Priority:** P0

**Dependencies:** [REQ-OPS-013](#req-ops-013-deploy-command-and-post-deploy-hooks), [REQ-OPS-166](#req-ops-166-d1-type-validation-and-migration-ordering)

**Verification:** Automated: [usage-d1-deploy.test.ts](../../src/__tests__/ci/usage-d1-deploy.test.ts), [usage-d1-listing.test.js](../../host/__tests__/usage-d1-listing.test.js), [ci-workflow-hardening.test.js](../../host/__tests__/ci-workflow-hardening.test.js)

**Status:** Implemented

---

### REQ-OPS-166: D1 type validation and migration ordering

**Intent:** D1-aware deployment validates generated Worker types and applies committed additive migrations before Worker promotion.

**Applies To:** Operator

**Acceptance Criteria:**

1. Generated Worker types validate. <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (REQ-OPS-166 AC1/2: waits for binding type generation and refuses migration when generation fails) --> <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @impl: migrations/usage/0001_initial.sql::usage_users --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (D1 deployment boundary (REQ-OPS-056)) -->
2. Committed additive migrations run before Worker deployment. <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (REQ-OPS-056 AC5 / REQ-OPS-166 AC2: awaits migration status %i without compensating mutation) --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @impl: scripts/ci/prepare-usage-d1.mjs::prepareUsageD1 --> <!-- @impl: migrations/usage/0001_initial.sql::usage_users --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (D1 deployment boundary (REQ-OPS-056)) -->

**Constraints:**

- GitHub Actions cannot create or widen its own secret.
- Missing D1 permission is an external blocker.

**Priority:** P0

**Dependencies:** [REQ-OPS-013](#req-ops-013-deploy-command-and-post-deploy-hooks)

**Verification:** Automated: [usage-d1-deploy.test.ts](../../src/__tests__/ci/usage-d1-deploy.test.ts)

**Status:** Implemented

---

### REQ-OPS-057: Bounded administration operation envelope

**Intent:** Administration and analytics remain affordable and observable at 2,000 active developers with three sessions each.

**Applies To:** Operator

**Acceptance Criteria:**

1. Visible session status polls every 60 seconds when stable and every five seconds during transitions or while the [session dropdown is open](session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling); hidden pages stop polling and polls never overlap. <!-- @impl: web-ui/src/stores/session-polling.ts::startSessionListPolling --> <!-- @manual -->
2. Frequent batch status returns only the core D1 session projection; ancillary scheduling follows [REQ-SESSION-244](session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling) AC2. <!-- @impl: src/routes/session/lifecycle.ts::app --> <!-- @impl: web-ui/src/api/client.ts::getBatchSessionStatus --> <!-- @test: src/__tests__/routes/session-batch-status.test.ts (returns the owner D1 projection without ancillary KV I/O or session writes) -->
3. Analytics, Reports, and Activity read only on navigation, filters, explicit refresh, or run reconnect; none background-polls. <!-- @impl: web-ui/src/components/admin/AnalyticsPage.tsx::AnalyticsPage --> <!-- @impl: web-ui/src/components/admin/ReportsPage.tsx::ReportsPage --> <!-- @impl: web-ui/src/components/admin/ActivityPage.tsx::ActivityPage --> <!-- @manual -->
4. CI models 2,000 active users with three sessions each, enforcing one sub-4-KB historical state write and zero additional KV reads per positive ping plus the approved D1 row ceilings. [SaaS live-quota and entitlement reads](subscription.md#req-sub-025-durable-historical-usage-accounting) remain separate. <!-- @test: src/__tests__/lib/usage-report-claims.test.ts (REQ-OPS-057 AC4: measures real D1 writes and read-only replay for one three-session history snapshot) --> <!-- @impl: src/timekeeper/index.ts::Timekeeper --> <!-- @impl: src/timekeeper/accounting.ts::applyPositiveDelta --> <!-- @test: src/__tests__/timekeeper/accounting-load.test.ts (historical accounting operation fixture (REQ-OPS-057 AC6)) --> <!-- @test: src/__tests__/timekeeper/accounting-integration.test.ts (uses one accounting-state write and zero KV reads for repeated positive pings) -->
5. Integration exception-visibility evidence gates sampled Production promotion ([REQ-OPS-168](#req-ops-168-deployment-observability-and-d1-metrics)). <!-- @impl: documentation/lanes/deployment.md::Integration acceptance checklist --> <!-- @manual -->
6. Account operation and spend alerts must precede Production history enablement. <!-- @impl: documentation/lanes/deployment.md::Integration acceptance checklist --> <!-- @manual -->

**Constraints:**

- Cloudflare platform capacity remains contractually external.
- No queue, cache, coordinator, or second database is introduced for cost control.

**Priority:** P1

**Dependencies:** [REQ-SUB-025](subscription.md#req-sub-025-durable-historical-usage-accounting), [REQ-OPS-056](#req-ops-056-non-destructive-d1-deployment-boundary), [REQ-OPS-167](#req-ops-167-ping-log-omission-and-failure-discoverability), [REQ-OPS-168](#req-ops-168-deployment-observability-and-d1-metrics)

**Verification:** Automated: [Core session projection](../../src/__tests__/routes/session-batch-status.test.ts), [ancillary state](../../src/__tests__/routes/session-ancillary-status.test.ts), [accounting load](../../src/__tests__/timekeeper/accounting-load.test.ts), [accounting-integration.test.ts](../../src/__tests__/timekeeper/accounting-integration.test.ts), [D1 history snapshot and replay](../../src/__tests__/lib/usage-report-claims.test.ts); Manual: [Integration acceptance](../../documentation/lanes/deployment.md#integration-acceptance-checklist)

**Status:** Implemented

---

### REQ-OPS-168: Deployment observability and D1 metrics

**Intent:** Keep deployment telemetry available within environment sampling limits without disclosing user or secret material in D1 measurements.

**Applies To:** Operator

**Acceptance Criteria:**

1. Production and Enterprise sample at 0.05; Integration targets retain a sampling rate of 1. <!-- @impl: scripts/ci/set-head-sampling.mjs::setHeadSampling --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: src/__tests__/ci/usage-d1-deploy.test.ts (observability deployment boundary (REQ-OPS-057)) -->
2. Sampled D1 metrics record rows read, rows written, and SQL duration without user or secret material. <!-- @impl: src/lib/admin-usage.ts::writeUsageHistory --> <!-- @test: src/__tests__/lib/admin-usage.test.ts (logs bounded D1 metrics without user or secret material (REQ-OPS-057 AC5)) -->

**Constraints:** Cloudflare platform capacity remains contractually external; sampling alone does not establish the promotion evidence in [REQ-OPS-057](#req-ops-057-bounded-administration-operation-envelope) AC5.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [deployment observability](../../src/__tests__/ci/usage-d1-deploy.test.ts), [D1 metrics](../../src/__tests__/lib/admin-usage.test.ts)

**Status:** Implemented

---

### REQ-OPS-167: Ping log omission and failure discoverability

**Intent:** Operation logging omits successful-ping noise while keeping structured failures discoverable.

**Applies To:** Operator

**Acceptance Criteria:**

1. Routine successful pings emit no custom logs. When a SaaS ping ends a trial early at its compute cap, it logs the billing transition after recording that the trial was ended. <!-- @impl: src/timekeeper/index.ts::handlePing --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @manual: Inspect existing full-fidelity ping and trial-ending records; do not trigger a billing transition for verification. -->
2. Structured failures remain discoverable. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/index.ts::app.onError --> <!-- @manual: Inspect existing caught and uncaught failure records in full-fidelity Integration logs; sampling configuration alone is not evidence. -->

**Constraints:**

- Cloudflare platform capacity remains contractually external.
- No queue, cache, coordinator, or second database is introduced for cost control.

**Priority:** P1

**Dependencies:** [REQ-SUB-025](subscription.md#req-sub-025-durable-historical-usage-accounting), [REQ-OPS-056](#req-ops-056-non-destructive-d1-deployment-boundary)

**Verification:** Manual: [Integration acceptance](../../documentation/lanes/deployment.md#integration-acceptance-checklist)

**Status:** Implemented

---

### REQ-OPS-060: Optional persistent container SSH authorization

**Intent:** An operator may provision one repository-scoped break-glass SSH identity before an incident so a running container can be inspected without a diagnostic redeployment.

**Applies To:** Operator

**Acceptance Criteria:**

1. Source-controlled container configuration starts with SSH disabled and no authorized key. <!-- @impl: wrangler.toml::containers.ssh --> <!-- @test: host/__tests__/container-ssh-config.test.js (keeps SSH disabled when the repository secret is absent) -->
2. Without optional operator authorization, deployments keep SSH disabled and install no authorized identity. <!-- @impl: scripts/ci/configure-container-ssh.mjs::configureContainerSsh --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/container-ssh-config.test.js (keeps SSH disabled when the repository secret is absent) -->
3. Valid shared public authorization enables exactly one fixed operator identity in each selected deployment. <!-- @impl: scripts/ci/configure-container-ssh.mjs::normalizeEd25519PublicKey --> <!-- @impl: scripts/ci/configure-container-ssh.mjs::configureContainerSsh --> <!-- @test: host/__tests__/container-ssh-config.test.js (enables SSH with exactly the validated repository public key) -->
4. Invalid authorization material leaves deployment configuration unchanged and is not disclosed. <!-- @impl: scripts/ci/configure-container-ssh.mjs::normalizeEd25519PublicKey --> <!-- @test: host/__tests__/container-ssh-config.test.js (rejects malformed or non-Ed25519 keys without changing the config) -->
5. Authorization configuration receives only public material. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/container-ssh-config.test.js (wires only the public key before Worker promotion) -->
6. Authorization configuration completes before Worker promotion. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/container-ssh-config.test.js (wires only the public key before Worker promotion) -->

**Constraints:** The private credential remains under operator-controlled client custody; Cloudflare account write authorization and possession of the matching private key are independent connection requirements; SSH exposes no public container port.

**Priority:** P1

**Dependencies:** [REQ-OPS-014](#req-ops-014-container-binding-and-scaling-from-image)

**Verification:** Automated: [container-ssh-config.test.js](../../host/__tests__/container-ssh-config.test.js)

**Status:** Implemented

---

### REQ-OPS-061: Persistent container SSH identity lifecycle

**Intent:** A provisioned operator identity remains available for incident inspection while authorization changes stay deployment-controlled.

**Applies To:** Operator

**Acceptance Criteria:**

1. Adding, rotating, or removing the authorized identity requires a reviewed deployment. <!-- @manual -->
2. Later connections to a running authorized instance require no configuration deployment. <!-- @manual -->

**Constraints:** Private-key custody and Cloudflare account authorization remain independent of deployment.

**Priority:** P1

**Dependencies:** [REQ-OPS-060](#req-ops-060-optional-persistent-container-ssh-authorization)

**Verification:** Manual: [Idle metering and identity lifecycle acceptance](../../documentation/lanes/deployment.md#idle-metering-and-identity-lifecycle-acceptance)

**Status:** Implemented

---

### REQ-OPS-062: Build-bundled basic image tooling

**Intent:** Agents can produce ordinary image assets without installing a graphics stack in each session.

**Applies To:** All session users

**Acceptance Criteria:**

1. The built image renders SVG to PNG without network access, preserving dimensions and image content. <!-- @impl: Dockerfile::librsvg2-bin --> <!-- @test: host/__tests__/basic-image-tooling.test.js (renders SVG and converts PNG to JPEG offline with bundled tools) -->
2. The built image converts PNG to JPEG without network access, preserving dimensions and recognizable image content. <!-- @impl: Dockerfile::imagemagick --> <!-- @test: host/__tests__/basic-image-tooling.test.js (renders SVG and converts PNG to JPEG offline with bundled tools) -->
3. Python provides Pillow and usable bundled fonts for local image manipulation. <!-- @impl: Dockerfile::python3-pil --> <!-- @impl: Dockerfile::fonts-dejavu-core --> <!-- @test: host/__tests__/basic-image-tooling.test.js (renders SVG and converts PNG to JPEG offline with bundled tools) -->

**Constraints:**

- Use the base distribution's maintained packages.
- Preserve ImageMagick security policy.
- No model weights, external generation provider, or startup package installation.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [basic-image-tooling.test.js](../../host/__tests__/basic-image-tooling.test.js)

**Status:** Implemented

---

### REQ-OPS-172: Bundled Python packaging tools

**Intent:** The image supplies Python packaging tools without requiring startup installation or bypassing system-Python protections.

**Applies To:** All session users

**Acceptance Criteria:**

1. Pip is available through system Python. <!-- @impl: Dockerfile::python3-pip --> <!-- @test: host/__tests__/basic-image-tooling.test.js (renders SVG and converts PNG to JPEG offline with bundled tools) -->
2. Newly created virtual environments provide pip without downloading it at session startup. <!-- @impl: Dockerfile::python3-venv --> <!-- @test: host/__tests__/basic-image-tooling.test.js (renders SVG and converts PNG to JPEG offline with bundled tools) -->

**Constraints:** Use maintained distribution packages, preserve system-Python security policy, and do not install packages at session startup.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [basic-image-tooling.test.js](../../host/__tests__/basic-image-tooling.test.js)

**Status:** Implemented

---

### REQ-OPS-063: HTTPS distribution package sources

**Intent:** Distribution package installation works through approved HTTPS egress without requiring direct HTTP access.

**Applies To:** All session users

**Acceptance Criteria:**

1. The shipped APT repository configuration schedules index downloads over HTTPS. <!-- @impl: Dockerfile::APT_HTTPS_SOURCES --> <!-- @test: host/__tests__/basic-image-tooling.test.js (APT schedules repository index downloads exclusively over HTTPS) -->

**Constraints:**

- Preserve TLS verification, repository signatures and existing egress authorization.
- Destination access remains subject to enterprise policy; no direct-network exception is granted.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [basic-image-tooling.test.js](../../host/__tests__/basic-image-tooling.test.js)

**Status:** Implemented

---

### REQ-OPS-177: Verified docs-only PR updates

**Intent:** Skip repeated CI workloads on proven prose-only feature updates without weakening promotion.

**Applies To:** User

**Acceptance Criteria:**

1. A same-repository feature PR synchronization into `develop` qualifies only for an allowlisted Markdown diff from the exact previous head, with all three workflows verified normal and green on that prior head for the same PR and base. <!-- @impl: scripts/ci/docs-only-ci.mjs::evaluateDocsOnly --> <!-- @test: host/__tests__/docs-only-ci.test.js (REQ-OPS-003: exact previous normal CI and docs-only synchronize) -->
2. Each workflow skips only its own workloads on affirmative evidence; missing or ambiguous evidence runs that workflow normally. An affirmative PR Checks skip issues no `test` summary or deployment receipt. <!-- @impl: .github/workflows/test.yml::changes --> <!-- @impl: .github/workflows/fuzz.yml::docs-only --> <!-- @impl: .github/workflows/codeql.yml::docs-only --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (REQ-OPS-003: skips workloads and receipt only on an affirmative docs-only decision) --> <!-- @test: host/__tests__/nightly-pr-checks-routing.test.js (REQ-OPS-177: a workflow with missing proof runs even if the other workflows skip) -->
3. Each eligible workflow publishes its exact `normal` or `skip` decision in current-attempt Jobs API step metadata. <!-- @impl: .github/workflows/test.yml::changes --> <!-- @impl: .github/workflows/fuzz.yml::docs-only --> <!-- @impl: .github/workflows/codeql.yml::docs-only --> <!-- @manual: documentation/lanes/ci-cd.md#docs-only-synchronization -->

**Constraints:**

- The evaluator runs from the exact PR base with read-only credentials.
- Preserve triggers, required checks, promotion, deployment, and standalone Zizmor behavior.

**Priority:** P1

**Dependencies:** [REQ-OPS-003](#req-ops-003-pr-checks-run-lint-test-typecheck-and-security-audit)

**Verification:** Automated: [Docs-only evaluator](../../host/__tests__/docs-only-ci.test.js), [PR Checks routing](../../host/__tests__/nightly-pr-checks-routing.test.js); Manual: [Docs-only synchronization](../../documentation/lanes/ci-cd.md#docs-only-synchronization)

**Status:** Implemented

---
