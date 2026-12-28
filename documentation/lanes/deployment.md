# Development & Deployment

Default deployment execution, verification, rollback, and development references.

**Audience:** Developers, Operators

**Owns:** when to deploy, operator action, verification, rollback, and public target boundaries. **Does not own:** workflow internals, source composition, or private environment procedures.

## Contents

- [Standard Deployment](#standard-deployment)
- [Integration acceptance checklist](#integration-acceptance-checklist)
- [Dormant Review enrollment](#dormant-review-enrollment)
- [Enterprise Mode Secrets](#enterprise-mode-secrets)
- [Strict Gateway Egress (Enterprise Mode)](#strict-gateway-egress-enterprise-mode)
- [Production Rollback](#production-rollback)
- [Development Reference](#development-reference)
- [Source and Runtime Composition Aliases](#source-and-runtime-composition-aliases)
- [Cost estimates](#cost-analysis)
- [Governed Mode migration (ancillary-status driven)](#governed-mode-migration-ancillary-status-driven)
- [Requirement and Source Map](#requirement-and-source-map)
- [Related Documentation](#related-documentation)

---

## Standard Deployment

**When:** Normal production promotion starts automatically after the reviewed `main` commit's required `PR Checks` workflow succeeds. Use a manual **production** dispatch only for an initial deployment or an intentional retry/recovery from `main`; manual integration dispatches may use another branch, but the workflow rejects a manual production target unless the ref is `main`.

**Prerequisites:** Confirm the intended commit is `origin/main`, every required exact-head check is green, and the established `CLOUDFLARE_API_TOKEN` has D1 Edit plus its existing deployment permissions. Migration runs before Worker promotion. Historical database identity, restore boundaries, and retention belong to [Billing](billing.md#d1-database-and-migrations); routine Administration belongs to [Configuration](configuration.md). [REQ-OPS-056](../../sdd/spec/operations.md#req-ops-056-non-destructive-d1-deployment-boundary) owns migration safety. Integration acceptance and account operation/spend alerts remain prerequisites for sampled Production history rollout under [REQ-OPS-057](../../sdd/spec/operations.md#req-ops-057-bounded-administration-operation-envelope).

<a id="credential-upgrade-prerequisite"></a>
**Credential upgrade prerequisite.** The [GitHub credential cutover](configuration.md#github-integration) upgrades the shared `deploy-keys` layout directly. Before the first cutover on each target (including manual Production or integration dispatch), match its Worker deployment history to exact commit SHAs in the [Deploy records](#deploy-pipeline-record-inspection). For automatic promotion, do this before merging. Check `src/lib/deploy-credentials.ts` at each relevant deployed SHA (or `src/lib/cloudflare-token.ts` before that file existed). The compatible layout reads and writes Cloudflare credentials in `deploy-keys:<bucket>`; authoritative `deploy-cloudflare:<bucket>` values or clear markers identify the incompatible interim layout. Record the result with the promotion evidence. If any target served that layout or a revision cannot be classified, stop. See [Cloudflare OAuth credential storage](configuration.md#cloudflare-oauth-credential-storage).

**Cloudflare revision cutover.** Before first deployment of revision-addressed credentials, verify that the target never served the interim shared-record revision fence (the `cloudflareCredentialRevision` owner key and `cloudflareRevision` KV field). That layout cannot be imported safely. If deployment history is incomplete or the target served that layout, stop promotion. See [Production Rollback](#production-rollback) for the corresponding rollback gate. <!-- @impl: src/lib/deploy-credentials.ts::CloudflareCredentialStore -->

Web Push is optional. To enable it, define `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY` as one complete repository-level Actions secret group shared by every deployment environment; no GitHub Environment may override those names. The subject and public key use secret context to mask Actions step metadata, while only the private key is confidential at runtime. The [deployment workflow](../../.github/workflows/deploy.yml) accepts the wholly absent group but fails before Worker deployment when configuration is partial, whitespace-padded, malformed, or when the unpadded-base64url P-256 pair does not match ([REQ-OPS-173](../../sdd/spec/operations.md#req-ops-173-deployment-notification-sender-validation), [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries)).

Without the group, Push delivery and the Settings enrollment control are unavailable. When configured, keep the private key out of Wrangler configuration and logs. Rotating the pair invalidates existing Push subscriptions across every environment and requires re-enrollment; follow [Shared settings and Web Push identity](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/reference/core-settings.md). For a manual retry, confirm the failed automatic run did not already promote the same tree.

**Action:** For normal promotion, retain the automatically triggered `Deploy` run. For initial deployment or retry, run GitHub's `Deploy` workflow from `main` with target **production**; the manual target defaults to integration. Never substitute a local Wrangler deploy. The workflow verifies the source tree, builds/scans or provenance-verifies a retained container image, publishes and binds a fresh image by its content-addressed tag or reuses a retained image by its required provenance-verified digest, and deploys the Worker and binding. Downstream digest readback/attestation remains a separate identity check, not evidence that the fresh branch binds by digest. Workflow topology and permissions belong to [CI/CD](ci-cd.md#deploy-workflow-detail).

**Verify:** Retain the successful run URL and deployed commit. After secret upload and service-user provisioning, confirm the final version serves 100% of traffic and verify the deployed origin explicitly:

```sh
CODEFLARE_URL=https://<production-host>
curl -fsS "$CODEFLARE_URL/public/auth/providers" | jq -e '.providers | type == "array"'
```

Exercise the changed user path after provider discovery returns the expected `{ providers: [...] }` envelope. Changes that affect sessions require creating and starting a disposable session, observing it reach `running`, opening its terminal or IDE route, and deleting it cleanly; a health response alone is insufficient.

**Rollback:** Stop and use [Production Rollback](#production-rollback) when a changed user path fails or the deployed version does not match the reviewed tree. Do not deploy another unreviewed tree as an incident workaround.

### Deploy pipeline record inspection

Read-only method for [REQ-OPS-001](../../sdd/spec/operations.md#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline). Apply [pipeline record prerequisites](ci-cd.md#pipeline-record-inspection). Inspect existing Deploy records, not the execution instructions above: this inspection authorizes no dispatch, deployment, namespace creation or settings change. Retain exact revision, run/attempt, event, environment, resolved Worker identity and verified source-tree correlation without secrets.

For AC2 inspect separate retained native dispatch records for production, integration, enterprise and enterprise integration. Compare each actual environment input with **Resolve deploy target** / **Log resolved parameters**, job environment and **Deploy summary**. Production must resolve from `main`; inspect **Block production deploys from non-main branches**. Confirm the exact-tree verification path and completed deployment, not only the dispatch menu. Missing an environment's completed record is BLOCKED for that observation; wrong target/tree or a passing non-main production promotion is FAIL. Reuse the [pipeline contract](ci-cd.md#deploy-workflow-detail), including explicit-run fail-closed behavior, inline fallback, serialization and outcome safeguards.

For [REQ-ENTERPRISE-006 AC5](../../sdd/spec/setup.md#req-enterprise-006-deploy-time-aig-secrets-and-enterprise_mode-var), inspect GitHub's `enterprise` environment branch policy: only `main` and `develop` are admitted. `enterprise integration` is a separate target with its own policy. A ref can select a target without being admitted to deploy. Compare retained records where available; do not dispatch a run to test admission.

For AC5 of REQ-OPS-001 inspect **Deploy worker** / **Resolve KV namespace** at that same revision. Correlate successful namespace listing with the resolved `${WORKER_NAME}-kv` title and reported namespace identity, then inspect the script's substitution of `id = "placeholder"` in `wrangler.toml`. Existing matching namespaces are reused; creation applies only after a valid inventory establishes absence. A failed listing or a successful exit with a blank, malformed, or ambiguous inventory stops before creation or rebinding. The host fixture executes the resolver against a stub Wrangler and disposable config; provider binding still requires retained deployment evidence. <!-- @impl: scripts/ci/resolve-kv-namespace.sh::KV_TITLE -->

Correlate subsequent **Deploy to Cloudflare** binding output where retained. No deployed config artifact is promised by this workflow; if application of the resolved identity cannot be established from retained output/source, that part remains BLOCKED, not inferred from a green summary.

Accept list/reuse and list/no-match/create branches separately from existing approved records. In retained failure records, failed listing must stop without guessing or creating, and unresolved identity must stop before Worker promotion. Wrong binding or promotion after resolution failure is FAIL. Missing branch or rejection records is BLOCKED for those observations. Setup-route mock-KV tests do not establish this deployment behavior; no namespace may be created or modified to fill the evidence gap here.

For the nonmanual AC1/AC3/AC4, existing routing, gate and artifact-handoff configuration tests provide bounded definition/expression/topology coverage. Supplement acceptance by inspecting native main-push PR Checks → Deploy correlation, the prepare/build-worker/container/deploy graph and timestamps, **Build frontend**, **Build landing page**, **Upload built assets** and **Download built assets**. Require frontend before landing and one `web-ui-dist` handoff from the same run/tree. Declared parallel dependencies do not prove executed overlap; missing overlap or asset provenance is unverified. These observations do not change AC markers or replace post-secrets user-path verification.

---

### Allocation and image-binding acceptance

For [OPS-007/012/014](../../sdd/spec/operations.md), apply [pipeline prerequisites](ci-cd.md#pipeline-record-inspection) to existing Deploy records and private operator-retained provider readback. Match source, target, resolved profile, instance override and image digest. Missing readback is unavailable; source patches or green deploys alone do not prove provider application. No deployment or allocation experiment is authorized.

| Scope | Required observation |
|---|---|
| OPS-007 AC1/2/5; OPS-014 AC1–3/6 | Compare resolved profile CPU/memory/disk and canonical defaults with effective provider configuration. Match the emitted content-addressed tag, pushed digest and final binding, with no deploy-time rebuild. Wrong allocation/binding fails. |
| OPS-007 AC6 | Check Enterprise Integration’s effective container regions are `EEUR` and `WEUR`. Confirm other environments retain default placement. |
| OPS-007 AC3; OPS-012 AC1–4 | Compare retained defaults and positive-integer overrides across profiles: override wins. Reject zero, negative, fractional and multiline overrides before patching. The host fixture executes allocation against disposable config; deployed Worker cap requires provider readback. |
| OPS-007 AC4 | Compare resolved regular/admin limits with observed admission records. This is best-effort admission, not an atomic concurrency reservation or hard isolation guarantee. |
| OPS-014 AC4/5 | In retained runs, nonempty cache-bust bypasses registry reuse; a changed token invalidates the affected agent layer. Unrelated layers may reuse; same token need not rebuild. Match bound image to selected output. Repository SSH remains disabled/key-free; persistent identity provisioning is private-owned. |

### Idle metering and identity lifecycle acceptance

For OPS-006 inspect existing authorized instance analytics, last-input/idle records and confirmed sleep. CPU, provisioned-memory and local-disk totals stop increasing after reporting lag. Missing granularity is unavailable; stopped status alone is not billing evidence. Compare retained R2 restoration and local-only ephemeral absence through [replacement acceptance](storage-and-sync.md#session-replacement-storage-acceptance). Separate other Worker/DO/R2/log/storage/network charges: no Container usage does not mean no account charge.

For OPS-006 cost estimates, record the intended active-session workload, instance resources, active duration and applicable current Cloudflare rates. Calculate Container cost separately from shared platform costs using the [pricing reference](#cost-analysis); do not use a fixed historical per-user quote or perform a billing experiment.

For OPS-061 use the private [persistent SSH runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/operations/container-ssh.md) and existing add/rotate/remove records. Compare effective authorized public-key identities and access outcomes. Later authorized access to the same running instance works without another configuration deployment. Private-key custody and account permissions remain separate. Missing private records are unavailable; this method authorizes no key creation, extraction, rotation, connection or deployment.

## Integration acceptance checklist

**When:** Qualifying an Integration release before any separately authorized sampled Production promotion ([REQ-OPS-057](../../sdd/spec/operations.md#req-ops-057-bounded-administration-operation-envelope)).

**Prerequisites:** Record the exact commit and Deploy run. Use authorized Integration targets and test identities; this checklist grants no production, billing, credential or deployment permission. Account operation and spend alerts must be in place before Production history is enabled.

**Action:**

- Verify mode-aware navigation and every applicable Environment section in Default, Onboarding, SaaS and Enterprise.
- Perform one non-destructive Environment review and apply, including conflict, reconnect, failure and interrupted states.
- In Enterprise AI Routing, Discover a target and review its result. For missing unsaved proof, retain the draft and use Advanced Verify or explicit Mark as verified before Review and Confirm Save; no custom-backend description or wizard is required.
- Run bounded target discovery and verify the Pi 0.84.4 canary's streaming, tool call, exact result replay, logical-probe/HTTP-attempt counts and non-activation. Revalidate after a route version or declared backend changes; the canary baseline is not the installed Pi runtime version.
- Activate a successfully checked route through explicit Review changes and Confirm Save; observed-path success requires acknowledging that other backends remain untested. Verify unchecked routes cannot be activated and a stale `baseRevision` is rejected.
- Start Pi for an explicitly enabled fallback policy and a matching group: verify only eligible allowed routes appear, startup defaults match the policy, `/model` switches routes and tool replay completes. Disabled fallback and empty first-matching policies must grant no routes.
- In three fresh sessions, verify clean Browser IDE URLs and reject public workspace selectors at Worker and host HTTP/WebSocket boundaries ([REQ-IDE-012](../../sdd/spec/browser-ide.md#req-ide-012-fixed-clean-browser-ide-workspace-selection), [REQ-IDE-015](../../sdd/spec/browser-ide.md#req-ide-015-clean-browser-ide-url-and-private-workspace-selection)).
- In fresh Pi, Claude and unsupported sessions, observe rendered account-free chrome ([REQ-IDE-021](../../sdd/spec/browser-ide.md#req-ide-021-account-free-browser-ide-chrome)).
- During long panel turns, verify GPT-5.6 Sol summaries and the unchanged Qwen thinking path ([REQ-IDE-027](../../sdd/spec/browser-ide.md#req-ide-027-native-pi-panel-reasoning-and-bounded-progress)).
- Verify an editor request renders host-owned edits or rejects without indefinite waiting ([REQ-IDE-028](../../sdd/spec/browser-ide.md#req-ide-028-native-inline-chat-dispatch-error-isolation)).
- Verify no-change feedback and the controller-owned review journey, then immediate Panel Chat recovery after an Inline result ([REQ-IDE-029](../../sdd/spec/browser-ide.md#req-ide-029-native-inline-chat-feedback), [REQ-IDE-033](../../sdd/spec/browser-ide.md#req-ide-033-controller-owned-inline-review-lifecycle), [REQ-IDE-043](../../sdd/spec/browser-ide.md#req-ide-043-native-pi-provider-history-isolation), [REQ-IDE-058](../../sdd/spec/browser-ide.md#req-ide-058-native-pi-inline-history-isolation)).
- Before another Inline lifecycle change, classify the deployed failure using Output-channel diagnostics ([REQ-IDE-034](../../sdd/spec/browser-ide.md#req-ide-034-bounded-inline-lifecycle-diagnostics)).
- After separately authorized disposable temporary-file cleanup, complete Plan Mode in the running Pi session without restarting its container ([REQ-AGENT-160](../../sdd/spec/agents.md#req-agent-160-durable-late-pi-extension-loading)).
- Verify Analytics empty-history and data-start states, actual period-history chart, Timekeeper-lag disclosure, user detail, deleted-user history and CSV download.
- Verify Reports disabled state, schedule presentation, current-month test email, provider failure and delivery history.
- Verify Activity empty and retained-run states. Confirm records contain no submitted secrets.
- Leave Analytics, Reports and Activity idle through a stable polling interval: their data requests must not recur. Then exercise navigation, filters, explicit refresh and an applicable run reconnect; only those actions should request their data.
- In browser Network, filter to `/api/sessions/batch-status`. Verify five-second transition polling and cancellation of scheduled polls when hidden.
- With sessions stable and the observer page visible, verify 60-second polling with the dropdown closed.
- With stable sessions and the dropdown open, verify a five-second delay from each settled read to the next.
- Test both dropdown open and visibility return without a pending read; each should trigger an immediate read.
- Repeat both actions while a lifecycle read is visibly pending. Throttle the authorized Integration observer if needed. Verify no overlap and that polling resumes after settlement. If this case cannot be observed, record it as unverified.
- Verify desktop and mobile hierarchy against the approved Administration and Analytics design catalog.
- In full-fidelity logs, distinguish routine successful pings, which emit no custom success log, from the billing event emitted after a SaaS ping ends a trial at its compute cap and records the transition.
  - Inspect existing observations only; do not end a trial or trigger a charge for this check. No existing trial-ending record means that exception was not observed.
  - Confirm one caught structured error and one uncaught route exception are discoverable in Integration logs ([REQ-OPS-167 AC1–AC2](../../sdd/spec/operations.md#req-ops-167-ping-log-omission-and-failure-discoverability)).

**Verify:** Retain observations bound to the exact commit, Deploy run and tested mode/target. Integration exception-visibility evidence is mandatory before sampled Production promotion; independently verify operation/spend alerts before enabling Production history. Browser and visual acceptance belongs to the operator on Integration. CI does not pretend a component snapshot proved any of this.

**Rollback:** Stop promotion on failure. Restore only separately authorized Integration test changes from their recorded baseline; unresolved acceptance never grants permission to change Production or manufacture passing evidence.

## Dormant Review enrollment

This procedure verifies **inactive** trust, not remote activation. Production use, activation and live publication require separate authorization and end-to-end proof. <!-- @impl: src/operators/boundary-action-installation.ts::verifyBoundaryWorkflow -->

1. Configure `OPERATOR_REVIEW_EXECUTABLE_SHA` to the exact tested Codeflare runtime commit.
2. Configure `OPERATOR_REVIEW_ORIGINS` with precisely `dev`, `integration` and `production` HTTPS origins maintained by the installer, never derived from a target PR or request. Missing or unverified configuration denies enrollment.
3. Use a platform administrator's current Codeflare GitHub connection with repository workflow-write permission, authenticated Access and CSRF protection.
4. Use the [protected workflow proposal contract](api-reference.md#protected-review-workflow-enrollment) with the target repository, protected ref and approved installation.
5. Inspect and merge the ordinary proposal PR under the target repository's protected-branch policy. This documentation does not authorize that merge.
6. Verify the same target through that contract. Read back the protected-base workflow identity and confirm the resulting binding is **inactive**.
7. A pending PR, successful test or verification cannot start Review or grant Action claim authority. An inactive binding permits local review only without a competing active Review binding.
8. Independently verify the maintained runtime pin, target installation and live publication before claiming live acceptance.

---

## Enterprise Mode Secrets

**Type:** Canonical private-runbook redirect.

The enterprise GitHub Environment layout, activation variable, account overrides, AI Gateway fallback secrets, required token permissions, and deployment procedure are maintained in the [Enterprise deployment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md). This public lane intentionally does not duplicate non-default deployment credentials.

Before rolling out [live Hermes eviction](vault.md#durable-pi-facts), confirm that no direct-layout writer started before upload fencing remains running on the target. Old containers do not switch upload endpoints in place. If an exit is unconfirmed, hold the rollout; a Stop request alone is not enough. <!-- @impl: src/container/index.ts::launchSession -->

---

## Strict Gateway Egress (Enterprise Mode)

**Type:** Canonical private-runbook redirect.

The enterprise-only binding procedure, Gateway policy preparation, verification steps, and rollback runbook are maintained in the [Strict Gateway Egress runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/operations/strict-gateway-egress.md). The behavioral contract remains public in [Security](security.md#strict-gateway-egress-enterprise-mode) and [REQ-ENTERPRISE-016](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress).

Strict mode includes Browser REST/CDP, not just direct-internet calls. Authorized deployment verification must separately establish correlated REST policy/scanner outcomes and real Gateway-routed CDP compatibility; CI socket fixtures or binding presence alone prove neither. No Gateway policy or subscription change is implied.

---

## Production Rollback

**When:** The active production Worker deployment is faulty and a previous version remains compatible with current bindings and stored data.

**Prerequisites:** Obtain explicit incident authorization. Run from the repository root with the production `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` exported, then confirm `npx wrangler whoami` names the production account. Record the failed user-flow step and expected result. Worker rollback does not roll back resources, bindings, or additive D1 migrations.

**Deploy credential compatibility.** Do not roll back to a Worker that reads GitHub from the old shared record: it can ignore a newly connected grant or use an old token that the current Worker no longer accepts. If compatibility is uncertain, stop and prepare a forward fix. See [GitHub Integration](configuration.md#github-integration).

Do not roll back to a Worker that cannot honor Cloudflare’s committed revision and retirement state: it can miss newer grants or accept a stale shared record. Reconnecting on the older Worker does not update the current authority. If compatibility cannot be established, use a forward fix. <!-- @impl: src/lib/deploy-credentials.ts::CloudflareCredentialStore -->

**Command:** Record the version currently serving traffic first — it is both the version the incident is about and the baseline the post-rollback check compares against. Resolve `WORKER_NAME` from the successful Deploy run or production configuration (`CLOUDFLARE_WORKER_NAME`, default `codeflare`). Then list successful production workflow runs and that Worker's deployments, choose the newest deployment created before the faulty release whose account, Worker, release identity and deployment timing correlate with a successful production-target `Deploy` run, inspect that candidate, and pass it to rollback using the [Wrangler Worker commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/). `rollback` takes the **version** ID that `versions view` confirms, not a deployment ID:

```sh
WORKER_NAME="${CLOUDFLARE_WORKER_NAME:-codeflare}"
npx wrangler deployments status --name "$WORKER_NAME"
gh run list --workflow deploy.yml --branch main --status success --limit 10
npx wrangler deployments list --name "$WORKER_NAME"
npx wrangler versions view <CANDIDATE_VERSION_ID> --name "$WORKER_NAME"
npx wrangler rollback <CANDIDATE_VERSION_ID> --name "$WORKER_NAME"
```

Only runs target-labelled **Deploy production (main)** qualify as production evidence; successful main-branch dispatches may instead target an integration. Expand the ten-run history when needed. Correlate account, Worker, release and deployment timing with the run, not exact equality with its start timestamp. If identity or compatibility is uncertain, stop rather than guess a version. <!-- @impl: .github/workflows/deploy.yml::run-name -->

For a paper rollback, leave account, origin, faulty and candidate version IDs, failed-flow baseline, and compatibility as incident parameters. The commands define the ordered procedure; absent incident inputs prevent execution or a recovery claim, not explanation of that procedure. Never substitute an integration version or invent a successful check.

Cloudflare immediately creates a deployment that sends 100% of traffic to the selected version, as defined by its [rollback behavior](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/).

**Verifies:** Confirm the active deployment, public health, and provider discovery:

```sh
CODEFLARE_URL=https://<production-host>
npx wrangler deployments status --name "$WORKER_NAME"
curl -fsS "$CODEFLARE_URL/api/health" | jq -e '.status == "ok"'
curl -fsS "$CODEFLARE_URL/public/auth/providers" | jq -e '.providers | type == "array"'
```

The status output names only the selected version at 100% traffic and provider discovery returns an array. Re-run the recorded failed step and confirm its expected result before closing the incident.

**Rollback:** If incompatible, correct or revert source on a branch and follow protected promotion through canonical `develop` to `main`, required checks, and an authorized merge. A feature-to-main PR cannot satisfy `Develop promotion source`. Main-push checks then authorize automatic deployment; old-SHA production dispatches are intentionally blocked. This reference authorizes no merge or incident action. See [Cloudflare's rollback guidance](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/).

---

<a id="development"></a>
## Development Reference

**Prerequisites:** Use the Node.js runtime selected by the [CI workflow](../../.github/workflows/test.yml), install the root and affected package dependencies, and use local Docker/Wrangler only for development. Production deployment is workflow-owned.

```bash
npm install
(cd web-ui && npm install)
npm run dev
npm run lint
npm run lint:fix
npm run typecheck
npm test
(cd web-ui && npm run dev)
(cd web-ui && npm run build)
```

These are command references, not permission to run local checks in a constrained agent session. GitHub Actions supplies authoritative exact-head results. Never run `npm run deploy` as a substitute for reviewed production promotion.

<a id="file-structure"></a>
<a id="intentional-schema-duplication-bundle-boundary"></a>
<a id="critical-paths-inside-container"></a>
## Source and Runtime Composition Aliases

The current repository/package map and intentional backend/frontend schema bundle boundary are owned by [Architecture](architecture.md#source-composition). Image and runtime paths—including workspace, agent configuration, Pi package cache, rclone configuration, and sync status/log files—are owned by [Container](container.md#runtime-paths). Run `tree -L 2 -I node_modules` from the repository root for a live tree rather than relying on a copied deployment inventory.

<a id="cost-analysis"></a>
<a id="per-container-pricing"></a>
## Cost estimates

[Cloudflare Containers pricing](https://developers.cloudflare.com/containers/pricing/) is authoritative for current rates. Estimates depend on provisioned resources, active usage and workload duration; they are not a fixed per-user quote or a complete platform-cost estimate. [Billing](billing.md) owns metering distinctions; [Container](container.md) owns ephemeral runtime and recovery. Follow [REQ-OPS-006](../../sdd/spec/operations.md#req-ops-006-idle-containers-stop-metered-container-resources) for cost-model scope.

---

<a id="governed-mode-migration-batch-status-driven"></a>
## Governed Mode migration (ancillary-status driven)

**Type:** Canonical private-runbook redirect.

The owner's slower/event-driven `/api/sessions/ancillary-status` request plans regime reconciliation and schedules verified resumable migration advancement. Frequent `batch-status` returns only the D1 session projection; it does not drive migration. Migration never runs on the container-start path. [REQ-SESSION-244 AC2](../../sdd/spec/session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling) owns the separate ancillary scheduling boundary. <!-- @impl: src/routes/session/lifecycle.ts::app -->

The operator procedure, migration bounds, pause/resume behavior, verification, rollback, and recovery guidance are maintained in the [Governed Mode migration runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/operations/governed-mode-migration.md). The public state-machine rationale remains in [AD91](../decisions/README.md#ad91-governed-mode-migration-is-a-verified-gated-chunked-state-machine-replace-copy-not-a-boolean-marker-lazy-reconcile).

---

<a id="specification-coverage"></a>
## Requirement and Source Map

| Procedure / alias | Requirements | Source owner | Evidence |
|---|---|---|---|
| Automatic production promotion | [REQ-OPS-001](../../sdd/spec/operations.md#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline), [REQ-OPS-013](../../sdd/spec/operations.md#req-ops-013-deploy-command-and-post-deploy-hooks) | Deploy workflow | Exact-head workflow run and changed user-path verification |
| Image and binding promotion | [REQ-OPS-002](../../sdd/spec/operations.md#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push), [REQ-OPS-014](../../sdd/spec/operations.md#req-ops-014-container-binding-and-scaling-from-image) | Container-image and Deploy workflows | Digest, scan, provenance, deployment receipt |
| Production rollback | Operations SDD and Cloudflare version contract | Wrangler version/deployment surfaces | Selected version at 100% plus original failed-flow recovery |
| Enterprise/egress/governed aliases | [REQ-ENTERPRISE-004](../../sdd/spec/models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway), [REQ-ENTERPRISE-016](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress) | Private operations; public behavior remains in Models/Security/Storage SDD | Private promotion/rollback evidence |

---



### REQ-OPS-011 preserved clauses

The authoritative Node source, immutable indices and Linux amd64 manifest boundary are [REQ-OPS-011 AC4](../../sdd/spec/agents.md#req-ops-011-container-base-image-is-debian-bookworm-slim); deployment evidence must cover that boundary plus the existing image build, packaged smoke, CVE scan, provenance and push gates.

### REQ-OPS-054 preserved clauses

The authoritative NAT64 classification and undici decompression floors, override and regeneration constraints are [REQ-OPS-054](../../sdd/spec/operations.md#req-ops-054-committed-npm-runtime-lock-integrity). Root Wrangler 4.175 requires Node.js ≥22.19.0 and Undici 8. Keep `undici@8` separate from `undici@<8` in root overrides: the Vitest plugin’s nested Miniflare still needs 7. Check the nearest installed transport for each consumer, not just the hoisted copy. Workflow Wrangler has its own lock. Verify committed lock integrity and clean packaged-runtime installation separately; static pin agreement is not deployment or alert-clearance evidence.

## Related Documentation
- [CI/CD](ci-cd.md) - GitHub Actions workflows and testing
- [Configuration](configuration.md) - Environment variables and secrets
- [Container](container.md#container-image) - Container image contents
- [Architecture](architecture.md) - System component overview
