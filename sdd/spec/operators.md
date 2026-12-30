<a id="operators"></a>
<a id="operator-registry"></a>
# Operators

<a id="domain-dependencies"></a>
Enterprise-only Operator identity, installation, admission, execution, confinement, persistence, webhook and user-surface contracts. This is the owner of generic runtime requirements; application requirements reside in their operator repositories. Existing authentication, enterprise authorization, session admission/lifecycle, storage, setup and provider routing remain their own authorities: Operator restrictions can narrow but never extend those permissions. Root sessions and existing human/local-review behavior remain unchanged. Required merge-check activation remains out of scope.

**Domain owner:** Backend (Worker), container host and enterprise frontend

Codeflare owns the generic Worker/container platform, compiler, runtime, baked seed, Operator Interface and publication fences. [Conductor requirements](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md) own Review packet, orchestration, result, history/reassessment and publication policy. Conductor also owns operating procedure; its separate guide is not available on `develop`. Dispatcher owns Renovate policy. Generic host-side Pi confinement remains Codeflare-owned. Fixed protected-Action, packet and history adapters still exist here; this documentation split does not move their implementation or security obligations. Managed content belongs to curation; non-default operational values and secrets belong to the private operator library.

Historical evidence is not current-head or deployment acceptance. The normative appendix owns the concrete shared registry contract; its schemas and capability wires are subordinate to the corresponding authorization and lifecycle requirements. Legacy record fragments remain explicit aliases in this canonical owner.

## Human identity, policy and protected authority

<a id="req-operator-001-verified-human-access-claims"></a>
### REQ-OPERATOR-001: Verified human Access claims

**Intent:** The platform can distinguish a verified human Access credential from other supported authentication modes and retain its real expiry without changing existing authentication behavior.

**Applies To:** User

**Acceptance Criteria:**

1. A reusable verifier returns subject, email, issuer, audiences, issued-at and expiry from a signed, valid human Access application token; it returns no raw credential. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (REQ-OPERATOR-001: verified human Access context) -->
2. Missing/empty human subject or email, a non-application token, or service-token provenance is rejected even if the token otherwise passes existing email authentication. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (REQ-OPERATOR-001: verified human Access context) -->
3. Invalid signature, issuer, audience, expiration, issued-at or not-before claims fail closed under the same validation rules as the existing email API. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (REQ-OPERATOR-001: verified human Access context) -->
4. Existing email verification and its callers retain their current accepted claim shape and results; stricter operator eligibility does not narrow ordinary authentication. <!-- @impl: src/lib/jwt.ts::verifyAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (JWT verification / REQ-AUTH-003 (CF Access JWT validation + JWKS caching)) -->

**Constraints:**

- No service/setup/session-token or caller email fallback for human-context execution.
- This verifier does not itself grant enterprise access, resolve buckets, renew tokens or admit an activity.

**Priority:** P0

**Dependencies:** [REQ-AUTH-003](authentication.md#req-auth-003-cf-access-mode-for-all-other-deployments)

**Verification:** Automated: [jwt.test.ts](../../src/__tests__/lib/jwt.test.ts)

**Status:** Implemented

---

<a id="req-operator-003-principal-bound-activity-context"></a>
### REQ-OPERATOR-003: Principal-bound activity context

**Intent:** Each activity retains only its invoking human's verified authority and pinned identities.

**Applies To:** User

**Acceptance Criteria:**

1. Each activity retains only its invoking human's verified authority and pinned operator, artifact and policy identity. <!-- @impl: src/operators/execution-context.ts::createOperatorExecutionContext --> <!-- @test: src/__tests__/operators/execution-context.test.ts (REQ-OPERATOR-003: protected verified execution context) -->
2. Child input cannot select a principal, bucket, policy or credential. <!-- @impl: src/operators/activity.ts::OperatorDispatcherCapability --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: malformed $name is operation-local and permits a corrected authorized source) --> <!-- @impl: src/operators/execution-context.ts::createOperatorExecutionContext --> <!-- @test: src/__tests__/operators/execution-context.test.ts (REQ-OPERATOR-003: protected verified execution context) --> <!-- @test: src/__tests__/operators/execution-context.test.ts (refuses child-supplied %s rather than minting execution authority) -->
3. Reauthentication requires the same human provenance. <!-- @impl: src/operators/execution-context.ts::reauthenticateOperatorExecution --> <!-- @impl: src/operators/activity.ts::reauthenticate --> <!-- @test: src/__tests__/operators/execution-context.test.ts (allows only the same human and issuer to replace authority without changing pinned identities) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (persists protected parent identity without exposing credentials and permits same-owner reauthentication) -->
4. Human-authority expiry blocks new protected work and uploads. <!-- @impl: src/operators/activity.ts::beginDrive --> <!-- @impl: src/operators/activity.ts::authorizeSyncWrite --> <!-- @impl: src/operators/activity.ts::recordSyncUploaded --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003 AC4: shorter reauthentication fences prepared uploads but preserves sealed replies) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (queues authorized intent only when registry artifact and policy identities match) --> <!-- @test: src/__tests__/operators/execution-context.test.ts (REQ-OPERATOR-003: protected verified execution context) -->
5. Public activity projections expose no credential. <!-- @impl: src/operators/execution-context.ts::projectOperatorExecution --> <!-- @test: src/__tests__/operators/execution-context.test.ts (REQ-OPERATOR-003: protected verified execution context) -->

**Constraints:** Child code receives no raw human credential.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-011](#req-operator-011-serialized-operator-admission)

**Verification:** Automated: [execution-context.test.ts](../../src/__tests__/operators/execution-context.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts)

**Status:** Implemented

---

<a id="req-operator-014-restrictive-operator-policy"></a>
### REQ-OPERATOR-014: Restrictive operator policy

**Intent:** Registered policy narrows operator capabilities and remains pinned for admitted activity.

**Applies To:** Admin

**Acceptance Criteria:**

1. Version-1 policy explicitly limits network hosts, GitHub repositories and methods, owner-relative storage prefixes, inference sources and managed route/reasoning choices; omitted source approval remains managed-only. <!-- @impl: src/operators/policy.ts::parseOperatorPolicy --> <!-- @test: src/__tests__/operators/policy.test.ts (REQ-OPERATOR-014: bounded restrictive registration policy) --> <!-- @test: src/__tests__/operators/policy.test.ts (REQ-OPERATOR-014: explicit native source restriction) -->
2. Empty network, repository, storage and route approval lists deny access. An empty reasoning approval list denies explicit grades but still permits a null provider-default selection. <!-- @impl: src/operators/policy.ts::parseOperatorPolicy --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorNetwork --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorGithub --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorStorage --> <!-- @impl: src/operators/inference-selection.ts::resolveOperatorInference --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-014: empty %s approval denies an otherwise eligible explicit inference selection) --> <!-- @test: src/__tests__/operators/interception-policy.test.ts (treats empty lists as deny-all without implicit defaults) --> <!-- @test: src/__tests__/operators/policy.test.ts (REQ-OPERATOR-014: bounded restrictive registration policy) -->
3. Policy cannot select a principal or bucket. <!-- @impl: src/operators/policy.ts::parseOperatorPolicy --> <!-- @test: src/__tests__/operators/policy.test.ts (REQ-OPERATOR-014: bounded restrictive registration policy) -->
4. Unknown, unsafe, duplicate, oversized or internally inconsistent policy input is rejected. <!-- @impl: src/operators/policy.ts::parseOperatorPolicy --> <!-- @test: src/__tests__/operators/policy.test.ts (REQ-OPERATOR-014: bounded restrictive registration policy) -->
5. Policy replacement rejects stale revisions and disables new admission. <!-- @impl: src/operators/registry.ts::setPolicy --> <!-- @test: src/__tests__/operators/registry-policy.test.ts (REQ-OPERATOR-014: restrictive policy snapshots and safe listing) -->
6. Admitted receipts retain their pinned policy after policy replacement. <!-- @impl: src/operators/registry.ts::setPolicy --> <!-- @test: src/__tests__/operators/registry-policy.test.ts (REQ-OPERATOR-014: restrictive policy snapshots and safe listing) -->

**Constraints:** Policy can narrow but cannot grant authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration)

**Verification:** Automated: [policy.test.ts](../../src/__tests__/operators/policy.test.ts), [inference-selection.test.ts](../../src/__tests__/operators/inference-selection.test.ts), [interception-policy.test.ts](../../src/__tests__/operators/interception-policy.test.ts), [registry-policy.test.ts](../../src/__tests__/operators/registry-policy.test.ts)

**Status:** Implemented

---

<a id="req-operator-004-shared-restrictive-interception"></a>
### REQ-OPERATOR-004: Shared restrictive interception

**Intent:** Direct calls and owned sessions share operator-policy restrictions while retaining their distinct human-authorization checks.

**Applies To:** User

**Acceptance Criteria:**

1. Direct capabilities intersect current human authority with admitted operator restrictions. Restored ordinary network and GitHub transports enforce admitted policy before credentials or forwarding, but do not independently revalidate current human authority. <!-- @impl: src/operators/interception-policy.ts::decideOperatorNetwork --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorGithub --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorStorage --> <!-- @test: src/__tests__/operators/interception-policy.test.ts (REQ-OPERATOR-004: shared operator restriction decisions) -->
2. Specialized-service denial cannot be bypassed through generic egress. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-OPERATOR-004: GitHub restrictions before credentials) -->
3. Network permission never grants the Browser administrator credential. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-OPERATOR-004: denies the specialized admin Browser credential to operator sessions before forwarding) -->
4. Network, GitHub and owner-relative storage decisions are shared across transports. <!-- @impl: src/operators/interception-policy.ts::decideOperatorNetwork --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorGithub --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorStorage --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-OPERATOR-004: operator restrictions precede egress and R2 credentials) -->
5. Restricted interception is mandatory regardless of ordinary human strict-egress preferences. <!-- @impl: src/container/container-interception.ts::resolveStrictEgress --> <!-- @test: src/__tests__/container/operator-env.test.ts (operator container environment) -->
6. Approved inference, platform and storage access remains distinct from general Internet permission; native model traffic requires current parent-bound source, model and destination authority. <!-- @impl: src/operators/interception-policy.ts::decideOperatorNetwork --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorGithub --> <!-- @impl: src/operators/interception-policy.ts::decideOperatorStorage --> <!-- @impl: src/container/container-interception.ts::getNativeOperatorPiSession --> <!-- @test: src/__tests__/operators/interception-policy.test.ts (REQ-OPERATOR-004: shared operator restriction decisions) -->
7. Existing SWG transport remains intact. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-OPERATOR-004: operator restrictions precede egress and R2 credentials) -->

**Notes:** Deployed direct and owned-session egress acceptance remains unverified; implementation tests do not establish that operational outcome ([verification boundaries](../../documentation/lanes/operators.md#verification-boundaries)).

**Constraints:**

- Operator policy narrows admitted transport permissions; human-authority revalidation is transport-specific.
- Specialized service credentials never enter child-controlled state.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-014](#req-operator-014-restrictive-operator-policy)

**Verification:** Automated: [interception-policy.test.ts](../../src/__tests__/operators/interception-policy.test.ts), [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [github-interceptor.test.ts](../../src/__tests__/github-interceptor.test.ts), [cloudflare-browser-interceptor.test.ts](../../src/__tests__/cloudflare-browser-interceptor.test.ts), [operator-env.test.ts](../../src/__tests__/container/operator-env.test.ts)

**Status:** Implemented

---

<a id="req-operator-007-operator-aware-inference-selection"></a>
### REQ-OPERATOR-007: Operator-aware inference selection

**Intent:** Operator defaults and restrictions reuse current provider eligibility rather than grant new inference access.

**Applies To:** User

**Acceptance Criteria:**

1. Managed selection intersects registered allowed routes with the current verified eligible catalog, applying valid trusted selection before registered defaults; human defaults require explicit inheritance, and provider-default remains distinct from Off. <!-- @impl: src/operators/inference-selection.ts::resolveOperatorInference --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-007: operator inference intersection) -->
2. Unsupported or unauthorized source/route/model/reasoning selection fails without substitution or clamping, including unsupported Off; child payload and lane/resource settings cannot override trusted selection. <!-- @impl: host/src/operator-inference.ts::ownerInference --> <!-- @test: host/__tests__/operator-inference-raw.test.js (REQ-OPERATOR-007: unsupported saved ${kind} retains raw selection evidence but remains 409 without substitution) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/047/048: profile HTTP $status ($body) fences before SDK admission as $code) --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (refuses an explicit conflicting $name without admission, substitution or saved-profile writes) --> <!-- @impl: src/operators/inference-selection.ts::resolveOperatorInference --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-007: operator inference intersection) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/047: unsupported native recovery protocol refuses without managed substitution) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007: profile discovery refuses %s without fallback or changes to admitted work) -->
3. Supported Direct/Pi paths enforce admitted route/model and trusted attribution. Managed chat completions rewrite reasoning, managed Responses rewrites only the model, and the native factory enforces reasoning separately. <!-- @impl: src/llm-interceptor.ts::LlmInterceptor --> <!-- @impl: src/container/container-interception.ts::llm --> <!-- @impl: src/container/container-interception.ts::getNativeOperatorPiSession --> <!-- @impl: host/src/operator-pi-sdk.ts::createProvisionedOperatorPiFactory --> <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-OPERATOR-007: enforces parent-trusted route/reasoning over child payload and stamps trusted attribution) --> <!-- @test: host/__tests__/operator-pi-isolated-runner.test.js (REQ-OPERATOR-007/021/047: native root and actual approved children send the admitted Codex model at Low despite High options) -->
4. Native selection inherits the execution owner’s saved logical provider/model and SDK-supported authentication, subject to existing approvals and personal-provider permission. <!-- @impl: src/operators/dispatcher-sdk-services.ts::readDispatcherSdkConfiguration --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/048: saved native configuration completes within the unchanged 30s budget and original deadline under finite authorization latency) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: strict Native SDK forwards $destination endpoints (logging: $loggingEnabled, default: $nativeProviderDefault)) --> <!-- @test: host/__tests__/operator-inference.test.js (REQ-OPERATOR-007: AC4/5 profile discovers saved asynchronous custom selection using public SDK services without model spend) --> <!-- @test: host/__tests__/operator-inference.test.js (REQ-OPERATOR-007: AC4/5 virtual logical profile remains pinned while public SDK routes each request to its physical model) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile -->
5. Admission pins the configured Pi selection’s nonsecret logical identity; existing non-Dispatcher Pi execution resolves any configured dynamic target and authentication without changing that admitted identity or renewing authority. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/048: successful JSON profile admission retains selection digest and deployment pins across reconstruction) --> <!-- @impl: host/src/operator-inference.ts::ownerInference --> <!-- @impl: src/operators/inference-selection.ts::parseNativeOperatorInference --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-007: parent-prepared native inference narrowing) -->
6. Normal Dispatcher Native reasoning follows owner R2 exact-model → global → provider-default null independently of Gateway reasoning configuration. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @impl: src/operators/operator-runtime-capability.ts::prepareDispatcherNative --> <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (inherits exact-model R2 Off instead of global High or legacy installation Low without changing saved preferences) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: normal Native admits saved R2 %s independently of Gateway Low) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: normal Native retains $scope $check authorization) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/048: generic Dispatcher bootstrap denies saved High despite approved legacy installation Low) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (shows effective native reasoning origin $source without changing admitted inference identity) -->
7. Conductor reasoning follows installation override → saved model → saved global → Medium. <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-007/047: Conductor reads only the owner fixed Pi keys and prepares native Low) --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (admits matching saved OpenAI/model at installation Low without changing saved global/model High) --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (refuses an explicit conflicting $name without admission, substitution or saved-profile writes) -->

**Notes:** Native and Gateway inference scope is documented in [Verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Native Responses requires the provider/model-specific SDK wire mapping for the supported, admitted reasoning level. <!-- @impl: src/operators/native-pi-profile.ts::validateNativePiEgress --> <!-- @test: src/__tests__/personal-pi-interception.test.ts (REQ-OPERATOR-007: native Responses accepts only the admitted provider-specific Astra effort) -->
- Legacy Dispatcher installation reasoning overrides are inert for new admissions and never grant approval.
- Existing non-Dispatcher Pi and Conductor behavior is unchanged.
- For existing non-Dispatcher Pi execution, no application allowlist, built-in-only lookup or provider-family substitution narrows the configured runtime.
- Source approval neither authorizes another owner/installation nor relaxes Conductor’s restricted factory.
- Native-disabled Dispatcher uses its installation-selected Gateway route/reasoning pair without user-default inheritance, Pi configuration or a user session, subject to every policy without substitution. <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: Dispatcher installation Gateway selection) -->
- Managed normal hosting keeps verified route eligibility and provider-default reasoning distinct from Off; non-inference jobs require no SDK profile. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/048: normal managed lifecycle retains verified routes without personal/native approvals) --> <!-- @test: host/__tests__/operator-inference.test.js (REQ-OPERATOR-007: managed provider-default remains null and is not forced to Off) -->
- Child input cannot override trusted routing or attribution. The native SDK factory and managed chat enforce trusted reasoning; managed Responses does not rewrite reasoning.
- Parent egress retains authority, model, destination, deadline and budget checks, without universal provider-specific reasoning HTTP validation.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception), [REQ-OPERATOR-100](#req-operator-100-owner-credential-renewal-boundary)

**Verification:** Automated: [inference-selection.test.ts](../../src/__tests__/operators/inference-selection.test.ts), [operator-inference-raw.test.js](../../host/__tests__/operator-inference-raw.test.js), [conductor-production-inference.test.ts](../../src/__tests__/operators/conductor-production-inference.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [generic-profile-admission.test.ts](../../src/__tests__/operators/generic-profile-admission.test.ts), [operator-inference.test.js](../../host/__tests__/operator-inference.test.js), [operator-pi-isolated-runner.test.js](../../host/__tests__/operator-pi-isolated-runner.test.js), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-100: Owner credential renewal boundary

**Intent:** Dispatcher obtains owner-bound SDK request authentication without exposing or overwriting credential authority.

**Applies To:** User

**Acceptance Criteria:**

1. Dispatcher uses the owner’s saved provider/model and selected credential, with SDK-owned OAuth resolution/renewal and only derived authentication crossing the private boundary. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-007: ordinary Wrangler bundle OAuth delivery) -->
2. Renewal serializes per provider, rereads after gaining exclusive access, and saves complete credentials only if the whole file is unchanged, preserving unrelated entries. On conflict it neither retries refresh nor returns superseded authentication. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (successive credential requests cross SDK freshness and persist the full renewed credential (SSE: %s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (concurrent renewal reads again under metadata serialization and shares one rotation) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (concurrent %s wins CAS without refresh retry or superseded auth) -->

**Notes:** Hosted Native/Gateway qualification remains unverified; prior deployment or Host-dependent coverage does not establish it ([verification boundaries](../../documentation/lanes/operators.md#verification-boundaries)). Configured-service mechanics are documented at [trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting).

**Constraints:**

- Dispatcher excludes coding-agent runtime, extensions, `models.json`, commands and App credential mutation; public SDK resolution alone maintains the selected owner OAuth credential ([boundary](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary)).
- Current owner/selection, execution/generation, original deadline and encryption state fence credential writes/returns; AD91 checks are not migration exclusion and started refresh grants no late authority ([qualification](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary)). <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (%s OAuth resolves within the existing 30s credential budget under authority and R2 latency) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (revocation during OAuth refresh under boundary latency releases no auth or persisted rotation) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (revocation after R2 headers but before body completion releases no credentials) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (concurrent whole-file CAS under boundary latency preserves the winning credential file and releases no auth) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (%s fence during started SDK refresh grants no late write or auth) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (%s changes during SDK refresh fence persistence and return) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (caller cancellation cannot authorize persistence when a started SDK exchange finishes late) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception)

**Verification:** Automated: [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts)

**Status:** Implemented

---

<a id="req-operator-019-automatic-human-access-jwt-stamping"></a>
### REQ-OPERATOR-019: Automatic human Access JWT stamping

**Intent:** Authorized outbound requests can receive a verified human assertion without changing service authentication.

**Applies To:** User

**Acceptance Criteria:**

1. Every redirect destination is independently authorized without automatic redirect following. <!-- @impl: src/operators/jwt-stamping.ts::prepareJwtStampedRequest --> <!-- @test: src/__tests__/operators/jwt-stamping.test.ts (REQ-OPERATOR-019: automatic human Access JWT stamping) --> <!-- @test: src/__tests__/operators/jwt-stamping.test.ts (reauthorizes an explicit redirect next hop before stamping or refusing transport) -->
2. Stamping removes caller assertions while preserving specialized Authorization. <!-- @impl: src/operators/jwt-stamping.ts::prepareJwtStampedRequest --> <!-- @test: src/__tests__/github-interceptor.test.ts (stamps verified Access after repository authorization while preserving the GitHub credential) -->
3. Generic egress stamps only after its existing authorization decision. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-OPERATOR-019: verified Access stamping in generic egress) --> <!-- @test: src/__tests__/operators/jwt-stamping.test.ts (reauthorizes an explicit redirect next hop before stamping or refusing transport) -->
4. GitHub, AI Gateway and Browser transports stamp only after their existing authorization decisions. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @impl: src/llm-interceptor.ts::LlmInterceptor --> <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/github-interceptor.test.ts (stamps verified Access after repository authorization while preserving the GitHub credential) --> <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-OPERATOR-004: stamps the verified assertion on the actual Gateway recipient without replacing gateway auth) --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-OPERATOR-004: stamps verified Access while preserving the Browser credential) -->
5. Explicit endpoint authentication remains independent of automatic stamping. <!-- @impl: src/operators/jwt-stamping.ts::prepareJwtStampedRequest --> <!-- @test: src/__tests__/operators/jwt-stamping.test.ts (REQ-OPERATOR-019: automatic human Access JWT stamping) -->

**Notes:** Deployed relying-party acceptance remains unverified; transport coverage and live acceptance are distinct in [Verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:** Stamping never authorizes egress or renews authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception), [REQ-OPERATOR-028](#req-operator-028-access-jwt-stamping-configuration)

**Verification:** Automated: [jwt-stamping.test.ts](../../src/__tests__/operators/jwt-stamping.test.ts), [github-interceptor.test.ts](../../src/__tests__/github-interceptor.test.ts), [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [llm-interceptor.test.ts](../../src/__tests__/llm-interceptor.test.ts), [cloudflare-browser-interceptor.test.ts](../../src/__tests__/cloudflare-browser-interceptor.test.ts)

**Status:** Implemented

---

<a id="req-operator-028-access-jwt-stamping-configuration"></a>
### REQ-OPERATOR-028: Access JWT stamping configuration

**Intent:** Administrators explicitly choose which HTTPS destinations may receive automatic human Access assertions.

**Applies To:** Admin

**Acceptance Criteria:**

1. Automatic HTTPS Access stamping defaults Off. <!-- @impl: src/lib/admin-configuration.ts::readCurrentConfigurationValues --> <!-- @impl: src/container/container-interception.ts::jwtProps --> <!-- @test: src/__tests__/operators/jwt-stamping.test.ts (REQ-OPERATOR-019: automatic human Access JWT stamping) -->
2. Configuration accepts exact hosts and subdomain-only wildcards. <!-- @impl: src/operators/jwt-stamping.ts::parseJwtStampingPolicy --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (previews, applies and reloads automatic JWT stamping without mutating during preview) -->
3. All-destination mode requires explicit disclosure confirmation. <!-- @impl: src/lib/admin-configuration.ts::buildConfigurationPreview --> <!-- @impl: src/routes/admin/configuration-runs.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (rejects unsafe stamping destinations and requires the All disclosure warning confirmation) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-OPERATOR-028: renders Off/list/All stamping controls and serializes canonical destination lines) -->

**Constraints:** Configuration grants neither egress nor renewable identity.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization)

**Verification:** Automated: [jwt-stamping.test.ts](../../src/__tests__/operators/jwt-stamping.test.ts), [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts), [EnvironmentAreaFields.test.tsx](../../web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx)

**Status:** Implemented

---

## Distribution, immutable packages and registry administration

<a id="req-operator-002-enterprise-distribution-registration"></a>
### REQ-OPERATOR-002: Enterprise distribution registration

**Intent:** Historical default-entrypoint distribution records remain protected internally; the test registration interface is retired in favor of installed releases.

**Applies To:** Admin

**Acceptance Criteria:**

1. Existing default-entrypoint distribution state retains lexical HTTPS endpoint validation and protected connection-secret invariants; DNS label syntax is not fully validated. <!-- @impl: src/operators/registry.ts::setDistribution --> <!-- @impl: src/operators/protected-secrets.ts::sealOperatorSecret --> <!-- @impl: src/operators/protected-secrets.ts::openOperatorSecret --> <!-- @test: src/__tests__/operators/registry-distribution.test.ts (REQ-OPERATOR-002: protected distribution registration) -->
2. The legacy registration and discovery HTTP paths are unavailable even in Enterprise mode; new registrations use the managed release catalog. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (returns 404 for the retired legacy operator administration) -->
3. Existing internal approval still requires an explicit artifact digest and does not enable the record. <!-- @impl: src/operators/registry.ts::approve --> <!-- @test: src/__tests__/operators/registry-manifest.test.ts (REQ-OPERATOR-011: approved manifest snapshots) -->
4. Administrators enable an approved operator through a separate mutation. <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-011: SQLite registration and admission ordering) -->
5. Distribution-credential replacement rejects stale revisions, disables the registration and clears approval without changing admitted receipts. <!-- @impl: src/operators/registry.ts::setDistribution --> <!-- @test: src/__tests__/operators/registry-distribution.test.ts (REQ-OPERATOR-002: protected distribution registration) -->
6. Invalid distribution input or secret-encryption failure leaves registration state unchanged. <!-- @impl: src/operators/protected-secrets.ts::sealOperatorSecret --> <!-- @test: src/__tests__/operators/protected-secrets.test.ts (REQ-OPERATOR-002: fail-closed protected secrets) -->
7. Ordinary registration readback exposes no secret material. <!-- @impl: src/operators/protected-secrets.ts::openOperatorSecret --> <!-- @test: src/__tests__/operators/registry-distribution.test.ts (REQ-OPERATOR-002: protected distribution registration) -->

**Constraints:**

- Registration never grants human eligibility or execution authority.
- Secrets remain parent-readable only in protected form.
- Ordinary projections are secret-free.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-001](#req-operator-001-verified-human-access-claims)

**Verification:** Automated: [registry-distribution.test.ts](../../src/__tests__/operators/registry-distribution.test.ts), [index.test.ts](../../src/__tests__/index.test.ts), [registry-manifest.test.ts](../../src/__tests__/operators/registry-manifest.test.ts), [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts), [protected-secrets.test.ts](../../src/__tests__/operators/protected-secrets.test.ts)

**Status:** Implemented

---

<a id="req-operator-010-bounded-operator-discovery-document"></a>
### REQ-OPERATOR-010: Bounded operator discovery document

**Intent:** Administrators discover one versioned operator manifest without executing its content or accepting caller-selected authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. A discovery document is at most 64 KiB and declares version-1 schema/interface, stable identity, descriptive metadata, core/intent versions, bounded input metadata, supported capabilities and artifact path/digest. <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-010: operator discovery boundary) -->
2. Unknown versions or capabilities, duplicate capabilities, malformed fields, missing fields and caller identity or binding fields are rejected. <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-010: operator discovery boundary) -->
3. A distribution endpoint is a credential-free, fragment-free HTTPS URL with a non-IP hostname. Lexical validation does not fully validate DNS label syntax. <!-- @impl: src/operators/distribution.ts::validateOperatorEndpoint --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-010: operator discovery boundary) -->
4. Artifact paths are canonical origin-relative paths without query, fragment, encoded ambiguity, traversal or backslash, and cannot leave the registered origin. <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-010: operator discovery boundary) -->
5. Manifest parsing returns validated data without granting network, Access or execution authority. <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-010: operator discovery boundary) -->
6. Invalid, oversized or incompatible manifests return typed safe errors without source bytes or credentials. <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-010: operator discovery boundary) -->

**Constraints:** Discovery validation does not establish invoking-user eligibility or execute an operator.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-001](#req-operator-001-verified-human-access-claims), [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration), [REQ-OPERATOR-034](#req-operator-034-authenticated-discovery-transport)

**Verification:** Automated: [distribution.test.ts](../../src/__tests__/operators/distribution.test.ts)

**Status:** Implemented

---

<a id="req-operator-030-immutable-approved-bundle-validation"></a>
### REQ-OPERATOR-030: Immutable approved bundle validation

**Intent:** User execution accepts only the approved bounded Worker bundle without inheriting parent authority.

**Applies To:** User

**Acceptance Criteria:**

1. Bundle validation accepts at most 8 MiB whose exact bytes match the approved SHA-256. <!-- @impl: src/operators/distribution.ts::parseOperatorBundle --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-030: approved bundle boundary) -->
2. Version-1 bundles declare a main module, fixed supported compatibility settings and at most 128 JavaScript or text modules. <!-- @impl: src/operators/distribution.ts::parseOperatorBundle --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-030: approved bundle boundary) -->
3. Bundles require a declared JavaScript main module and canonical relative module names. <!-- @impl: src/operators/distribution.ts::parseOperatorBundle --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-030: approved bundle boundary) -->
4. Undeclared loader options, environment, bindings, script execution and inherited global outbound are rejected. <!-- @impl: src/operators/distribution.ts::parseOperatorBundle --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-030: approved bundle boundary) -->
5. The platform owns every capability and outbound configuration. <!-- @impl: src/operators/loader.ts::loadOperatorWorker --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-015: Worker Loader runtime boundary) -->
6. Bundle parsing validates data without evaluating module source. <!-- @impl: src/operators/distribution.ts::parseOperatorBundle --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-030: approved bundle boundary) -->
7. Invalid, oversized or incompatible bundles return typed safe errors without source bytes or credentials. <!-- @impl: src/operators/distribution.ts::parseOperatorBundle --> <!-- @test: src/__tests__/operators/distribution.test.ts (REQ-OPERATOR-030: approved bundle boundary) --> <!-- @test: src/__tests__/operators/distribution.test.ts (refuses invalid approved bundle shapes without returning source or credential sentinels) -->

**Constraints:**

- Version 1 uses the platform's current Worker compatibility date and `nodejs_compat`.
- Static intent resources may be text modules.
- Normal-hosted Dispatcher metadata is discriminated from historical dynamic bundles.
- Deployment metadata declares only the generated main module, SDK Durable Object binding/class and required SQLite migration.
- Platform deployment owns accounts, connection secrets and protected services; packages supply no authority.
- Existing byte, module, digest and compatibility bounds remain mandatory.
- Validation does not execute the operator.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-010](#req-operator-010-bounded-operator-discovery-document)

**Verification:** Automated: [distribution.test.ts](../../src/__tests__/operators/distribution.test.ts), [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts), [operator-package-compiler.test.ts](../../src/__tests__/operators/operator-package-compiler.test.ts)

**Status:** Implemented

---

<a id="req-operator-034-authenticated-discovery-transport"></a>
### REQ-OPERATOR-034: Authenticated discovery transport

**Intent:** Administrators fetch discovery metadata through one bounded, independently authenticated transport.

**Applies To:** Admin

**Acceptance Criteria:**

1. Discovery sends the verified unexpired human assertion and separate connection secret in their designated headers. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorManifest --> <!-- @test: src/__tests__/operators/distribution-client.test.ts (REQ-OPERATOR-034: authenticated bounded discovery transport) -->
2. A lexically validated endpoint and both independent credentials are required before I/O; the connection secret cannot replace human eligibility. Endpoint checks do not fully validate DNS labels. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorManifest --> <!-- @test: src/__tests__/operators/distribution-client.test.ts (REQ-OPERATOR-034: authenticated bounded discovery transport) -->
3. Discovery uses manual redirects and accepts only HTTP 200 JSON. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorManifest --> <!-- @test: src/__tests__/operators/distribution-client.test.ts (REQ-OPERATOR-034: authenticated bounded discovery transport) -->
4. Discovery enforces the 64 KiB limit while streaming. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorManifest --> <!-- @test: src/__tests__/operators/distribution-client.test.ts (REQ-OPERATOR-034: authenticated bounded discovery transport) -->
5. The request deadline is at most 15 seconds and never exceeds human authority. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorManifest --> <!-- @test: src/__tests__/operators/distribution-client.test.ts (REQ-OPERATOR-034: authenticated bounded discovery transport) -->
6. Rejected bodies are cancelled and authority is rechecked after reading. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorManifest --> <!-- @test: src/__tests__/operators/distribution-client.test.ts (REQ-OPERATOR-034: authenticated bounded discovery transport) -->
7. Transport failures return safe errors without credential or network diagnostics. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorManifest --> <!-- @test: src/__tests__/operators/distribution-client.test.ts (REQ-OPERATOR-034: authenticated bounded discovery transport) -->

**Constraints:** Discovery transport grants no execution authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-001](#req-operator-001-verified-human-access-claims), [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration)

**Verification:** Automated: [distribution-client.test.ts](../../src/__tests__/operators/distribution-client.test.ts)

**Status:** Implemented

---

<a id="req-operator-035-approved-artifact-transport"></a>
### REQ-OPERATOR-035: Approved artifact transport

**Intent:** User execution downloads only the approved artifact through the authenticated bounded transport.

**Applies To:** User

**Acceptance Criteria:**

1. Artifact download uses the same explicit human and connection authentication as discovery. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorBundle --> <!-- @test: src/__tests__/operators/artifact-download.test.ts (REQ-OPERATOR-035: authenticated approved artifact download) -->
2. Artifact download shares discovery's bounded transport deadline. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorBundle --> <!-- @test: src/__tests__/operators/artifact-download.test.ts (REQ-OPERATOR-035: authenticated approved artifact download) -->
3. Artifact download enforces an 8 MiB streaming limit. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorBundle --> <!-- @test: src/__tests__/operators/artifact-download.test.ts (REQ-OPERATOR-035: authenticated approved artifact download) -->
4. Exact received bytes must match the pinned approved digest before module data is returned. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorBundle --> <!-- @test: src/__tests__/operators/artifact-download.test.ts (REQ-OPERATOR-035: authenticated approved artifact download) -->
5. The derived artifact URL matches the approved canonical path and registered origin before credentials are sent. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorBundle --> <!-- @test: src/__tests__/operators/artifact-download.test.ts (REQ-OPERATOR-035: authenticated approved artifact download) -->
6. Redirect responses, login responses and expired authority are rejected. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorBundle --> <!-- @test: src/__tests__/operators/artifact-download.test.ts (REQ-OPERATOR-035: authenticated approved artifact download) -->
7. A newly discovered digest never replaces the approved digest. <!-- @impl: src/operators/distribution-client.ts::fetchOperatorBundle --> <!-- @test: src/__tests__/operators/artifact-download.test.ts (REQ-OPERATOR-035: authenticated approved artifact download) -->

**Constraints:** Download does not establish eligibility or execute module source.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation), [REQ-OPERATOR-034](#req-operator-034-authenticated-discovery-transport)

**Verification:** Automated: [artifact-download.test.ts](../../src/__tests__/operators/artifact-download.test.ts)

**Status:** Implemented

---

<a id="req-operator-013-enterprise-operator-administration-authorization"></a>
### REQ-OPERATOR-013: Enterprise operator administration authorization

**Intent:** Only the Enterprise managed release catalog can mutate operator installations; the old test registration HTTP surface is gone.

**Applies To:** Admin

**Acceptance Criteria:**

1. The legacy operator administration HTTP route, including nested mutations, returns 404 even in Enterprise mode. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (returns 404 for the retired legacy operator administration) -->
2. Managed operator mutations require a verified current human and delegated management authorization. <!-- @impl: src/routes/operator-management.ts::managementContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
3. Service or mixed-principal authentication cannot grant managed operator administration. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
4. Failed release discovery does not admit a release or enable an installation. <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
5. Managed mutations reject stale revisions without replaying mutations. <!-- @impl: src/operators/registry.ts::promoteManagementInstallation --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) -->
6. Identity collisions cannot silently replace another managed operator. <!-- @impl: src/operators/registry.ts::registerManagement --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043) -->
7. Retiring the test route leaves the ordinary API and installed management routes available. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (Edge-level setup redirect) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->

**Constraints:** Administration grants neither user eligibility nor execution authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-001](#req-operator-001-verified-human-access-claims), [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration)

**Verification:** Automated: [index.test.ts](../../src/__tests__/index.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [github-release-source.test.ts](../../src/__tests__/operators/github-release-source.test.ts), [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts)

**Status:** Implemented

---

<a id="req-operator-032-secret-safe-administration-readback"></a>
### REQ-OPERATOR-032: Secret-safe administration readback

**Intent:** Managed operator readback cannot recover stored acquisition secrets or perform side effects; the old key-rotation test UI is retired.

**Applies To:** Admin

**Acceptance Criteria:**

1. Managed release and installation readback project safe public metadata, not stored credentials. <!-- @impl: src/operators/registry.ts::managementProjection --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043) -->
2. The retired legacy HTTP endpoint cannot list connection secrets or rotate webhook keys. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (returns 404 for the retired legacy operator administration) -->
3. The new management UI does not display acquisition credentials when listing operators. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (REQ-OPERATOR-049) -->
4. Existing internal default-entrypoint detail reads do not discover or decrypt secrets. <!-- @impl: src/operators/registry.ts::getAdminDetail --> <!-- @test: src/__tests__/operators/registry-distribution.test.ts (REQ-OPERATOR-002) -->

**Constraints:** Readback never returns plaintext or ciphertext secrets.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-012](#req-operator-012-protected-operator-webhook-keys), [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization)

**Verification:** Automated: [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [index.test.ts](../../src/__tests__/index.test.ts), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [registry-distribution.test.ts](../../src/__tests__/operators/registry-distribution.test.ts)

**Status:** Implemented

---

<a id="req-operator-043-catalog-and-installations"></a>
### REQ-OPERATOR-043: Catalog and installations

**Intent:** Authorized users can discover only accessible operators and independently configured installations.

**Applies To:** User

**Acceptance Criteria:**

1. Operators, immutable releases and named installations have separate stable identities; registration collisions refuse without replacing existing catalog, credentials or ACLs. <!-- @impl: src/operators/registry.ts::registerManagement --> <!-- @impl: src/operators/registry.ts::replaceManagementReleases --> <!-- @impl: src/operators/registry.ts::createManagementInstallation --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043 AC6: a forced registration collision preserves the original catalog, credential and ACLs) -->
2. Catalog search and cursor pages are authorization-filtered before return, with a default page size of 50 and maximum of 100. <!-- @impl: src/routes/operator-management.ts::query --> <!-- @impl: src/operators/registry.ts::listManagementOperators --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (enumerates populated operator catalog pages without skipping, duplicating or exposing hidden records) -->
3. A release or configuration change in one installation does not change another installation. <!-- @impl: src/operators/registry.ts::promoteManagementInstallation --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043) -->

**Constraints:**

- Catalog and installation projections contain no stored source credential or hidden unauthorized count.
- Shared operator-policy changes are not installation-local configuration changes.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation)

**Verification:** Automated: [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts)

**Status:** Implemented

---

<a id="req-operator-044-github-immutable-package-acquisition"></a>
### REQ-OPERATOR-044: GitHub immutable package acquisition

**Intent:** Codeflare installs only exact approved GitHub release assets.

**Applies To:** User

**Acceptance Criteria:**

1. Registration resolves a canonical GitHub repository identity and protects its acquisition-only PAT. <!-- @impl: src/operators/github-release-management.ts::registerGithubOperator --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
2. Promotion accepts bounded immutable assets only with matching repository, approved workflow provenance and digest. <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @impl: src/operators/github-release-management.ts::refreshGithubReleases --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
3. Unsafe URLs, redirects, unavailable bytes and provenance, digest or schema mismatches deny acquisition without exposing credentials or enabling releases. <!-- @impl: src/operators/github-release-management.ts::githubBytes --> <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
4. Discovery retains the verified GitHub release tag and publication time for display. Re-discovery may enrich missing legacy display metadata only after comparing the immutable release identity; installed pins and enablement remain unchanged. <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @impl: src/operators/registry.ts::replaceManagementReleases --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (stores a canonical repository identity) --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (enriches a legacy retained release) -->

**Notes:** Evidence history and acceptance limitations remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details). Live installation remains unverified; existing CDN cases cover exercised allowlist outcomes, not an exhaustive artifact-only redirect matrix.

**Constraints:**

- Source credentials remain write-only; packages cannot grant capabilities.
- Normal deployment binds exact acquired modules, Worker version, source, compiler, SDK inputs and asset digests to the installed release before admission.
- Publication, acquisition, connection configuration, enablement and active deployment verification remain separate gates.
- Historical dynamic bundles are never relabelled as normal deployments.

- Release assets use the existing exact GitHub CDN allowlist; only authenticated API Actions artifact ZIP endpoints additionally accept the existing Azure blob-account host family (`[a-z0-9]{3,24}.blob.core.windows.net`).
- At most one uncredentialed HTTPS redirect is allowed; nondefault ports, userinfo, fragments, lookalikes and onward redirects remain denied.
- Artifact identity, deadline, bounded bytes and release/build digest equality remain mandatory; this clarification authorizes no additional origin.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation), [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations)

**Verification:** Automated: [github-release-source.test.ts](../../src/__tests__/operators/github-release-source.test.ts), [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-220: Deterministic operator package compilation

**Intent:** Package authors can build matching discovery and bundle artifacts without granting package-supplied authority.

**Applies To:** User

**Acceptance Criteria:**

1. The shared package compiler deterministically emits the approved bundle schema, exact resource digests and sizes, and a matching discovery manifest. <!-- @impl: scripts/operator-package/compiler.mjs::compileOperatorPackage --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (deterministically emits the existing standard bundle and exact resource metadata) --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (REQ-OPERATOR-044: emits SDK %s / Agents %s with provenance over exact emitted bytes) -->
2. The package compiler rejects unsafe paths and package-supplied authority rather than inferring policy or bindings. <!-- @impl: scripts/operator-package/compiler.mjs::compileOperatorPackage --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (REQ-OPERATOR-044: denies unsafe paths, invalid resources, and package-supplied authority) -->

**Constraints:** Compilation cannot grant capabilities or replace the separate acquisition and activation gates under [REQ-OPERATOR-044](#req-operator-044-github-immutable-package-acquisition).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation)

**Verification:** Automated: [operator-package-compiler.test.ts](../../src/__tests__/operators/operator-package-compiler.test.ts)

**Status:** Implemented

---

<a id="req-operator-045-delegated-management-and-invocation"></a>
### REQ-OPERATOR-045: Delegated management and invocation

**Intent:** Operator management and invocation have separately enforced access.

**Applies To:** User

**Acceptance Criteria:**

1. Platform-managed users and groups may manage only owned operators within the configured ceiling. <!-- @impl: src/lib/access.ts::canManageOperator --> <!-- @impl: src/operators/registry.ts::withinManagementCeiling --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
2. Invocation is a separate grant; managers do not gain another user's activities and invokers cannot mutate management state. <!-- @impl: src/lib/access.ts::canInvokeOperator --> <!-- @impl: src/operators/registry.ts::getOwnedActivity --> <!-- @impl: src/routes/operator-management.ts::managed --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
3. Live verified identity controls interactive and non-delegated authorization; absent memberships grant no group authority, while malformed identity, revocation, expiry or unavailable verification withholds access. Explicit application-schedule delegation follows [REQ-OPERATOR-061](#req-operator-061-authorized-application-triggers-and-coordination), rather than live Cloudflare session checks. <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @impl: src/operators/registry.ts::activateApplicationSchedule --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (never refreshes original authority through live SSO and stops at the original deadline) --> <!-- @test: src/__tests__/lib/operator-grants.test.ts (captures routing labels separately from stable ACL IDs on the same verified identity) --> <!-- @test: src/__tests__/lib/operator-grants.test.ts (never captures an outage or malformed/foreign identity as verified empty membership) --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045/047: %s withholds source and model work as unavailable, not revocation) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (dependency unavailability consumes only the due tick and reports unconfirmed without inventing a retry) --> <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: distinguishes missing credential/configuration, invalid JWT and mismatched verified principal without revealing them) --> <!-- @impl: src/lib/access.ts::resolveOperatorGroupIdentity --> <!-- @impl: src/lib/access.ts::operatorAccessSessionCurrent --> <!-- @impl: src/routes/operator-management.ts::managementContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045/047: current Access identity gates Dispatcher GET source receipts) -->
4. Identity choices contain configured users and currently verified issuer-bound groups, not unresolved labels or a full directory for non-admin managers. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/operator-access.test.ts (projects only verified configured identity options and authorized limits to eligible managers, not Access credentials) -->
5. Grant edits retain saved identities absent from current choices until deliberately removed. Unavailable choices disable saves; an explicit stale-state refresh reloads choices. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (keeps saved identities absent from this session’s choices through unrelated grant edits and allows deliberate removal) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (disables permission saves when identity choices are unavailable) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (reloads configured identity choices during explicit stale-state reconciliation) -->
6. Scoped capability and Dispatcher budget edits require an exact revision; invalid values deny rather than clamp. Environment capability/source ceilings remain mandatory. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (edits operator capabilities within Environment limits and disables current runs without changing pins or installation restrictions) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator inference bytes with revision fencing and unchanged installation policy) --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045: operator inference maximum persists independently of installation source bytes) -->
7. A read-only invocation preview exposes only an authorized invoker's pinned package name, version and guided-form eligibility, without management access or Activity preparation. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (previews authorized pinned schema and optional application metadata %j without interpreting business inputs) -->

**Notes:** Evidence history and acceptance limitations remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**

- Public human-context denials remain generic. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: distinguishes missing credential/configuration, invalid JWT and mismatched verified principal without revealing them) -->
- Request bodies cannot grant global eligibility/execution identity.
- Missing memberships cannot authorize group-only grants.
- Bounded group labels preserve matching live human identity. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045/027: valid %s admits explicit email managers and admins without exposing foreign activity) -->
- Labels cannot authorize issuer-bound stable-ID group grants. <!-- @impl: src/lib/access.ts::resolveOperatorGroupIdentity --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045/047: label-only memberships %j preserve email invocation but cannot authorize a group-only source receipt) -->
- Verified platform admins bypass global/Operator management grants for catalog/detail reads. <!-- @impl: src/routes/operator-management.ts::scopedManager --> <!-- @impl: src/operators/registry.ts::listManagementOperators --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: verified admin with %s reads ungranted catalog entries and management details; other managers and invalid admins cannot) -->
- Current Access binds `user_uuid` to verified subject despite extra `id`; legacy `id`-only remains supported. <!-- @impl: src/lib/access.ts::operatorAccessSessionCurrent --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045/027: canonical UUID with %s admits catalog and only the verified owner activity page) -->
- Foreign UUID or email denies catalog and owner-scoped activity access. <!-- @impl: src/lib/access.ts::operatorAccessSessionCurrent --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045/027: foreign %s denies both browser surfaces even for a platform admin) -->
- Human-context diagnostics: closed stage/reason labels, optional numeric HTTP status; exclude credentials/claims/identifiers/bodies/URLs/exception-text. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: denied live identity reports only closed diagnostic outcomes, never credentials or identity data) --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: distinguishes missing credential/configuration, invalid JWT and mismatched verified principal without revealing them) -->
- Authorized non-admin managers have a separate catalog entry, with mobile navigation below the header. <!-- @impl: web-ui/src/App.tsx::App --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (uses Enterprise Administration navigation for admins while preserving manager access) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization), [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-101](#req-operator-101-operator-budget-policy)

**Verification:** Automated: [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [dispatcher-source-identity.test.ts](../../src/__tests__/operators/dispatcher-source-identity.test.ts), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-source-response-suite.tsx](../../web-ui/src/__tests__/operators/operator-source-response-suite.tsx), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [operator-live-identity.test.ts](../../src/__tests__/operators/operator-live-identity.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-101: Operator budget policy

**Intent:** Operator budgets preserve independent settings, admitted limits and bounded retries within Environment ceilings.

**Applies To:** User

**Acceptance Criteria:**

1. Dispatcher management, admission and protected transport apply parent-validated budget policy with operator-only positive safe-integer capacities following the [admitted defaults](#dispatcher-capacity-defaults), never installation or caller overrides. <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts --> <!-- @impl: src/operators/dispatcher-capacity-limits.ts::dispatcherCapacities --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: capacity %s is operator-only revision-fenced and preserves independent settings) -->
2. Dispatcher `submissionAttemptLimit`: operator-only positive safe integer, default1024 including the initial SDK submission;1 disables SDK retries; no installation or model override. <!-- @impl: src/operators/dispatcher-submission-limits.ts::submissionAttemptLimit --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator submission attempt limit with revision fencing and unchanged installation policy) -->
3. Dispatcher `inferenceAttemptLimit`: operator-only positive safe integer, default4 including the initial attempt;1 disables retries; no installation override. <!-- @impl: src/operators/dispatcher-inference-limits.ts::inferenceAttemptLimit --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator inference attempt limit with revision fencing and unchanged installation policy) -->
4. Dispatcher `operationLimit`: operator-only, default 1024, positive safe integer. <!-- @impl: src/operators/dispatcher-operation-limits.ts::dispatcherOperationLimit --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator operation limit with revision fencing and unchanged installation policy) -->
5. Omitted budget edits preserve saved values. <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045: operator inference bytes default without being added on an unrelated save) -->
6. Budget no-ops retain revisions/enablement. <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator inference bytes with revision fencing and unchanged installation policy) -->
7. Originally admitted policy selects inference bytes, operation capacity and every configured capacity; later edits cannot widen them. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: admitted operator inference bytes forward %i-byte content without child authority) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: operator inference bytes enforce exact UTF-8 request boundaries) -->

**Notes:** Configuration response-ceiling and complete live acceptance remain unverified; the qualification boundary is documented at [Operator Interface](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Protected source requests use the current revision-pinned operator `sourceTimeoutMs` and the independent installation source-byte allowance.
- Application discovery runs through that transport; Root does not implement its policy. <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/application-schedule.test.ts -->
- Absent `sourceResponseBytes`: 1048576; installation ≤ operator ≤ Environment; no inheritance/clamp.
- Token default ≤ token maximum; retry base ≤ retry cap; GitHub page size ≤100. <!-- @impl: src/operators/dispatcher-capacity-limits.ts::validDispatcherCapacities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: rejects incompatible capacity pairs without mutating current policy) -->
- Dispatcher `inferenceRequestBytes`: operator-only request/response byte limit, default 1048576, positive safe integer; existing stored field and API remain compatible. <!-- @impl: src/operators/dispatcher-inference-limits.ts::inferenceRequestBytes --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities -->
- Edits disable installations, preserving pins/scope/grants/policies; out-of-ceiling policies cannot enable/admit.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization), [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-source-response-suite.tsx](../../web-ui/src/__tests__/operators/operator-source-response-suite.tsx)

**Status:** Implemented

---

<a id="req-operator-046-explicit-release-promotion"></a>
### REQ-OPERATOR-046: Explicit release promotion

**Intent:** Discovery, approval, enablement and rollback are separate revision-safe operations.

**Applies To:** User

**Acceptance Criteria:**

1. Discovery never approves or enables, and approval never enables. <!-- @impl: src/operators/registry.ts::replaceManagementReleases --> <!-- @impl: src/operators/registry.ts::promoteManagementInstallation --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) -->
2. Mutations require the current revision and persist exact approved release and configuration bytes. <!-- @impl: src/operators/registry.ts::promoteManagementInstallation --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) -->
3. A source or trust change disables subsequent starts. <!-- @impl: src/operators/registry.ts::setManagementSource --> <!-- @impl: src/operators/registry.ts::promoteManagementInstallation --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) -->
4. A retained approved release can be selected for rollback. <!-- @impl: src/operators/registry.ts::setManagementSource --> <!-- @impl: src/operators/registry.ts::promoteManagementInstallation --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (keeps discovery and promotion disabled, rejects stale mutation and rolls A to B to A without changing an independent installation) -->

**Notes:** Activation and its qualification boundary are documented in [Trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting).

**Constraints:** Promotion never expands installation policy or caller authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-044](#req-operator-044-github-immutable-package-acquisition)

**Verification:** Automated: [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts), [dispatcher-activation.test.ts](../../src/__tests__/operators/dispatcher-activation.test.ts)

**Status:** Implemented

---

<a id="req-operator-107-exact-normal-dispatcher-activation"></a>
### REQ-OPERATOR-107: Obsolete Dispatcher deployment retirement

**Intent:** Verified replacement retires only obsolete owned infrastructure without losing Root execution evidence.

**Applies To:** User

**Acceptance Criteria:**

1. After verified activation, cleanup removes obsolete Workers and SDK namespaces proven to belong to the same installation and Root parent, excluding the selected Worker name even after rotation. <!-- @impl: src/operators/dispatcher-deployment.ts::cleanupDispatcherDeployments --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (upgrade deletes obsolete Worker and namespace) --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (documented inventory removes every owned obsolete/orphaned upload) --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (all original admissions across same-name connection revisions) -->
2. Every original admission using an obsolete Worker is durably fenced before deletion, including recorded admissions that have not finished queuing. <!-- @impl: src/operators/registry.ts::listManagementDispatcherAdmissions --> <!-- @impl: src/operators/activity.ts::retireDispatcherDeployment --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (all original admissions across same-name connection revisions) --> <!-- @test: src/__tests__/operators/dispatcher-deployment-retirement.test.ts (immutable admission recorded before retirement cannot queue) -->
3. Incomplete cleanup is reported without disabling the verified replacement. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (failed deletion reports incomplete cleanup) -->
4. A fresh authorized Enable retries incomplete cleanup by reusing the verified replacement, without uploading another Worker. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (failed deletion reports incomplete cleanup) -->

**Notes:** Activation and its qualification boundary are documented in [Trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting).

**Constraints:**

- Current management authority, revisions, release pins and original expiry remain mandatory across protected I/O; cleanup never expands authority.
- Failed or unverified replacement cannot delete the previously selected infrastructure.
- After verified replacement and original admission fencing, pending local diagnostic buffers do not delay obsolete Worker/namespace deletion.
- Unsent logs in the obsolete Worker may be discarded.
- Root-held results, receipts, journals, private archives and uncertain-write protections remain intact.
- Root admissions, configuration history, checkpoints/results, receipts, effect journals, private archives and application holds remain intact.
- Deletion proves neither SDK settlement, absent writes nor retry eligibility.
- Include all original connection revisions and proven-owned orphaned uploads; a name prefix alone proves no ownership.
- Do not force deletion through unrelated references, resurrect old SDK jobs, add a daemon or introduce settings.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-225](#req-operator-225-exact-normal-dispatcher-activation)

**Verification:** Automated: [dispatcher-activation.test.ts](../../src/__tests__/operators/dispatcher-activation.test.ts), [dispatcher-deployment-retirement.test.ts](../../src/__tests__/operators/dispatcher-deployment-retirement.test.ts); Manual: [authorized replacement inventory and retained-history readback](../../documentation/lanes/operators.md#replacement-cleanup-verification)

**Status:** Implemented

---

### REQ-OPERATOR-225: Exact normal Dispatcher activation

**Intent:** Enable selects only an independently verified exact approved deployment.

**Applies To:** User

**Acceptance Criteria:**

1. Enabling an approved normal Dispatcher provisions its exact acquired deployment when no matching connection exists, protects the installation-only secret and independently verifies platform facts before enabling. <!-- @impl: src/operators/dispatcher-deployment.ts::provisionDispatcherDeployment --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (REQ-OPERATOR-046) -->
2. A matching existing connection is verified and reused without replacing its runtime. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (REQ-OPERATOR-046/048: AC5 matching connection verifies and reuses its existing Worker, secret and namespace) -->
3. Failed authority checks, original-credential expiry, upload uncertainty and verification failure cannot enable work or replace a selected runtime. External Access revocation after the last route check is not independently rechecked at the Registry write. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (REQ-OPERATOR-045/046: AC3/6 revocation during actual version verification cannot enable an uploaded Worker) --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (REQ-OPERATOR-046/048: AC6/7 failed upgrade with %s retains the original connection, Worker, namespace and history) -->

**Notes:** The enablement-fence evidence boundary is documented in [Trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting).

**Constraints:** Management checks, revisions, release pins and original expiry govern protected I/O. Registry transactions recheck expiry and revisions, not live Access membership.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-044](#req-operator-044-github-immutable-package-acquisition)

**Verification:** Automated: [dispatcher-activation.test.ts](../../src/__tests__/operators/dispatcher-activation.test.ts); Manual: [authorized replacement inventory and retained-history readback](../../documentation/lanes/operators.md#replacement-cleanup-verification)

**Status:** Implemented

---

## Admission, runtime and durable execution

<a id="req-operator-011-serialized-operator-admission"></a>
### REQ-OPERATOR-011: Serialized operator admission

**Intent:** Admission is revision-safe, idempotent and immutable after authorization.

**Applies To:** User

**Acceptance Criteria:**

1. Admission stores an idempotent receipt pinning the approved manifest, policy, revision, activity intent and deadline. <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-011: SQLite registration and admission ordering) -->
2. Later registration changes cannot mutate an admitted receipt. <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-011: SQLite registration and admission ordering) -->
3. Identical concurrent admission requests reconcile to the same receipt. <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-011: SQLite registration and admission ordering) -->
4. Reusing an admission identity with changed input returns a conflict. <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-011: SQLite registration and admission ordering) -->
5. A disable committed before admission denies the request. <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-011: SQLite registration and admission ordering) -->
6. A receipt committed before disablement remains readable for reconciliation. <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-011: SQLite registration and admission ordering) -->

**Constraints:** No transaction spans registry and activity Durable Objects.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration), [REQ-OPERATOR-014](#req-operator-014-restrictive-operator-policy)

**Verification:** Automated: [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts)

**Status:** Implemented

---

<a id="req-operator-015-isolated-approved-worker-loading"></a>
### REQ-OPERATOR-015: Isolated approved Worker loading

**Intent:** Default-entrypoint execution loads approved code inside a bounded parent-controlled runtime; trusted Dispatcher hosting is owned by REQ-OPERATOR-048.

**Applies To:** User

**Acceptance Criteria:**

1. Each default-entrypoint execution freshly loads the bounded, digest-matched approved artifact. <!-- @impl: src/operators/loader.ts::loadOperatorWorker --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-015: Worker Loader runtime boundary) -->
2. The loaded Worker receives only parent-provided Operator Interface capabilities and intercepted outbound access. <!-- @impl: src/operators/loader.ts::loadOperatorWorker --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-015: Worker Loader runtime boundary) -->
3. Child code inherits neither unrestricted bindings nor durable isolate state. <!-- @impl: src/operators/loader.ts::loadOperatorWorker --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-015: Worker Loader runtime boundary) -->
4. Native-runtime fixtures prove parent-bound identity and outbound allow/deny behavior, but do not count as deployment acceptance. <!-- @impl: src/operators/loader.ts::loadOperatorWorker --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-015: Worker Loader runtime boundary) -->

**Constraints:**

- Default-entrypoint code receives no unrestricted bindings or inherited outbound access and remains deny-by-default.
- Trusted Dispatcher applications use [normal Flue hosting](#req-operator-048-dispatcher-execution), not sandboxing or Worker Loader adoption.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation), [REQ-OPERATOR-035](#req-operator-035-approved-artifact-transport)

**Verification:** Automated: [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts)

**Status:** Implemented

---

<a id="req-operator-016-durable-activity-admission-and-cleanup"></a>
### REQ-OPERATOR-016: Durable activity admission and cleanup

**Intent:** Durable state serializes activity admission and reports owned cleanup honestly.

**Applies To:** User

**Acceptance Criteria:**

1. Durable activity state owns intent, operation IDs, progress, result and cleanup. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC1/4/5 summary retains original binding and nonserial receipt root after retirement) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041: AC5 mismatched original selection is unavailable: %s) -->
2. Admission persists private pending intent before registry reconciliation; prepared state is not published as queued. <!-- @impl: src/operators/activity.ts::prepareAuthorized --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-016 AC2 /061 AC3/7: shared preparation carries the exact prospective reservation and current management pins) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003: instrumented activity state outcomes) --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
3. Admission consumes start authority only after a matching receipt and fresh expiry check. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
4. Concurrent starts queue once, and uncertain responses reconcile against the same receipt. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
5. Disable-first admission remains unqueued, and unknown external mutations are never replayed automatically. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
6. Cancellation or expiry stops only owned compute and reports truthful cleanup without post-expiry uploads; never-driven management Dispatcher cancellation without a resource profile is idempotent through summary acknowledgement and durable no-runtime proof. <!-- @impl: src/operators/activity.ts::cancelDrive --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-016/104: never-started Dispatcher cancellation is confirmed across repeats and cold reconstruction without compute) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-104: absent SDK lease does not prove stopped compute for %s) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-016/104: cancellation acknowledgement satisfies the strict summary wire contract after configuration revocation) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (accepts the original cancellation fence through the strict summary client) --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/routes/operator-activities.ts::app -->     <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-016: AC6 normal abort is intent only and retains SDK state without claiming settlement or collection) --> <!-- @manual: Verify owned compute stops, cleanup receipts and no post-expiry uploads on an authorized fresh activity; a cancellation fence alone is insufficient. -->
7. Overview reads use non-waking safe projections. <!-- @impl: src/operators/registry.ts::listOwnedActivities --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: authenticated owned activity browser surfaces) -->

**Constraints:**

- Unknown external mutations remain fenced.
- Only future-eligible inference may allocate separately charged successors under [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution); this never restarts an unknown Activity.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-011](#req-operator-011-serialized-operator-admission), [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context)

**Verification:** Automated: [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts); Manual: [Owned activity cancellation acceptance](../../documentation/lanes/operators.md#owned-activity-cancellation-acceptance)

**Status:** Implemented

---

<a id="req-operator-017-durable-drive-generations"></a>
### REQ-OPERATOR-017: Durable drive generations

**Intent:** Generation fencing permits durable resumption without replaying terminal or uncertain work.

**Applies To:** User

**Acceptance Criteria:**

1. One drive generation runs per admitted activity. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) -->
2. Only the current generation may commit a bounded waiting, completed or failed update. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-017: AC2/4/5 composed inference cancellation has no replacement or late commit (ignores abort=%s); REQ-OPERATOR-048 AC2/5) -->
3. Waiting work resumes from its durable checkpoint under a new generation. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) -->
4. Terminal, cancelled or unknown-effect work does not restart automatically. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-017: AC2/4/5 composed inference cancellation has no replacement or late commit (ignores abort=%s); REQ-OPERATOR-048 AC2/5) -->
5. Late generation results are rejected. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-017: AC2/4/5 composed inference cancellation has no replacement or late commit (ignores abort=%s); REQ-OPERATOR-048 AC2/5) -->
6. Drive begin and commit recheck actual human-authority expiry. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) -->
7. The owning human explicitly resumes durable waiting work through a protected request. <!-- @impl: src/routes/operator-activities.ts::handleContinue --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: authenticated owned activity browser surfaces) -->

**Constraints:**

- Generation transitions do not extend human authority.
- [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution) reuses this generation authority without treating admission or status reads as renewal.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup)

**Verification:** Automated: [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts)

**Status:** Implemented

---

<a id="req-operator-018-request-attached-operator-orchestration"></a>
### REQ-OPERATOR-018: Request-attached operator orchestration

**Intent:** The parent prepares and drives one bounded approved Worker execution.

**Applies To:** User

**Acceptance Criteria:**

1. The parent reserves a generation before loading the approved Worker. <!-- @impl: src/operators/runtime.ts::driveOperatorRuntime --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-018: activity-driven Worker execution) -->
2. Start or resume input contains activity identity, generation, bounded invocation and durable checkpoint, but no credential; supplied capabilities are generation-bound. <!-- @impl: src/operators/runtime.ts::driveOperatorRuntime --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-018: activity-driven Worker execution) -->
3. Authenticated preparation selects the enabled revision and pins protected distribution state at admission. <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-018: request-attached production orchestration) -->
4. Preparation schedules one direct drive only for the winning start. <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-018: request-attached production orchestration) -->
5. The runtime accepts only bounded current-generation JSON output. <!-- @impl: src/operators/runtime.ts::driveOperatorRuntime --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-018: activity-driven Worker execution) -->
6. Preparation or transport uncertainty fences the drive as unknown. <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-018: request-attached production orchestration) -->
7. Request-attached bundle transport and runtime share one 25-second deadline that never exceeds invoking-human authority. <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-018: request-attached production orchestration) --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (aborts and fences a stalled drive within the original shared deadline after %s) -->

**Notes:** Deployment readback remains a separate release gate; request-attached execution and legacy fixture retirement are documented in [Runtime and Dispatcher host](../../documentation/lanes/operators.md#runtime-and-dispatcher-host).

**Constraints:**

- Runtime deadlines never exceed verified human authority.
- Supported direct work remains request-attached; [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution) owns asynchronous Dispatcher execution.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-015](#req-operator-015-isolated-approved-worker-loading), [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations)

**Verification:** Automated: [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts), [orchestrator.test.ts](../../src/__tests__/operators/orchestrator.test.ts)

**Status:** Implemented

---

<a id="req-operator-039-retired-gate-1-fixture"></a>
### REQ-OPERATOR-039: Retired Gate 1 fixture

**Intent:** The obsolete Gate 1 fixture cannot admit or execute new work, and deployment never reinstalls it.

**Applies To:** Admin

**Acceptance Criteria:**

1. New fixture admission fails before Registry or Activity I/O. <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-018: request-attached production orchestration) -->
2. An already-prepared fixture receipt receives a denied capability without creating an owned session. <!-- @impl: src/operators/operator-runtime-capability.ts::OperatorRuntimeCapability --> <!-- @test: src/__tests__/operators/dispatcher-native.test.ts (REQ-OPERATOR-018: retired Gate 1 execution) -->
3. Enterprise deployment does not dispatch the retired fixture. <!-- @impl: .github/workflows/deploy.yml::deploy: --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (never dispatches the retired Gate 1 fixture with an Enterprise deploy) -->

**Notes:** Enterprise Integration rollout remains a separate release gate; fixture retirement is documented in [Registry management and admission](../../documentation/lanes/operators.md#registry-management-and-admission).

**Constraints:** Historical records are not deleted; installed Conductor and Dispatcher stay available.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-018](#req-operator-018-request-attached-operator-orchestration)

**Verification:** Automated: [orchestrator.test.ts](../../src/__tests__/operators/orchestrator.test.ts), [dispatcher-native.test.ts](../../src/__tests__/operators/dispatcher-native.test.ts), [deploy-requires-tests.test.js](../../host/__tests__/deploy-requires-tests.test.js)

**Status:** Implemented

---

<a id="req-operator-047-generic-directed-profile-admission"></a>
### REQ-OPERATOR-047: Generic directed profile admission

**Intent:** Installed profiles run only under the parent-selected human, resource scope and current activity authority.

**Applies To:** User

**Acceptance Criteria:**

1. The parent normalizes input and resources, including owner-bound read-only native selection; caller authority, code, profiles or connections cannot widen eligibility. <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (refuses an explicit conflicting $name without admission, substitution or saved-profile writes) --> <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (REQ-OPERATOR-047) --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-007/047: Conductor reads only the owner fixed Pi keys and prepares native Low) -->
2. Generation, expiry, cancellation and installation policy gate every protected effect. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-047: normal Native strict egress refuses %s before provider I/O) --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: ordinary native transport needs no phase token and retains %s authority fences after cold replay) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: native zstd inspection denies malformed bodies and forwards original compressed bytes) -->
3. Protected operations recheck freshly verified human identity or valid [Dispatcher delegation](#req-operator-061-authorized-application-triggers-and-coordination), together with pinned installation/release revisions; explicit-email eligibility depends on successful authorization rather than membership presence or prior failed lookups. <!-- @impl: src/operators/operator-runtime-capability.ts::dispatcherRoutingGroups --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (current local %s loss during an awaited delegated request prevents forwarding) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (external logout cannot terminate normal %s owner config, R2, model admission or model HTTP) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (intersects sealed routing labels with current configured groups in current order; never adds a new membership) --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-047: a finite identity transport allowance authorizes one decision, never the next) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-047: revocation during protected source I/O withholds the response) --> <!-- @impl: src/lib/access.ts::resolveOperatorGroupIdentity --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045/047: current Access identity gates Dispatcher GET source receipts) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-047: %s denies the current Dispatcher authorization without poisoning later verified no-group work) --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-047: %s identity denies ordinary Conductor admission despite an explicit email grant) --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-047: claimed Conductor binding rejects %s live identity rather than accepting its email grant) --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-047: Activity reauthentication rejects %s live identity without replacing original authority) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-047: %s live identity cannot register; verified no-group recovery can) --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-050: warmed email-granted Conductor denies packet effects for %s identity and recovers only after verification) -->
4. Identical logical operations reconcile; changed immutable arguments conflict, and uncertain mutations cannot replay. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (REQ-OPERATOR-047) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: native response commits before delivery, replays after reconstruction, and rejects stale or late outcomes) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: %s native transport cannot replay or settle after cold reconstruction) -->
5. Complete responses are bounded and durable before delivery, including native transport status, permitted headers and exact bytes. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (complete SDK HTTP response is durable before delivery and reconciles exact SSE after reconstruction) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (partial SDK HTTP failure delivers no incomplete response and cannot buy a replay after reconstruction) --> Committed logical responses remain immutable. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: %s native transport cannot replay or settle after cold reconstruction) --> <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: complete %i-byte inference SSE survives caching and reconstruction at the configured inference bound) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: source settings cannot widen the configured %i-byte inference response bound) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-017: AC2/4/5 composed inference cancellation has no replacement or late commit (ignores abort=%s); REQ-OPERATOR-048 AC2/5) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: native response commits before delivery, replays after reconstruction, and rejects stale or late outcomes) -->
6. Independent task sessions receive finite approved input and resources, share only the admitted inference binding, and receive no principal, storage or publisher credentials. <!-- @impl: src/operators/session-initialization.ts::parseOperatorPiInitialization --> <!-- @impl: host/src/operator-pi-isolated.ts::createIsolatedPiTools --> <!-- @impl: host/src/operator-pi-isolated-runner.ts::runApprovedTasks --> <!-- @test: src/__tests__/operators/session-initialization.test.ts (REQ-OPERATOR-021: finite parent-approved Pi initialization) --> <!-- @test: host/__tests__/operator-pi-review.test.js (REQ-OPERATOR-021: Review composition exposes only fixed sandboxed read and write tools) --> <!-- @test: host/__tests__/operator-pi-isolated.test.js (REQ-OPERATOR-021: each SDK child sees only its declared inputs and can stage one immutable bounded output) --> <!-- @test: host/__tests__/operator-pi-isolated-runner.test.js (REQ-OPERATOR-021: one structured task creates independently isolated SDK sessions and durable identities) -->
7. Closed refusals preserve existing status and distinguish local failure, unavailable authority, exhausted capacity, uncertain effects and required Pi login. Authentication failure survives logging OFF without granting retry, fallback or collection. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @impl: src/operators/activity.ts::admitDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/047/048: profile HTTP $status ($body) fences before SDK admission as $code) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047: structured Pi login profile refusal HTTP %s retains its closed native recovery contract) --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (withholds work without misclassifying unavailable evidence as expiry) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047: expired cached native %s stops with logging OFF and survives cold reconstruction despite updated saved auth) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047: native auth rejection crosses real egress and persists safe recovery with logging OFF (HTTP %s)) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: immutable argument conflict is operation-local and cannot replace the original receipt) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-062: missing own receipt is operation-local while stale receipt callers learn no operation state) --> <!-- @impl: src/operators/dispatcher-refusal.ts::dispatcherRefusal --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: malformed $name is operation-local and permits a corrected authorized source) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: configured fetch refusal is policy-local and never grants the refused effect) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: exhausted shared operation capacity remains authority-denied while exact receipts stay readable) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a configured model failure is operation-local, cannot resend, and leaves independent source capacity) --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-047: missing or expired Conductor native auth remains actionable with logging OFF) --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-047: Conductor retains safe rejected child auth failure instead of generic 403 with logging OFF) -->

**Notes:** Evidence history and acceptance limitations remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details). Hosted research, judgments, effects, settlement/collection and physical cleanup remain separately unverified; retired workloads provide no passing evidence.

**Constraints:**

- Account Gateway credentials remain Root-only, including for Flue-owned SDK inference. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (managed Gateway credential %s echoes remain Root-only through durable response reconciliation) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (managed SDK HTTP reuses the real operator-aware Gateway interceptor while its account token remains Root-only) -->
- Flue receives saved provider/model selection, selected SDK request auth and platform provisioning; required auth headers, endpoint and provider environment stay request-local, without loading Pi resources or extensions.
- Normal Flue provider APIs own vendor payload construction, streaming and completion parsing.
- Root transports SDK-prepared HTTP bytes through the original scoped capability while enforcing existing routing. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (unavailable strict-egress policy refuses native SDK HTTP without a direct paid request) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (native custom API forwards SDK-prepared bytes and original HTTP%i failure without account credential injection) -->
- Dispatcher uses Flue’s normal supported provider/model surface without Pi extension or virtual-model resolution; Conductor’s existing restricted resolver is unchanged.
- SDK request authorization retains the original Activity, generation, installation, release, source, inference operation and limits. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (%s drift cannot turn SDK HTTP authority into a reusable proxy) -->
- The SDK's public server-owned header transform authorizes provider dispatch.
- The public fetch hook delegates HTTP without caller fetch/auth/environment overrides.
- The HTTP hook makes no WebSocket transport claim.
- No transport fallback is invented.
- Normal profile HTTP refusals are classified before JSON interpretation, retaining their status and the existing Pi-login recovery contract.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-102](#req-operator-102-native-dispatcher-profile-authority), [REQ-OPERATOR-103](#req-operator-103-dispatcher-operation-accounting)

**Verification:** Automated: [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [generic-profile-admission.test.ts](../../src/__tests__/operators/generic-profile-admission.test.ts), [operator-live-identity.test.ts](../../src/__tests__/operators/operator-live-identity.test.ts), [operator-pi-isolated-runner.test.js](../../host/__tests__/operator-pi-isolated-runner.test.js)

**Status:** Implemented

---

### REQ-OPERATOR-102: Native Dispatcher profile authority

**Intent:** Native Dispatcher profile reads preserve the execution owner and credential boundaries without starting a Pi runtime.

**Applies To:** User

**Acceptance Criteria:**

1. Existing non-Dispatcher Pi model execution uses genuine in-memory SDK context, without a second agent loop or persisted conversation. <!-- @impl: host/src/operator-inference.ts::ownerInference --> <!-- @test: host/__tests__/operator-inference.test.js (REQ-OPERATOR-007: AC4/5 virtual logical profile remains pinned while public SDK routes each request to its physical model) -->
2. Owner, cwd and agent configuration paths are server-derived. <!-- @impl: src/operators/dispatcher-owner-inference.ts::OperatorOwnerInferenceAuthority --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-003/047: production parent context is bound to the live owner source and cannot be borrowed by a foreign container) -->
3. Governance and current-authority checks surround bounded cancellable profile reads. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-003/007/047: trusted %s uses public profile HTTP or legacy inference RPC with parent-owned correlation) -->

**Notes:** Native transport and codec evidence requires current-head CI; live research, judgments, effects, settlement, collection and physical cleanup remain unverified. The boundary is documented at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Native-enabled Dispatcher uses only the execution owner’s saved R2 provider, default model and SDK-resolved authentication with normal Flue inference, without a Pi runtime or live user Host context.
- Existing non-Dispatcher Pi custom/virtual models and credential commands retain their existing boundaries; Dispatcher does not load them or accept caller-supplied credentials.
- Selected model and reasoning remain pinned across reconstruction.
- Credentials and credential fingerprints never persist in Activity state, jobs, messages, journals, diagnostics or exported evidence. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (vendor credential echoes cannot enter the durable SDK response journal or exported evidence) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (SDK private files/auth never enter journal, jobs or exports; raw failures retain nonsecret detail only) -->
- Dispatcher returns only request authentication resolved from the selected saved credential through the owner-authorized private capability. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (returns only saved provider/model/reasoning and selected OAuth access token through fixed read-only DTOs) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: preserves SDK $provider OAuth request metadata without flattening or credential mutation) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: preserves SDK-resolved API-key request environment without mutation or ambient fallback) -->
- Caller listing, leases, login, refresh and writes remain denied; Root alone maintains owner credentials, returns only SDK-derived request authentication, and retains fixed SDK auth errors rather than raw causes ([boundary](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary)). <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (rejected renewal with secret echoes has closed evidence and preserves saved auth) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (denies abandoned credential %s operations without R2 access or persistence) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection)

**Verification:** Automated: [operator-inference.test.js](../../host/__tests__/operator-inference.test.js), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-103: Dispatcher operation accounting

**Intent:** Operation reservations remain finite, durable and charged once across replay and reconciliation.

**Applies To:** User

**Acceptance Criteria:**

1. Original operator policy supplies finite capacity, default 1024. <!-- @impl: src/operators/dispatcher-operation-limits.ts::dispatcherOperationLimit --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: admitted %i-operation budget denies fresh work at its exact boundary) -->
2. Distinct reservations consume entries; completed retries reuse them. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::loadDispatcherJournal --> <!-- @test: src/__tests__/operators/dispatcher-production-capacity.test.ts (REQ-OPERATOR-047: default 1024 journal counts distinct reads and inference while cached operations reuse slots) --> <!-- @test: src/__tests__/operators/dispatcher-production-capacity-sql.test.ts (REQ-OPERATOR-047: SQL-backed default capacity completes 1024 distinct maximum-length source URLs and reuses cached slots after reload) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: legacy aggregate recovery preserves counts cached receipts conflicts and %s mutation ordering across reload) -->
3. Each inference attempt consumes capacity before dispatch; duplicates/cache replay add no charge, and lost allocation acknowledgements reuse retained reservations. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: a lost successor-allocation acknowledgement reuses its durable allowance) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: the shared operation budget denies a successor even with inference attempts remaining) -->
4. Receipt and resolution calls consume no entries. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (projects actual journal consumption on receipts without charging cached receipt observations) -->

**Notes:** Native transport and codec evidence requires current-head CI; live research, judgments, effects, settlement, collection and physical cleanup remain unverified. The boundary is documented at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Profile admission only narrows verified human authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-101](#req-operator-101-operator-budget-policy)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-capacity.test.ts](../../src/__tests__/operators/dispatcher-production-capacity.test.ts), [SQL capacity](../../src/__tests__/operators/dispatcher-production-capacity-sql.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-229: Private shared Flue assessments

**Intent:** An application can request an isolated assessment without receiving the identity, credentials or runtime of its owner.

**Applies To:** User

**Acceptance Criteria:**

1. A fresh private Worker receives only declared data and a scoped binding on each application or tool step. No caller headers, owner projection, direct network, container or ambient binding is available. <!-- @impl: src/operators/dispatcher-child.ts::invokeDispatcherChild --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (passes only declared data and a fresh scoped binding, never a parent request or sibling authority) -->
2. One platform-owned stock Flue 3 agent serves a separate named SQLite object per assessment. Only data crosses the boundary; a declared read tool runs in a new pinned child, and another child validates the resulting answer against the evidence. <!-- @impl: src/operators/agents/operator.ts::Operator --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect) -->
3. An immutable submission and request ID recover a lost acknowledgement. Reject changed inputs even under the same key; numeric submission IDs are local to the named instance. The original verified instance and exact submission remain readable after restart without repeating effects or inheriting a sibling conversation. <!-- @impl: src/operators/dispatcher-assessment.ts::dispatchAssessment --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect) -->
4. Check the original named object, admitted request and receipt before reading or aborting. An interrupted read does not stop work. Cancellation fences the operation and requests durable abort only for that instance. An unanswered submission cannot supply a proposal or prove an effect. <!-- @impl: src/operators/dispatcher-assessment.ts::abortAssessment --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (distinguishes an interrupted observation from a revoked and durably aborted assessment) -->

**Constraints:**

- Bind each opaque assessment address to the original run, generation, input, artifact and caller. A stale grant, missing artifact or expired authority cannot select a replacement.
- Use supported Flue and Agents SDK interfaces and the generated private namespace in the main Worker. Preserve all prior Worker exports, routes and migration history. No public agent route, SDK patch, customer code in trusted scope or fallback to a separate host.
- The parent owns model selection, request-local credentials and serialization. A model or tool cannot choose a destination, principal or operation grant by instruction.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-015](#req-operator-015-isolated-approved-worker-loading)

**Verification:** Automated: [public client and fresh children](../../src/__tests__/operators/loader-runtime.test.ts), [generated Worker](../../scripts/ci/verify-dispatcher-worker.mjs), [pending-read and generation interruption](../../src/__tests__/operators/fixtures/dispatcher-resume.mjs). No live owner credentials or installation changes in the proof.

**Status:** Planned

---

<a id="req-operator-048-dispatcher-execution"></a>
### REQ-OPERATOR-048: Dispatcher execution

**Intent:** A trusted installed Dispatcher runs directed work in its own normal Flue deployment; Codeflare admits, authorizes, cancels and collects runs without hosting the Flue agent through a private SDK bridge.

**Applies To:** User

**Acceptance Criteria:**

1. The approved Dispatcher release executes in normal generated Flue Worker/Durable Object hosting through public SDK admission, observation and abort interfaces. <!-- @impl: src/operators/activity.ts::admitDispatcher --> <!-- @impl: src/operators/activity.ts::#normalDispatcherControl --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: AC1/6 trusted installation starts through public keyed control without a per-Activity Loader) -->
2. One lease preserves original generation, immutable input/configuration, release and human expiry across keyed recovery. Root persists the original dispatch key/payload and opaque checkpoint before dispatch, and the current confirmed settlement before subsequent planning; uncertain acknowledgements reuse that identity. <!-- @impl: src/operators/activity.ts::#planApplication --> <!-- @impl: src/operators/activity.ts::#admitNormalDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (uncertain admission replays exactly the saved key/input/configuration after cold reconstruction) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (cold planner retry preserves exact %s settlement without another SDK observation or target effect) -->
3. Pending or unavailable settlement observations retain at most one bounded recheck under the original lease; observation and repeated alarms cannot renew authority. <!-- @impl: src/operators/activity.ts::#reconcileNormalDispatcher --> <!-- @impl: src/operators/activity.ts::#scheduleDispatcherRecheck --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (repeated %s normal observations never renew the original deadline or replace work) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: repeated SDK alarms retain one pending recheck and the original deadline) -->
4. Collection requires bounded schema-valid output, original journal/authority fences and no unresolved work. SDK work requires a successful final receipt; initial Root-committed no-work completion needs no SDK receipt. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-048/062: completed tokenless model HTTP work permits the application settlement and terminal result) --> <!-- @impl: src/operators/activity.ts::#planApplication --> <!-- @impl: src/operators/activity.ts::commitDrive --> <!-- @impl: src/operators/activity.ts::#normalSettlementObserved --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (matching SDK settlements alone advance opaque work and preserve final output with logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (failed SDK work cannot certify final completion even after reconstruction, cold=%s) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts ($trigger automaticRuns=$automaticRuns held=$held preserves the original target and decision) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (a confirmed failure cannot waive an unresolved effect in the runtime journal) -->
5. Cancellation, expiry, current Codeflare permission revocation and stale warmed callers deny protected work; non-delegated execution also requires current Cloudflare identity. Failure classification never replaces these parent checks or renews authority. <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s caller cannot read or mutate a retained app value) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (fresh current %s loss fences delegated work after logout, including cached receipts) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: ordinary native transport needs no phase token and retains %s authority fences after cold replay) --> <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (fences before signaling facet abort and rejects late settlement and warmed effects) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: %s execution refuses protected work with authority disposition and no effects) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: unverified live session is authority-denied rather than a malformed request) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: exhausted shared operation capacity remains authority-denied while exact receipts stay readable) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047/048: native response commits before delivery, replays after reconstruction, and rejects stale or late outcomes) -->
6. One installation-authenticated connection identifies ordinary run/generation requests; server-derived owner/installation authority and the original grants, revisions, deadlines, budgets and cancellation gate protected work. <!-- @impl: src/operators/activity.ts::#normalDispatcherConnection --> <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-047: AC2/3 connection refuses foreign %s without protected effects) -->
7. Flue owns normal-run inference, persistence, alarms, scheduling and cold recovery without a running user session/container. Historical identities/storage, Gate 1, default-entrypoint and Conductor behavior remain unchanged; new admission provenance never relabels historical Activities or installation origins. <!-- @impl: src/operators/activity.ts::admitDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (later owner R2 reasoning changes do not replace the original admitted identity across reconstruction) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (historical Dispatcher native identity and installation provenance survive read-only cold projection unchanged) -->

**Notes:** Parent admission, authority, observation and collection implementation is documented at [trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting). Qualification of the approved release executing through actual generated Flue hosting and SDK-owned persistence, alarms and cold recovery remains open at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries); controlled normal-host wire fixtures do not establish it.

**Constraints:**

- No private attachment, callback wrapper, alarm forwarding, synthetic context or replacement scheduler.
- Preserve SDK/schedule history byte-exactly without replay, migration or relabelling.
- Separate settlement, authority closure and bookkeeping release.
- Shared deployment availability cannot prove destruction.
- Verify approved deployment and compatible lock-backed SDK inputs; reject mixed/substituted identities.
- Versions prove neither qualification nor readiness.
- Trust installed apps without per-run bindings or sibling sandboxing.
- Apps validate domain results; Root validates generic schema/evidence.
- Private SDK auth reads trigger no cold recovery, planning, admission or phase advancement.
- Preserve entry/alarm recovery and fresh authorization/generation/connection/deadline checks.
- Pending planning denies protected source/model calls but allows state/CAS.
- Application interpretation cannot bypass journal, native-login or original authority. <!-- @impl: src/operators/activity.ts::#phaseTokenMatches --> <!-- @impl: src/operators/activity.ts::#applicationCallback -->
- Retain checkpoint/result assessment allowances through commit/collection, separate from envelope limits. <!-- @impl: src/operators/application-workflow.ts::parseApplicationDecision --> <!-- @impl: src/operators/activity.ts::commitDrive --> <!-- @test: src/__tests__/operators/application-workflow.test.ts (retains complete opaque checkpoint and context above the former fixed allowance) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (collects an admitted checkpoint above64KiB within its allowance, cold=%s) -->
- Planning requires exact authenticated settlement: unchanged completed replies or submitted failure data (verified emptiness included), never unavailable history. <!-- @impl: src/operators/activity.ts::#reconcileNormalDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (confirmed failure can continue to later work and a truthful final result without changing authority) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s cannot release the next application decision or collect a final result) -->
- Pi follows [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection).
- Exclude credentials from inputs, model messages, durable SDK records and exported diagnostics.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-015](#req-operator-015-isolated-approved-worker-loading), [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-104](#req-operator-104-dispatcher-cancellation-and-retirement), [REQ-OPERATOR-105](#req-operator-105-dispatcher-inference-context), [REQ-OPERATOR-106](#req-operator-106-dispatcher-observation-recovery)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [flue-native-cases.ts](../../src/__tests__/operators/fixtures/flue-native-cases.ts), [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts)

**Status:** Partial

---

<a id="req-operator-211-original-delivery-evidence"></a>
### REQ-OPERATOR-211: Original delivery evidence

**Intent:** Authorized actors can verify minimal original-delivery facts for shared coordination independently of unrelated later work, while private evidence remains owner-bound and execution authority is unchanged.

**Applies To:** User

**Acceptance Criteria:**

1. Root retains compact per-delivery settlement, fencing and effect-accounting proof before planning. <!-- @impl: src/operators/activity.ts::#persistApplicationDeliveryProof --> <!-- @impl: src/operators/activity.ts::#planApplication --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (REQ-OPERATOR-048: a failed delivery retains original proof before planner I/O, sourceWrite=%s) -->
2. A claim’s first trusted delivery origin stays pinned within its owner/installation/Activity/generation. <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (REQ-OPERATOR-048: later delivery updates cannot relabel a claim, while a new Activity binds its own delivery) -->
3. A new attempt uses its own trusted delivery origin, never an inherited historical origin. <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (REQ-OPERATOR-048: later delivery updates cannot relabel a claim, while a new Activity binds its own delivery) -->
4. Authorized original-owner reads and same-scope coordination projections remain independent of unrelated run completion or collection. <!-- @test: src/__tests__/operators/application-execution.test.ts (cross-actor delivery projection preserves no-write=%s without disclosing private facts) --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @impl: src/operators/activity.ts::#readApplicationDelivery --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048: a settled target remains provable while its unrelated run is %s and uncollected) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048: %s delivery evidence cannot authorize a retry or disclose another result) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-211 AC4: completed %s inference retries retain readable original execution facts) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-211 AC4: completed %s retry facts still permit a retained unresolved read) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-211 AC4: $kind retry with $fault cannot certify completed execution) -->
5. Cross-actor state and execution projections expose only explicitly nonprivate coordination, never private results, checkpoints, identities or submission credentials. <!-- @impl: src/operators/activity.ts::readApplicationCoordinationFacts --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cross-actor delivery projection preserves no-write=%s without disclosing private facts) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048: %s delivery evidence cannot authorize a retry or disclose another result) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s accepts only a key/version and rejects caller-selected history or scope) --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (returns opaque original result/checkpoint only with exact collection and settlement, without retiring or driving) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s cannot certify retirement or alter retained evidence) -->
6. Coordination inspection and release select originals internally from the actual scoped key/version and immutable admission evidence. <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s accepts only a key/version and rejects caller-selected history or scope) -->
7. Caller-supplied historical identity or scope is rejected before selecting coordination history. <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s accepts only a key/version and rejects caller-selected history or scope) -->

**Notes:** Generated Flue hosting and SDK-owned recovery qualification remain open at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries); controlled fixtures do not establish hosted acceptance.

**Constraints:**

- Original receipts, current authority and uncertain-effect fences remain mandatory; delivery proof grants no execution or recovery authority.
- Compact proof neither replaces retained original payloads nor certifies whole-run completion, collection or physical cleanup.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [dispatcher-application-ownership.test.ts](../../src/__tests__/operators/dispatcher-application-ownership.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-104: Dispatcher cancellation and retirement

**Intent:** Cancellation preserves original fenced work and cannot recreate retired execution.

**Applies To:** User

**Acceptance Criteria:**

1. Retained installation revisions authorize only already-fenced original aborts; retired credentials grant no new run, observation or effect. <!-- @impl: src/operators/activity.ts::dispatcherAbortAuthority --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: receiver authorization retains original fenced abort after live connection rotation but cannot fence or start work) -->
2. Historical cleanup finishes only exact already-cancel-requested original intent4 leases after bookkeeping release/failed retirement; no new generation, facet reacquisition or authority renewal. <!-- @impl: src/operators/activity.ts::cancelDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-104 AC2: retained cancel-requested work preserves known release=%s without respawn) -->
3. Pending intent4 preparation cannot create runtimes after original-generation retirement. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-104 AC3: pending preparation cannot recreate runtime after cancel) -->

**Notes:** Host-dependent CI is not normal-host qualification; hosted Native inference, original-phase recovery, sequential outcomes, collection/recollection, SDK release and physical cessation remain unverified. CI and prohibited retired-workload boundaries are documented at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Cancellation uses public Flue abort and observes the original submission without replacement work.
- SDK state is retained.
- Abort intent is not settlement, collection or bookkeeping release.
- Intent4 abort failures propagate; historical nonserial abort delivery is best effort through the cached connection, with caught errors and a one-second timeout.
- Failed abort delivery preserves durable logical fencing; acknowledgment never establishes physical cessation. <!-- @impl: src/operators/activity.ts::cancelDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-104 AC2: retained cancel-requested work preserves known release=%s without respawn) -->
- Historical unknown/completed/failed/waiting drives gain no cleanup retry.
- Normal jobs permit only explicit abort of an already-fenced exact original address/receipt, including across installation rotation or disablement. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: receiver authorization retains original fenced abort after live connection rotation but cannot fence or start work) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-105: Dispatcher inference context

**Intent:** Normal Dispatcher inference preserves the approved owner selection and reasoning preference.

**Applies To:** User

**Acceptance Criteria:**

1. The installed App wire carries only the saved reasoning preference under [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection), never synthetic Medium/Off or widened source/reasoning approval. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (provider-default owner R2 discovery ignores legacy installation Low without relabelling its receipt) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: normal Native admits saved R2 %s independently of Gateway Low) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: normal Native retains $scope $check authorization) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (caller High cannot replace admitted native reasoning (provider-default: %s)) -->

**Notes:** Host-dependent CI is not normal-host qualification; hosted Native inference, original-phase recovery, sequential outcomes, collection/recollection, SDK release and physical cessation remain unverified. CI and prohibited retired-workload boundaries are documented at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Dispatcher wires only the execution owner’s saved R2 provider, default model and selected authentication token into normal Flue inference, without a running user session or container. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (pins the saved built-in logical profile with zero Host catalog and no source-session descriptor) -->
- An approved provider-default selection stays null rather than being replaced with Off or Medium. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (admits normal native provider-default when approved without inventing an explicit reasoning level) --> <!-- @test: web-ui/src/__tests__/api/operator-activities-native.test.ts (preserves admitted normal Dispatcher provider-default without converting it to Off or Medium) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (shows normal Dispatcher provider-default without crashing or advertising Off or Medium) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-007: shows provider-default in the existing run dropdown without Off or Medium) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection)

**Verification:** Automated: [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [operator-activities-native.test.ts](../../web-ui/src/__tests__/api/operator-activities-native.test.ts), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-106: Dispatcher observation recovery

**Intent:** Only eligible original work recovers from observation failures without renewed authority or replayed effects.

**Applies To:** User

**Acceptance Criteria:**

1. Cold keyed admission reuses only its persisted original wire through reconciliation; historical unkeyed uncertainty fences. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (generic delivery %i recovers its exact lost ACK without replacing input, UID, key or expiry) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-106 AC1: historical unkeyed admitting uncertainty stays fenced without SDK lookup) -->
2. Ordinary owner entries and alarms recover nonblocking; diagnostics-only lifecycle startup does not initiate recovery. Child callbacks never await reconciliation. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/041/080/083: cursor checkpoints survive passive cold reads and resume only original settlement) -->
3. Unavailable reads retain the same admitted submission/phase/cursor/pins/deadline after current-authority/shared-fence checks. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (repeated %s normal observations never renew the original deadline or replace work) -->
4. Only future parent-stamped admissions/leases recover; historical admissions/unversioned operations/terminal unknown Activities remain strict. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: historical admissions retain their original cached error bytes despite the new default policy) -->

**Notes:** Host-dependent CI is not normal-host qualification; hosted Native inference, original-phase recovery, sequential outcomes, collection/recollection, SDK release and physical cessation remain unverified. CI and prohibited retired-workload boundaries are documented at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Collection never resubmits; historical unknown-effect fences remain.
- Normal-host HTTP 5xx reads retain the original receipt under those same authority checks. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: transient read HTTP%i retains original receipt and authority until exact settlement) -->
- Other read control rejections and successful-response integrity failures remain terminal. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease -->
- Retired historical jobs are never looked up or contacted; unavailable local evidence cannot authorize recovery. <!-- @impl: src/operators/activity.ts::#reconcileNormalDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retired %s snapshot refuses execution without reopening the SDK or repairing stored evidence) -->
- Inference retains the [original attempt, ownership, classification, delay and unknown-effect constraints](../../documentation/lanes/operators.md#dispatcher-inference-recovery-constraints).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-103](#req-operator-103-dispatcher-operation-accounting)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts)

**Status:** Implemented

---

<a id="req-operator-098-automatic-owned-dispatcher-result-collection"></a>
### REQ-OPERATOR-098: Automatic owned Dispatcher result collection

**Intent:** Owners receive successful new Dispatcher results already collected, without changing historical or non-owner collection behavior.

**Applies To:** User

**Acceptance Criteria:**

1. New owner-bound normal-host Dispatcher admissions collect the original immutable result atomically with verified successful completion, without another browser action or a completed-uncollected attention warning. <!-- @impl: src/operators/activity.ts::consumeStart --> <!-- @impl: src/operators/activity.ts::commitDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/049/041: new normal success automatically collects the identical original result across reconstruction without replay (persisted settlement=%s)) -->
2. Historical and unowned admissions retain explicit collection; reads and reconstruction do not consume their results. <!-- @impl: src/operators/activity.ts::commitDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/048: owner reads and reconstruction leave historical normal successes uncollected until explicit collection) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/048: unowned management success retains explicit collection semantics (%s)) -->
3. Failed, unknown or foreign settlement evidence cannot gain automatic collection or clear attention. <!-- @impl: src/operators/activity.ts::commitDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/057: historical non-application %s receipt closes authority without assessment or successor even with an empty journal) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/092: foreign failed receipt %s fences the original read without replacement work) -->

**Constraints:**

- Preserve original owner, generation, receipt, submission, input, artifact, deadline and journal fences.
- Collection preserves assessment bytes and execution authority.
- Neither recovery nor collection resubmits effects or fabricates cleanup proof.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-operator-092-resumable-dispatcher-observation"></a>
### REQ-OPERATOR-092: Resumable Dispatcher observation

**Intent:** Repeated settlement observations retain original work and a validated continuation point.

**Applies To:** User

**Acceptance Criteria:**

1. Resumable observation is enabled only when the original admission advertises support. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: old published Workers remain receipt-only without a guessed cursor fallback) -->
2. Repeated observations resume the original Activity, generation, deployment, SDK incarnation and submission after reconstruction, without replacing the admission receipt. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/041/080/083: cursor checkpoints survive passive cold reads and resume only original settlement) -->
3. Foreign or malformed continuations fence original execution without publishing a result. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: foreign cursor continuation %j cannot advance or publish original work) -->
4. Pending observations preserve the original deadline and cannot advance phases or authorize new work. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/041/080/083: cursor checkpoints survive passive cold reads and resume only original settlement) -->
5. Published Workers without advertised support retain receipt-only observation. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: old published Workers remain receipt-only without a guessed cursor fallback) -->
6. Cursor observation failures never trigger receipt-only fallback or replacement admission. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/041/080/083: cursor checkpoints survive passive cold reads and resume only original settlement) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: transient read HTTP%i retains original receipt and authority until exact settlement) -->

**Constraints:**

- Observation checkpoints remain separate from SDK admission receipts.
- Original authority, cancellation and uncertainty fences remain unchanged.
- Owner and diagnostic reads remain passive under [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-operator-062-repository-only-dispatcher-transport"></a>
### REQ-OPERATOR-062: Repository-only Dispatcher transport

**Intent:** Bounded package-selected transport reuses existing parent authority.

**Applies To:** User

**Acceptance Criteria:**

1. Approved repository-only packages select bounded GET/POST/PUT requests with immutable arguments. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (exposes the configured API origin only to repository-only Loader code) -->
2. Unknown mutations retain generation for authorized readbacks; only verified original-request and completed-read receipts may resolve uncertainty without replay. Inference recovery neither repeats nor erases them. Closed uncertainty metadata cannot turn a possibly attempted write into a retryable no-effect failure. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: generic Activity mutation receipts and resolution) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-062: uncertain actual mutation keeps its original ID unknown and forbids blind replay) -->
3. Normal SDK initial data carries immutable nonsecret configuration/input and admitted runtime limits. Opaque application context binds to the actual current delivery and receipt; no setting widens host policy or discloses credentials. <!-- @impl: src/operators/activity.ts::#planApplication --> <!-- @impl: src/operators/activity.ts::#applicationCallback --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (matching SDK settlements alone advance opaque work and preserve final output with logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: application context joins only the original pending ACK and preserves opaque successor context) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: application context joins the original ACK across authorization without replacing the receipt) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-003/047/048: context retains %s denial after joining the original ACK) -->
4. Mutations use only the configured authenticated GitHub API transport and declared saved repositories; omission of the saved write selector denies mutation authority. <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (exposes the configured API origin only to repository-only Loader code) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (requires an explicit saved write-repository selector while retaining authorized research) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-010/035: %s stored artifact cannot authorize a configured GitHub write) -->

**Notes:** The transport and its write guards are covered. The installed SDK handoff of immutable input, configuration, limits, and current delivery context remains unverified.

**Constraints:**

- Existing parent authority and original deadlines remain mandatory; no activation or new principal is implied.
- Model permit identity and delivery fences follow [REQ-OPERATOR-222](#req-operator-222-dispatcher-model-permit-delivery-fencing).
- Detailed preserved wire and fencing clauses remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details) and the [phase boundary](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Partial

---

### REQ-OPERATOR-222: Dispatcher model permit delivery fencing

**Intent:** A model request and its response stay bound to the original authorized application delivery.

**Applies To:** User

**Acceptance Criteria:**

1. Model admission atomically binds actual context/options and any opaque delivery proof to the active authorized scope using a Root-computed commitment. <!-- @impl: src/operators/activity.ts::#dispatcherSdkCallback --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062: model permits retain original delivery on replay and reject successor reuse) -->
2. Replayed model permits retain their original identity, expiry and delivery binding without adopting a later delivery. <!-- @impl: src/operators/activity.ts::#dispatcherSdkCallback --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062: model permits retain original delivery on replay and reject successor reuse) -->
3. A delivery change prevents physical model send and durable response commitment under an earlier delivery permit. Root validates identity, not the application meaning of the context. <!-- @impl: src/operators/activity.ts::#dispatcherSdkCallback --> <!-- @impl: src/operators/dispatcher-sdk-services.ts::forwardDispatcherSdkHttp --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062: delivery change during post-claim authorization prevents physical model send (native: %s)) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062: model permits retain original delivery on replay and reject successor reuse) -->

**Notes:** Tests cover options-only replay conflicts and prevent a send after fencing. The settlement test keeps the original delivery when a send is unresolved; it does not observe a late response after successful replacement.

**Constraints:**

- Existing parent authority and original deadlines remain mandatory; no activation or new principal is implied.
- Delivery proof remains optional for ordinary/nonserial work; historical permits are not rewritten. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062: ordinary configuration and permits omit application delivery tokens) -->
- Detailed preserved wire and fencing clauses remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details) and the [phase boundary](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Partial

---

<a id="req-operator-093-authenticated-empty-dispatcher-scope"></a>

### REQ-OPERATOR-093: Authenticated empty Dispatcher scope

Relocated to [the Dispatcher application specification](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-093-authenticated-empty-dispatcher-scope) with its original requirement ID. This is a compatibility link, not an active Root policy. Root retains generic identity, grants, transport, original operation/SDK receipts, lifecycle and collection fences under [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution) and [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport).


<a id="req-operator-094-exact-phase-model-permit-retirement"></a>

### REQ-OPERATOR-094: Exact-phase model permit retirement

**Intent:** Verified original delivery binding distinguishes unused model reservations from attempted or uncertain sends without weakening collection fences.

**Applies To:** User

**Acceptance Criteria:**

1. Future normal model reservations with verified delivery proof retain exact acknowledged submission/delivery association; unproved requests remain unassociated. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062/083: unused delivery-bound permits retire not-sent without inventing model responses) -->
2. Future normal model permits retire `not-sent` transactionally with exact-delivery retirement only with original delivery/receipt association, ready state, zero send claims and no response/send metadata; charged capacity remains, no vendor receipt is created, and sending, unknown or unassociated permits remain strict. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062/083: unused delivery-bound permits retire not-sent without inventing model responses) --> <!-- @impl: src/operators/activity.ts::#retireUnsentModelPermits --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/081: %s permit cannot authorize another application delivery or final collection) -->
3. Admission never awaits an admission acknowledgement from the installed SDK callback; original pre-ACK authority denial remains nonblocking and issues no send authority. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-062: model admission before original ACK refuses without waiting or issuing send authority) -->

**Constraints:**

- Original authority, deadlines, exact final assessment and unresolved-operation coverage remain mandatory; historical unknown Activities and permits are not rewritten or reopened.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-operator-063-bounded-dispatcher-diagnostics"></a>
### REQ-OPERATOR-063: Bounded Dispatcher diagnostics

**Intent:** Diagnostics explain observed execution and rejection boundaries without becoming authority.

**Applies To:** User

**Acceptance Criteria:**

1. Parent rejection diagnostics conform to the bounded, privacy-safe [correlated failure-evidence contract](../../documentation/lanes/operators.md#non-authorizing-dispatcher-diagnostics), including retained admission and receiver correlation. Optional receiver correlation remains paired with the first handoff failure and its same-Activity secondary fence, never relabeled by later candidates. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::recordActivityRpcCheckpoint --> <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/activity.ts::getRuntimePlan --> <!-- @test: src/__tests__/operators/activity-rpc-checkpoints.test.ts (REQ-OPERATOR-063 AC1/5/6: receiver checkpoints) --> <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @impl: src/operators/registry.ts::readProspectiveRenovateAdmission --> <!-- @impl: src/operators/activity.ts::prepareAuthorized --> <!-- @test: src/__tests__/operators/renovate-prospective-registry.test.ts (REQ-OPERATOR-063 AC1/5/6: one-round prospective admission diagnostic wire) --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::eventSchema --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (%s authority outage retains unavailable evidence and the existing refusal without effects) --> <!-- @impl: src/operators/activity.ts::admitDispatcher --> <!-- @test: src/__tests__/operators/application-schedule.test.ts --> <!-- @impl: src/lib/access.ts::observeOperatorAccessIdentity --> <!-- @test: src/__tests__/lib/operator-grants.test.ts (classifies exact public error code %s without retaining response data) --> <!-- @impl: src/operators/registry.ts::alarm -->  <!-- @impl: src/operators/activity.ts::OperatorInstalledDispatcherCapability --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (REQ-OPERATOR-063/084: HTTP refusal on %s retains body and only closed correlated metadata) --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (REQ-OPERATOR-063/084: authenticated async RPC rejection propagates the identical error with safe cause fingerprints) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047/048: emits bounded) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) -->
2. Failed settlement telemetry uses trusted Activity/generation and recognized fixed operation classes; foreign or malformed submission labels remain unknown. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: diagnoses) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (REQ-OPERATOR-048: failed compiled durable direct submission carries its bounded Flue operation label) -->
3. Tail delivery accepts only allowlisted bounded child diagnostics and never establishes settlement, replay authority or a prior failure cause. <!-- @impl: src/operators/activity.ts::OperatorDispatcherTail --> <!-- @test: src/__tests__/operators/dispatcher-tail.test.ts (forwards only fixed warning codes with trusted Activity correlation) --> <!-- @test: src/__tests__/operators/dispatcher-tail.test.ts (drops arbitrary child logs, exceptions, extra fields and sensitive body text) --> <!-- @test: src/__tests__/operators/dispatcher-tail.test.ts (bounds work and forwarding even when a child floods valid-looking events) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (captures only sanitized child warnings through an actual Loader Tail Worker) -->
4. The Dispatcher-only diagnostic operation validates exact request shape, size and deadline, correlates trusted identity and rate-limits reports. <!-- @impl: src/operators/activity.ts::readDispatcherDiagnostic --> <!-- @impl: src/operators/activity.ts::dispatcherDiagnosticReport --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: bounded diagnostic report denies wrong route, method, content-type, syntax, byte size and stale generation) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: bounded diagnostic report refuses an unfinished body without holding the Activity) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: bounded diagnostic report caps concurrent valid reports at eight per live Activity generation) -->
5. Diagnostic transport failure is bounded and best-effort; reports cannot renew authority, mutate lifecycle, publish results or replace the original inference failure. Logging outages also preserve original admission return values and exceptions. <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts --> <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::recordActivityRpcCheckpoint --> <!-- @test: src/__tests__/operators/activity-rpc-checkpoints.test.ts (REQ-OPERATOR-063 AC1/5/6: receiver checkpoints) --> <!-- @impl: src/operators/registry.ts::readProspectiveRenovateAdmission --> <!-- @impl: src/operators/activity.ts::prepareAuthorized --> <!-- @test: src/__tests__/operators/renovate-prospective-registry.test.ts (REQ-OPERATOR-063 AC1/5/6: one-round prospective admission diagnostic wire) --> <!-- @impl: src/lib/access.ts::observeOperatorAccessIdentity --> <!-- @test: src/__tests__/lib/operator-grants.test.ts (logging failure cannot replace original 503; broken body=%s) --> <!-- @test: src/__tests__/lib/operator-grants.test.ts (bounds a stalled 503 body by the original fetch deadline) --> <!-- @impl: src/operators/registry.ts::alarm --> <!-- @test: src/__tests__/operators/application-schedule.test.ts --> <!-- @impl: src/operators/activity.ts::OperatorInstalledDispatcherCapability --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (REQ-OPERATOR-063: failed telemetry cannot replace original %s) --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (REQ-OPERATOR-063/084: authenticated 200 preserves the same readable response and emits no failure) --> <!-- @impl: src/operators/activity.ts::dispatcherDiagnosticReport --> <!-- @impl: src/operators/activity.ts::OperatorDispatcherCapability --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: bounded diagnostic report uses trusted Activity/generation and leaves execution running) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: bounded diagnostic report tolerates unavailable owner logging without publishing a result) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: preparation logging outage preserves denial and later authorized work) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: bounded diagnostic report never extends its original human deadline) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (REQ-OPERATOR-048: compiled diagnostic report) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 overflow observer failure preserves the original body-limit Error and reader cancellation) -->
6. Pre-reservation parsing/capability failures report fixed categories, bounded validation-rule labels and parent-owned Activity/generation without logging credentials, prompts, bodies, arbitrary child values or exception text. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::recordActivityRpcCheckpoint --> <!-- @test: src/__tests__/operators/activity-rpc-checkpoints.test.ts (REQ-OPERATOR-063 AC1/5/6: receiver checkpoints) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: preparation rejection $name preserves denial and private diagnostic wire) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: identifies $name without exposing rejected data or changing authority) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: bounds multiple rejected rules without retaining arbitrary issue paths or values) -->

7. Terminal diagnostics distinguish observed completion-tool outcomes, Root-observed journal accounting refusals and assessment projections, including completed SDK assessments, through trusted Activity/generation and bounded counters, with refusal-specific closed gates and unresolved/inspected counts implying neither vendor failure, deadline expiry nor performed writes. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: terminal diagnostic wire) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: observes completion) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (REQ-OPERATOR-048: authentic pinned SDK inference producer compatibility) -->  <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/081: %s permit cannot authorize another application delivery or final collection) -->

**Notes:** Wire and fencing details are documented in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**

- Original parent authority/deadlines remain mandatory; no activation or new principal.
- Completion: admitted completionObservationLimit (default256), ≤256 identifier characters each; reset preserves observed outcomes and foreign messages cannot spend the requested budget. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: caps completion observations) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: later compaction) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: foreign reset calls cannot hide requested completion) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: reset completion cap remains shared across requested messages) -->
- Terminal logging: best-effort, no tool/model/assessment content or opaque identifiers; collection authority unchanged. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: unavailable terminal diagnostic logging) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: unassociated assessment) -->
- Schema diagnostics: ≤4 unique closed rule labels plus truncation; no raw validation issues/arbitrary field names.
- Reservation denials distinguish lease-mismatch/operation-limit using transaction-observed lease and parent-owned Activity/generation. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: reservation diagnostic wire reports) -->
- Exhaustion: journal count/configured operation limit; existing receipt/conflict/unknown-effect-resolution admission order preserved. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: full Dispatcher journal preserves receipts cached retries conflicts and unknown-mutation resolution) -->
- Reservation logging outages preserve generic403/lifecycle/original authority, including owner transport. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: owner reservation logging outage preserves) -->
- Producer readiness observations follow [REQ-OPERATOR-077](#req-operator-077-bounded-producer-readiness-diagnostics).
- Exclude bodies, assessment values, prompts, tool inputs/outputs, raw errors, credentials and opaque identifiers; never assessment/settlement authority.
- Diagnostic data excluded from existing projected-result accounting; page/record/result/source bounds unchanged; operation capacity follows admitted policy.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [activity-rpc-checkpoints.test.ts](../../src/__tests__/operators/activity-rpc-checkpoints.test.ts), [renovate-prospective-registry.test.ts](../../src/__tests__/operators/renovate-prospective-registry.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts), [dispatcher-tail.test.ts](../../src/__tests__/operators/dispatcher-tail.test.ts)

**Status:** Implemented

---

<a id="req-operator-081-retained-dispatcher-causal-evidence"></a>
### REQ-OPERATOR-081: Retained Dispatcher causal evidence

**Intent:** Owners identify observed failures and unfulfilled handoffs from retained, use-case-independent evidence without replaying work or manufacturing missing history.

**Applies To:** User

**Acceptance Criteria:**

1. Normal execution retains ordered, source-bound lifecycle evidence across admission, startup, scheduling, delivery, model/provider, tool/effect, settlement, continuation, fencing and release boundaries. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC1/4/5 summary retains original binding and nonserial receipt root after retirement) -->
2. Failure observations expose closed public reasons, bounded cause fingerprints and verified public source provenance distinguishing original from catching boundaries. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError --> <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC1/2/4 independent recovered failures exhaust capsules without merging attempts or changing output) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (definitive admission HTTP%i fences without adopting a new SDK incarnation) -->   <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081 AC2: refused normal dispatch retains validated SDK header only with logging=%s) -->
3. Component verification combines actual public-SDK receipt, application, commit and settlement evidence with serial/nonserial application-consumer and parent-retention checks. This does not claim a single full-stack hosted execution. <!-- @manual: Component diagnostics evidence review -->
4. Logical operations, charged host attempts, diagnostic sequence, SDK submission/root and independently observed SDK attempts remain distinct. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC1/2/4 independent recovered failures exhaust capsules without merging attempts or changing output) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (application preparation attributes only its actual admitted delivery (valid input=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a %s delivery cannot borrow current source authority or attribution) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a gated preparation cannot attribute its old parse failure to the successor application delivery) -->
5. A common accepted SDK binding does not depend on serial or Renovate phase state. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC1/4/5 summary retains original binding and nonserial receipt root after retirement) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (application preparation attributes only its actual admitted delivery (valid input=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a %s delivery cannot borrow current source authority or attribution) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a gated preparation cannot attribute its old parse failure to the successor application delivery) -->
6. Duplicate failure copies never merge independent attempts. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC1/2/4 independent recovered failures exhaust capsules without merging attempts or changing output) -->
7. Recovered failures never become a successful successor’s terminal cause. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC1/2/4 independent recovered failures exhaust capsules without merging attempts or changing output) -->

**Notes:** Component evidence and its limits is documented in [Retained Dispatcher causal evidence](../../documentation/lanes/operators.md#retained-dispatcher-causal-evidence).

**Constraints:**

- Version1 endpoint, selection/scan semantics, ten-second wait and64KiB response limit follow [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback) unchanged.
- Version2 authorization, selector rejection, no-store responses and sealed binding/high-water/epoch cursors follow the [API contract](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2).
- [Retention bounds](../../documentation/lanes/operators.md#retained-diagnostics-storage-bounds) govern allocation, reserved capacities, independent routine eviction and explicit exhaustion.
- [API paging](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2) preserves record/byte/deadline ceilings and progress for every valid retained record.
- Export only private-safe closed metadata and opaque digests under the [privacy/source contract](../../documentation/lanes/operators.md#source-owned-sdk-observations).
- Diagnostic presentation grants no execution or replay controls.
- No new TTL, cleanup scheduler or deletion authority.
- [Noninterference](../../documentation/lanes/operators.md#retained-diagnostics-noninterference) prohibits authorization-boundary diagnostic awaits, reentrant awaits, invented acknowledgements, renewal, resurrection and speculative repair.
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) preserves published identity, historical artifacts and successful/uncertain effects.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback), [REQ-OPERATOR-084](#req-operator-084-activity-causal-diagnosis), [REQ-OPERATOR-108](#req-operator-108-accessible-activity-details-and-export)

**Verification:** Automated: [dispatcher-public-diagnostics.test.ts](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts); Manual: [Component diagnostics evidence review](../../documentation/lanes/operators.md#component-diagnostics-evidence-review)

**Status:** Implemented

---

<a id="req-operator-082-diagnostic-fence-noninterference"></a>
### REQ-OPERATOR-082: Diagnostic fence noninterference

**Intent:** Owners retain authoritative original-generation fence reasons without diagnostic capture changing execution outcomes or authority.

**Applies To:** User

**Acceptance Criteria:**

1. The authoritative fence and its closed operational reason commit atomically under the original generation before SDK release. <!-- @impl: src/operators/activity.ts::fenceDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC3 essential logging-OFF cancellation reason is readable before SDK cleanup completes) -->
2. Logging OFF suppresses detailed diagnostic capture, including optional transport details, without rejecting valid reports or suppressing essential fence state. <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-082: logging OFF suppresses safe transport details without rejecting reports or granting results) --> <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-049/078: one disabled logging setting suppresses execution diagnostics without changing fences or effects) --> <!-- @impl: src/operators/activity.ts::fenceDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC3 essential logging-OFF cancellation reason is readable before SDK cleanup completes) -->
3. Diagnostic observation, including optional recorder failure, preserves original results or thrown values, fencing, authority and uncertain-effect no-replay guarantees. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC2/3 optional recorder write failure preserves original %s outcome and essential fence) -->
4. Capturing error metadata never invokes arbitrary error or transport getters. <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-082: diagnostic error capture refuses unsafe transport getters without exposing private exception content) --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError -->
5. Validated transport refusals and Root-owned closed SDK classifications remain visible after reconstruction without private exception content. <!-- @impl: src/operators/dispatcher-sdk-services.ts::sdkServiceFailure --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (rejected renewal with secret echoes has closed evidence and preserves saved auth) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (SDK admission conflicts preserve a private 409 without diagnostics when logging is OFF) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (complete SDK HTTP response is durable before delivery and reconciles exact SSE after reconstruction) --> <!-- @impl: web-ui/src/api/operator-diagnostics-wire.ts::diagnosticErrorSchema --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (reads a record detail with verified source links, bounded error lineage and uncertain affected effects without offering replay) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (rejects invalid or unknown transport metadata %j without exposing it or changing the Activity) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-090/081: authenticated installed callback failure logging=%s preserves cause and closed refusal evidence across reconstruction) --> <!-- @impl: src/operators/activity.ts::dispatcherDiagnosticReport --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: owner export retains safe originating transport refusal in event.error after successful recovery and reconstruction) --> <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-083: transport-only report with error kind %s survives reconstructed owner readback without invented exception evidence) -->
6. Diagnostic status classification distinguishes upstream from wrapper HTTP status and private inference HTTP409 from vendor/OAuth failure without guessing the conflict condition. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: compact OAuth diagnosis distinguishes upstream400 from wrapper403 and links safe retained evidence) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: a private inference conflict shows HTTP409 and safe recovery without claiming a vendor failure) -->
7. Child envelopes cannot assert Root-owned SDK classification. <!-- @impl: src/operators/activity.ts::dispatcherDiagnosticReport --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::runtimeSchema --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-090/081: authenticated installed callback failure logging=%s preserves cause and closed refusal evidence across reconstruction) --> Child SDK envelopes cannot assert Root-owned journal gate metadata or its public classification. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::runtimeSchema --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (child SDK envelopes cannot assert Root journal refusal classification) -->

**Constraints:**

- Version1 endpoint, selection/scan semantics, ten-second wait and64KiB response limit follow [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback) unchanged.
- Version2 authorization, selector rejection, no-store responses and sealed binding/high-water/epoch cursors follow the [API contract](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2).
- [Retention bounds](../../documentation/lanes/operators.md#retained-diagnostics-storage-bounds) govern allocation, reserved capacities, independent routine eviction and explicit exhaustion.
- [API paging](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2) preserves record/byte/deadline ceilings and progress for every valid retained record.
- Export only private-safe closed metadata and opaque digests under the [privacy/source contract](../../documentation/lanes/operators.md#source-owned-sdk-observations).
- Diagnostic presentation grants no execution or replay controls.
- No new TTL, cleanup scheduler or deletion authority.
- [Noninterference](../../documentation/lanes/operators.md#retained-diagnostics-noninterference) prohibits authorization-boundary diagnostic awaits, reentrant awaits, invented acknowledgements, renewal, resurrection and speculative repair.
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) preserves published identity, historical artifacts and successful/uncertain effects.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts)

**Status:** Implemented

---

<a id="req-operator-083-retained-diagnostic-readback"></a>
### REQ-OPERATOR-083: Retained diagnostic readback

**Intent:** Owners resume passive, bounded access to retained diagnostic evidence without mistaking retention loss or unavailable history for absence.

**Applies To:** User

**Acceptance Criteria:**

1. Finite, explicitly bounded history, reserved failure/terminal evidence and recorder health survive reconstruction, SDK retirement and result collection for the Activity’s retained lifetime. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC2/4/5 routine eviction preserves pinned originating failure and invalidates old epoch cursor) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC4/5 generic automatic collection preserves retained diagnostics) -->
2. Additive version2 GETs provide resumable retained metadata under authenticated binding/high-water cursors. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC5 sealed history cursor survives reconstruction and fencing but fixes high-water) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC3/5 passive v2 reads cannot reopen retired facets, consume results or replay uncertainty) -->
3. Deterministic overflow reports loss, preserving digests and retention-loss metadata. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC4/5 storage read failure is unavailable rather than empty complete history) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC2/4/5 routine eviction preserves pinned originating failure and invalidates old epoch cursor) -->
4. Version2 reads remain passive: no journal migration, backfill of historical bindings, opening retired SDK work, renewed authority, result consumption or uncertain-effect replay. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC3/5 passive v2 reads cannot reopen retired facets, consume results or replay uncertainty) -->
5. Version1 readback remains unchanged. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC4/5 generic automatic collection preserves retained diagnostics) -->
6. Missing storage or uncaptured legacy evidence never becomes zero loss or proof of absence. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC4/5 storage read failure is unavailable rather than empty complete history) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC4/7 uncaptured historical unknown state stays incomplete with platform-required capability) -->
7. One export action validates every part and cursor before one ordered download retaining loss and available record-level provenance; drift, invalid metadata, unavailable pages or cancellation produce no purportedly complete partial download. <!-- @impl: web-ui/src/api/operator-activities.ts::exportOperatorActivityDiagnostics --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::exportMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task116: one action retrieves sixteen parts and all 508 retained records in one ordered download) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task116: %s aborts traversal visibly without any partial download) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task116: leaving diagnostics aborts an in-flight traversal and ignores its late response) -->

**Constraints:**

- Version1 endpoint, selection/scan semantics, ten-second wait and64KiB response limit follow [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback) unchanged.
- Version2 authorization, selector rejection, no-store responses and sealed binding/high-water/epoch cursors follow the [API contract](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2).
- [Retention bounds](../../documentation/lanes/operators.md#retained-diagnostics-storage-bounds) govern allocation, reserved capacities, independent routine eviction and explicit exhaustion.
- [API paging](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2) preserves record/byte/deadline ceilings and progress for every valid retained record.
- Export only private-safe closed metadata and opaque digests under the [privacy/source contract](../../documentation/lanes/operators.md#source-owned-sdk-observations).
- Diagnostic presentation grants no execution or replay controls.
- Retained classifications follow [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference) AC2–3 and AC5–7, including original authority and logging-OFF suppression.
- No new TTL, cleanup scheduler or deletion authority.
- [Noninterference](../../documentation/lanes/operators.md#retained-diagnostics-noninterference) prohibits authorization-boundary diagnostic awaits, reentrant awaits, invented acknowledgements, renewal, resurrection and speculative repair.
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) preserves published identity, historical artifacts and successful/uncertain effects.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts)

**Status:** Implemented

---

<a id="req-operator-084-activity-causal-diagnosis"></a>
### REQ-OPERATOR-084: Activity causal diagnosis

**Intent:** Owners distinguish observed causes from evidence gaps through accessible Activity diagnostics without inventing originating failures.

**Applies To:** User

**Acceptance Criteria:**

1. The existing Activity surface presents the observed cause or precise evidence gap in plain language, last confirmed success, retained failed/unfulfilled transition, source/attempt distinctions, uncertainty without asserting earliest cause, affected effects and a safe next evidence action. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (requires correlated platform evidence for platform-only termination instead of inventing a JavaScript cause) -->
2. Without later productive work, a generic settlement wrapper cannot hide a concrete service/refusal cause. <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: an earlier citation failure followed by later work is continued, not recovered or a new fatal cause) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) -->
3. Default diagnostics show a concrete safe cause, next action and evidence control. <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: compact OAuth diagnosis distinguishes upstream400 from wrapper403 and links safe retained evidence) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: a private inference conflict shows HTTP409 and safe recovery without claiming a vendor failure) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (reads a record detail with verified source links, bounded error lineage and uncertain affected effects without offering replay) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084 AC3: opens retained operation evidence inside the selected operation without replay or execution) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (announces record-detail loading without replacing the retained timeline or Activity result) -->
4. Platform-only termination requires authoritative correlated platform evidence or an explicit missing-evidence classification. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (requires correlated platform evidence for platform-only termination instead of inventing a JavaScript cause) -->
5. Bounded metadata gaps alone never establish loss of separately stored protected runtime logs. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (exposes retained loss counters and unknown quantities instead of claiming a complete history or zero loss) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (presents SDK import pending after retirement honestly and never advertises a locally captured cause as host-persisted) -->
6. Later productive work establishes continuation, not recovery; cleanup alone is not productive work. <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (reports the current fence rather than a continued citation failure, optional fence event=%s) --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (keeps an unknown effect visible after later work and an execution fence) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: an earlier citation failure followed by later work is continued, not recovered or a new fatal cause) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) -->

7. Snapshot, fence, history and record timestamps use browser-preferred regional formatting and the saved timezone; machine-readable ISO instants remain unchanged. <!-- @impl: web-ui/src/lib/operator-time.ts::formatOperatorTimestamp --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084: regional diagnostic timestamps) -->

**Constraints:**

- Version1 endpoint, selection/scan semantics, ten-second wait and64KiB response limit follow [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback) unchanged.
- Version2 authorization, selector rejection, no-store responses and sealed binding/high-water/epoch cursors follow the [API contract](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2).
- [Retention bounds](../../documentation/lanes/operators.md#retained-diagnostics-storage-bounds) govern allocation, reserved capacities, independent routine eviction and explicit exhaustion.
- [API paging](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2) preserves record/byte/deadline ceilings and progress for every valid retained record.
- Export only private-safe closed metadata and opaque digests under the [privacy/source contract](../../documentation/lanes/operators.md#source-owned-sdk-observations).
- Diagnostic presentation grants no execution or replay controls.
- Status distinctions follow [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference) AC6; export validation follows [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback) AC7.
- No new TTL, cleanup scheduler or deletion authority.
- [Noninterference](../../documentation/lanes/operators.md#retained-diagnostics-noninterference) prohibits authorization-boundary diagnostic awaits, reentrant awaits, invented acknowledgements, renewal, resurrection and speculative repair.
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) preserves published identity, historical artifacts and successful/uncertain effects.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback)

**Verification:** Automated: [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts)

**Status:** Implemented

---

<a id="req-operator-108-accessible-activity-details-and-export"></a>
### REQ-OPERATOR-108: Accessible Activity details and export

**Intent:** Owners can inspect accessible retained diagnostic detail and export provenance, loss and capabilities without granting execution controls or inventing missing evidence.

**Applies To:** User

**Acceptance Criteria:**

1. Accessible timeline and detail views expose provenance, loss and capabilities. <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: compact OAuth diagnosis distinguishes upstream400 from wrapper403 and links safe retained evidence) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: a private inference conflict shows HTTP409 and safe recovery without claiming a vendor failure) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (reads a record detail with verified source links, bounded error lineage and uncertain affected effects without offering replay) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084 AC3: opens retained operation evidence inside the selected operation without replay or execution) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (announces record-detail loading without replacing the retained timeline or Activity result) -->
2. Bulk timeline, identifiers, correlation, SDK-import/retention and source versions stay in collapsed technical details; empty correlation and missing source versions are omitted. <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: empty correlation and missing source versions stay omitted when technical details are opened) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (labels all eighteen capture capabilities and Codeflare-derived SDK provenance without claiming historical qualification) -->
3. The user can explicitly open diagnostics from detail in one step; they remain open through elapsed time, focus and reconnect. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: keeps explicitly opened diagnostics visible across elapsed time, focus and reconnect) -->
4. Detail exposes the full Activity identity for copying. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: exposes full bounded multiline assessments and safe PR links without treating SDK release as physical cessation) -->

**Constraints:**

- Version1 endpoint, selection/scan semantics, ten-second wait and64KiB response limit follow [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback) unchanged.
- Version2 authorization, selector rejection, no-store responses and sealed binding/high-water/epoch cursors follow the [API contract](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2).
- [Retention bounds](../../documentation/lanes/operators.md#retained-diagnostics-storage-bounds) govern allocation, reserved capacities, independent routine eviction and explicit exhaustion.
- [API paging](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2) preserves record/byte/deadline ceilings and progress for every valid retained record.
- Export only private-safe closed metadata and opaque digests under the [privacy/source contract](../../documentation/lanes/operators.md#source-owned-sdk-observations).
- Diagnostic presentation grants no execution or replay controls.
- Status distinctions follow [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference) AC6; export validation follows [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback) AC7.
- No new TTL, cleanup scheduler or deletion authority.
- [Noninterference](../../documentation/lanes/operators.md#retained-diagnostics-noninterference) prohibits authorization-boundary diagnostic awaits, reentrant awaits, invented acknowledgements, renewal, resurrection and speculative repair.
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) preserves published identity, historical artifacts and successful/uncertain effects.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback)

**Verification:** Automated: [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx)

**Status:** Implemented

---

<a id="req-operator-095-current-parent-journal-evidence"></a>

### REQ-OPERATOR-095: Current parent journal evidence

**Intent:** Owners distinguish current Root accounting and model-permit evidence from SDK observations without inventing delivery or response history.

**Applies To:** User

**Acceptance Criteria:**

1. Known Root journal refusals retain `journal-unaccounted`, closed gate, unresolved/inspected counts, available offending-operation digest and original observed final receipt/phase correlation independently of SDK-origin capture or missing source revision. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::journalFailureSchema --> <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/081: %s permit cannot authorize another application delivery or final collection) -->
2. History, detail and export project the validated operation class from retained parent metadata independently of phase association. <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (projects only validated class from retained metadata %j) --> <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::projectDispatcherOperationEvidence --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062/083: unused delivery-bound permits retire not-sent without inventing model responses) --> <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/081: %s permit cannot authorize another application delivery or final collection) -->
3. History, detail and export project validated SDK HTTP permit state and send-claim count from retained parent metadata independently of phase association. <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::projectDispatcherOperationEvidence --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062/083: unused delivery-bound permits retire not-sent without inventing model responses) --> <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/081: %s permit cannot authorize another application delivery or final collection) -->
4. A model send claim is not delivery proof. <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084: current Root journal refusal and unassociated model permit remain useful without SDK provenance) -->
5. A retained `not-sent` terminal outcome is not a vendor response or receipt. <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::projectDispatcherOperationEvidence --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/062/083: unused delivery-bound permits retire not-sent without inventing model responses) --> <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata -->
6. Current Root accounting explanations and unassociated model permits are labelled as parent evidence, not SDK-origin or legacy SDK observations. <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084: current Root journal refusal and unassociated model permit remain useful without SDK provenance) -->
7. Technical details retain the closed Root accounting gate and affected-operation correlation. <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084: current Root journal refusal and unassociated model permit remain useful without SDK provenance) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084 AC3: opens retained operation evidence inside the selected operation without replay or execution) -->

**Constraints:**

- Existing diagnostic privacy, logging and noninterference fences remain unchanged.
- Absent parent metadata fields stay unknown; version2 reads do not backfill historical bindings.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-081](#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback), [REQ-OPERATOR-084](#req-operator-084-activity-causal-diagnosis), [REQ-OPERATOR-108](#req-operator-108-accessible-activity-details-and-export)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts)

**Status:** Implemented

---

<a id="req-operator-080-owned-dispatcher-lifecycle-readback"></a>
### REQ-OPERATOR-080: Owned Dispatcher lifecycle readback

**Intent:** Owners inspect durable Dispatcher lifecycle metadata without changing execution or mistaking incomplete evidence for a diagnosis.

**Applies To:** User

**Acceptance Criteria:**

1. Authenticated, account-owned reads return versioned parent lease/phase/bindings, bounded operation request/response correlations and distinct current host-attempt metadata. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: browser result stays owner-scoped even when another account knows the ID) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: application context joins only the original pending ACK and preserves opaque successor context) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-048: configured successor delays finish within the unchanged short admission and retain charged cache) -->
2. Compatible SDK readback returns bound submission/attempt/settlement metadata and attributed instance-wide canonical/tool/finish/output metadata. <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::readDispatcherSdkDiagnostics --> <!-- @impl: src/operators/dispatcher-public-diagnostics.ts::readPublicSdkDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (retains evidence across reconstruction and serves owner reads without child access or execution changes) -->
3. Exported snapshots exclude private content and expose only closed metadata and opaque correlations. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::readDispatcherSdkDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048: application context joins only the original pending ACK and preserves opaque successor context) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC2/4/5 detail returns retained failure capsule without private error or cache reads) -->
4. Unavailable, incomplete and changed-binding evidence remains explicit, without proving absent history or completion; charged retries do not determine logical-entry scan completeness. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::readDispatcherSdkDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a lost write response remains unknown even if application evidence claims deferred=%s) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (eight-item archived pages are exhaustive and preserve an unknown effect at its original ordinal) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-081: AC4/5 storage read failure is unavailable rather than empty complete history) -->
5. Caller SQL and selection parameters are rejected. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation) -->
6. Diagnostics reads do not consume execution results. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/041/080/083: cursor checkpoints survive passive cold reads and resume only original settlement) -->
7. A diagnostics-only cold wake neither recovers admission nor initializes, resumes or retires SDK work. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (retains evidence across reconstruction and serves owner reads without child access or execution changes) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/041/080/083: cursor checkpoints survive passive cold reads and resume only original settlement) -->

**Constraints:**

- Reads preserve authority, policy and deadlines; no admission/retry/effect grants.
- Normal-host evidence uses public SDK receipts/events/results and retained parent metadata bound to exact deployment/job.
- Private SDK SQL/attachments/replacement reader classes are not normal-host interfaces.
- Unsupported/unavailable history remains explicit, never emptiness proof.
- Historical facets remain retained without reconstruction/migration/startup handshake, never relabelled newly observed work.
- Parent scans: ≤1,024 metadata entries/eight highest logical ordinals; no response bodies/legacy migration or phase-derived SDK attempt IDs.
- Exports: 64 KiB, 32 recent batches, 64 selected lifecycle records; parent enumeration/SDK access share a10-second response-wait deadline.
- Exclude private bodies, raw errors, state/tool/output values; SHA-256 identifier correlations.
- Check installation/deployment/job binding before/after authorized SDK access; no inferred cross-object atomicity or single-read completeness.
- Omitted content, older records and chunked batches remain explicit gaps, never absence proof.
- No readback execution logs, reservations or lifecycle mutations.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics)

**Verification:** Automated: [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-public-diagnostics.test.ts](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts)

**Status:** Implemented

---

<a id="req-operator-079-shared-execution-diagnostic-control"></a>
### REQ-OPERATOR-079: Bounded execution diagnostic observations

**Intent:** Users receive private, bounded execution diagnostics that grant no additional authority.

**Applies To:** User

**Acceptance Criteria:**

1. Only strict private producer reports with closed failure evidence, fingerprints, validated optional transport metadata, counts and evidence flags enter parent-owned correlation without charging operations or granting result authority. <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-079: malformed transport metadata %# cannot enter owner diagnostics or change protected work) --> <!-- @impl: src/operators/dispatcher-diagnostic-wire.ts::producerDiagnosticSchema --> <!-- @impl: src/operators/activity.ts::dispatcherDiagnosticReport --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-078: producer diagnostics identify citation failure without charging, authority or private content) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-078: producer failure reports have an independent bounded budget without consuming execution authority) -->
2. Exact-submission SDK tool observations diagnose outcomes outside callback boundaries, including reset snapshots, without retaining private tool bodies or changing collection fences. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-078: observes domain SDK %s outside callback boundaries without private input or error content) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-078: reset observes exact-submission domain failure without retaining foreign tools or private content) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-079: requested reset overflow reports tool truncation without consuming completion or result authority) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-079: foreign reset overflow with parts-first=%s cannot truncate requested tool observations) -->
3. Failed-settlement fingerprints identify observed failures with opaque reason digests and closed public codes, without exposing reasons or granting recovery. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-078: SDK failure fingerprint identifies a public rejection without exposing the reason or granting recovery) -->
4. Response-tool observations expose bounded allowlisted argument shape, mark incomplete sampling and exclude private values or unknown names. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceResponseObservation --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (reconstructs fragmented SSE arguments and emits only allowlisted shape metadata) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (classifies malformed or non-object arguments without exposing their content: %s) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (marks call-cap overflow sampled and does not claim complete argument shape) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (marks %s sampling without inventing complete argument observations) -->

**Constraints:**

- Diagnostic privacy, trusted correlation and non-authorizing pipeline boundaries follow [REQ-OPERATOR-078](#req-operator-078-correlated-inference-pipeline-diagnostics).
- Producer bodies are limited to2048bytes per report.
- Each live generation permits2048 non-failed and64 failed producer reports independently of eight legacy reports.
- SDK tool observations use admitted `toolObservationLimit` under [REQ-OPERATOR-101](#req-operator-101-operator-budget-policy), default 8192, independently of charged-operation and result limits; opaque correlations remain private.
- Settlement fingerprints hash only the observed reason; readable codes require exact public implementation errors.
- Unknown/private suffixes never become bounded diagnostic error text.
- Bounded logging is best-effort, not guaranteed delivery; separate protected raw capture follows [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs).
- [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control) owns logging enablement and original admission.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-078](#req-operator-078-correlated-inference-pipeline-diagnostics), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-223: Operator-wide logging control

**Intent:** One saved choice controls execution diagnostics without affecting protected work or security audits.

**Applies To:** User

**Acceptance Criteria:**

1. One admitted operator logging setting suppresses all execution diagnostic channels together, preserving effects, original failures, result fences and independent security audits. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-049/078: one disabled logging setting suppresses execution diagnostics without changing fences or effects) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-079: the real Tail entrypoint honors logging=%s without forwarding private child records) --> <!-- @test: src/__tests__/lib/bedrock-native-diagnostics.test.ts (REQ-OPERATOR-079: disabled native logging preserves successful=%s provider completion) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (suppresses response-shape logs when the admitted logging setting is disabled) -->
2. One Enable logging checkbox saves the operator-wide boolean independently of installation restrictions. An omitted update preserves the saved choice; existing records with no choice default to enabled. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (loads logging=%s through the public client and saves the single execution-diagnostics checkbox) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (persists %s execution logging independently of installation restrictions and Environment limits) -->

**Constraints:**

- Changed-setting saves disable enabled installations for new runs until explicit re-enablement; effective no-ops preserve enablement.
- Admitted runs retain their original logging configuration; security audits remain independent.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [bedrock-native-diagnostics.test.ts](../../src/__tests__/lib/bedrock-native-diagnostics.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx)

**Status:** Implemented

---

<a id="req-operator-078-correlated-inference-pipeline-diagnostics"></a>
### REQ-OPERATOR-078: Correlated inference pipeline diagnostics

**Intent:** Explain observed pipeline outcomes without changing execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. Fresh and cached inference observations retain the same trusted correlation without changing response bytes or reservation accounting. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (correlates fresh and reconstructed cached %s inference without changing bytes or charging resend) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-078: classifies inference output overflow without private content, collection or replay) -->
2. Interceptor observations correlate route and gateway outcomes without exposing private content. <!-- @impl: src/llm-interceptor.ts::fetch --> <!-- @test: src/__tests__/llm-interceptor.test.ts (correlates %s while separating bounded privacy from protected original evidence) -->
3. Native-stream failures receive closed diagnostic classifications without changing unsuccessful completion. <!-- @impl: src/lib/bedrock-anthropic-native-adapter.ts::adaptBedrockAnthropicResponse --> <!-- @test: src/__tests__/lib/bedrock-native-diagnostics.test.ts (identifies %s while preserving failed completion and private content) -->
4. Settlement observations report the SDK outcome and assessment availability without authorizing completion. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (correlates admission SDK settlement assessment collection and honest cleanup state) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (logs failed SDK settlement and collection refusal without pretending cleanup or success) -->
5. Collection observations report the actual collection outcome without changing result availability. <!-- @impl: src/operators/activity.ts::collectBrowserResult --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (correlates admission SDK settlement assessment collection and honest cleanup state) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (logs failed SDK settlement and collection refusal without pretending cleanup or success) -->
6. Cleanup observations distinguish SDK bookkeeping release from physical cleanup status. <!-- @impl: src/operators/activity.ts::collectBrowserResult --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (correlates admission SDK settlement assessment collection and honest cleanup state) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (classifies cleanup failure then cleanup-only recovery without losing the immutable result) -->
7. Within authorized owner detail reads, bounded historical journal inspection and exact retained failed SDK projection classification perform no child I/O, replay or lifecycle mutation; ordinary cold-entry recovery and browser-index republishing remain separate under [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads) AC3. <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @impl: src/operators/activity.ts::inspectDispatcherJournal --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-063: owner inspection diagnoses an existing cached native error without replay or lifecycle mutation) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (owner read classifies retained %s without exposing content or restarting work) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (foreign failed settlement cannot create an owner failure classification) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-079: logging OFF suppresses retained SDK failure inspection without changing owner state) -->

**Constraints:**

- Existing diagnostic privacy and non-authorizing boundaries follow [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics).
- Correlation uses parent-owned Activity/generation, durable operation ordinal and validated request/response digests; metadata is closed categories, counts, bytes, durations and flags.
- Inference-attempt observations include admitted attempt limit, attempt index, charged count/ordinal and closed classification, never prompts or raw errors. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-078: inference attempts emit only closed metadata under logging=%s) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (REQ-OPERATOR-078: the attempt diagnostic wire accepts only safe counters and closed outcomes) -->
- Logging failures preserve response bytes, cached charges, original read errors, cancellation, authority, deadlines and lifecycle outcomes.
- Response commitment classifies the bounded reader's overflow as `body-limit`; other read failures remain `body-read`, without raw errors or body content.
- Owner inspection is read-only: ≤1,024 entries in32-record pages, ≤8 selected responses with matching stored digests; SSE sampling is ≤64KiB/256 final lines.
- SDK bookkeeping release never establishes physical cleanup or completion authority.
- Producer/SDK observations follow [REQ-OPERATOR-079](#req-operator-079-bounded-execution-diagnostic-observations); shared logging control follows [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts), [bedrock-native-diagnostics.test.ts](../../src/__tests__/lib/bedrock-native-diagnostics.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-077: Bounded producer readiness diagnostics

**Intent:** Explain observed producer readiness without changing result authority.

**Applies To:** User

**Acceptance Criteria:**

1. Exact-submission producer readiness observations appear as bounded, non-authorizing flags, counts and fixed categories in the existing trusted terminal diagnostic. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: readiness.v1 projects an exact producer snapshot without granting assessment authority) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: readiness.v1 terminal wire exposes trusted closed %s metadata without accepting a missing assessment) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: invalid readiness.v1 terminal wire cannot expose content or block validated collection) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: readiness.v1 logging outage preserves actual result and SDK release) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (REQ-OPERATOR-063: authentic failed finish emits undiscovered readiness but no assessment or effects) -->

**Constraints:**

- Allowlist: discovered/sealed booleans, target/decision/result/unknown-operation nonnegative safe-integer counts, ready/undiscovered/unknown-operation/incomplete-results/schema/oversized/emission categories.
- Readiness uses admitted readinessBytes/readinessObservationLimit (defaults4096bytes/256 observations); latest-valid exact-submission metadata survives compaction; replayed positions deduplicated. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: readiness.v1 caps observation work at32 without consuming result allowance) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: readiness.v1 survives compaction which omits earlier producer metadata) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: readiness.v1 replay cannot consume the observation allowance twice) -->
- Malformed/excessive metadata only truncates diagnostics; foreign records cannot affect requested observations or otherwise-valid assessment/collection/SDK release. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: invalid readiness.v1 %s cannot retain content or deny a valid assessment) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-063: foreign readiness.v1 records cannot create metadata or truncate exact metadata) -->
- Original authority, deadlines and page/record/result/operation/source bounds remain mandatory; diagnostic data is excluded from projected-result accounting.
- No bodies, assessments, prompts, tool content, raw errors, credentials or opaque identifiers; logging remains best-effort and never result/settlement authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [flue-native-cases.ts](../../src/__tests__/operators/fixtures/flue-native-cases.ts)

**Status:** Implemented

---

### REQ-OPERATOR-076: Bounded seal preflight diagnostics

**Intent:** Explain observed producer seal branches without changing result authority or lifecycle outcomes.

**Applies To:** User

**Acceptance Criteria:**

1. Exact-submission seal observations retain only the [closed preflight fields](../../documentation/lanes/operators.md#non-authorizing-dispatcher-diagnostics). <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 projects exact %s metadata without assessment authority) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 %s retains unknown counts as null not fabricated zero) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 exact reset association survives %s member order) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: foreign seal-preflight.v1 cannot consume exact observations or alter validated assessment) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (REQ-OPERATOR-076: authentic SDK emits seal observations across refused, ordinary, overflow and retry journeys) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (REQ-OPERATOR-076: authentic failed seal emits closed undiscovered preflight without effects or assessment) -->
2. Advancing updates retain the latest valid seal observation. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 keeps latest valid metadata across pages and replay without result accounting) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 survives reset omission of earlier metadata) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 retains latest valid observation when later metadata is invalid) -->
3. Replayed update positions cannot duplicate seal observations. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 keeps latest valid metadata across pages and replay without result accounting) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: distinct seal records count across resets while replayed positions do not) -->
4. Invalid seal metadata only marks diagnostic truncation. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: invalid seal-preflight.v1 %s cannot retain content or deny actual assessment) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 data-before-name overflow truncates only diagnostic work) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 never relaxes oversized actual assessment denial) -->
5. Seal observations have a separate admission cap from readiness metadata and result accounting. <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal-preflight.v1 limits32 observations separately from valid assessment and readiness) -->
6. Trusted terminal diagnostics report bounded seal fields without granting result authority. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-076: seal-preflight.v1 trusted terminal %s metadata cannot authorize missing assessment) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-076: invalid seal-preflight.v1 cannot expose private content or block validated collection) -->
7. Authorized collection remains available through diagnostic logger failure. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-076: seal-preflight.v1 logger outage preserves actual collection and SDK release) -->

**Constraints:**

- Separate `dispatcher-seal-preflight` channel; original readiness fields/categories and result authority unchanged.
- Exactly category, targetCount, decisionCount, operationCount, operationLimit, requiredOperationCount and sealed; closed categories and count bounds follow the linked contract. <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-076: seal metadata accepts configured %i capacity without granting assessment authority) -->
- Encoded value bytes and exact-submission observations use admitted `preflightBytes` and `preflightObservationLimit` capacities (defaults 4096 bytes and 256 observations), including explicit overrides under [REQ-OPERATOR-101](#req-operator-101-operator-budget-policy); invalid/excess metadata only truncates diagnostics.
- Diagnostic data is excluded from existing result-record accounting; page/record/result/source/operation bounds and authorization/revision/generation/deadline fences remain unchanged.
- No prompts, bodies, assessment values, tool payloads, raw errors, credentials or opaque identifiers; foreign records never affect exact observations.
- Best-effort terminal logging leaves collection and SDK release unchanged; missing metadata proves neither skipped sealing nor a historical cause.
- Ready sealing is not effects, finish, validated result, collection or cleanup; nullable producer counts are observations, never capacity reservations.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics)

**Verification:** Automated: [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [flue-native-cases.ts](../../src/__tests__/operators/fixtures/flue-native-cases.ts)

**Status:** Implemented

---

## Owned sessions, inert inputs and explicit persistence

<a id="req-operator-005-owned-operator-session-lifecycle"></a>
### REQ-OPERATOR-005: Owned operator session lifecycle

**Intent:** Session identity, ownership and authority remain durable and independently controllable.

**Applies To:** User

**Acceptance Criteria:**

1. Owned-session services preserve distinct activity, Codeflare session, Pi conversation and task identities. <!-- @impl: src/operators/owned-session.ts::OwnedOperatorSessionService --> <!-- @test: src/__tests__/operators/owned-session.test.ts (owned operator session service) -->
2. Session ownership and restrictions persist before startup. <!-- @impl: src/operators/owned-session.ts::OwnedOperatorSessionService --> <!-- @impl: src/operators/activity.ts::saveOwnedSession --> <!-- @test: src/__tests__/operators/owned-session.test.ts (owned operator session service) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003: instrumented activity state outcomes) -->
3. Lost startup responses reconcile against the same reservation, while uncertain configuration remains uncertain. <!-- @impl: src/operators/owned-session.ts::OwnedOperatorSessionService --> <!-- @impl: src/operators/owned-session-runtime.ts::ContainerOwnedSessionRuntime --> <!-- @test: src/__tests__/operators/owned-session.test.ts (owned operator session service) --> <!-- @test: src/__tests__/operators/owned-session-runtime.test.ts (REQ-OPERATOR-005: owned container runtime) -->
4. Stop affects only the owned session. <!-- @impl: src/operators/owned-session.ts::OwnedOperatorSessionService --> <!-- @impl: src/container/index.ts::stopOperatorSession --> <!-- @test: src/__tests__/operators/owned-session.test.ts (owned operator session service) --> <!-- @test: src/__tests__/operators/owned-session-runtime.test.ts (REQ-OPERATOR-005: owned container runtime) -->
5. Wake restores restrictions but requires same-human authority rebind. <!-- @impl: src/container/operator-context.ts::restoreOperatorContext --> <!-- @impl: src/container/operator-context.ts::bindOperatorAuthority --> <!-- @test: src/__tests__/container/operator-context.test.ts (operator container context) -->
6. Operator/operator and operator/human overlap cannot corrupt unrelated state or stop another activity. <!-- @impl: src/operators/owned-session.ts::OwnedOperatorSessionService --> <!-- @test: src/__tests__/operators/owned-session.test.ts (owned operator session service) -->
7. Before startup, the parent programmatically reconciles the verified human's bucket and passes fresh bucket-scoped credentials plus the applied managed-resource identity to the owned container. <!-- @impl: src/operators/session-bootstrap.ts::bootstrapOperatorSession --> <!-- @impl: src/operators/owned-session-runtime.ts::ContainerOwnedSessionRuntime --> <!-- @test: src/__tests__/operators/session-bootstrap.test.ts (REQ-OPERATOR-005: programmatic operator session bootstrap) --> <!-- @test: src/__tests__/operators/owned-session-runtime.test.ts (REQ-OPERATOR-005: owned container runtime) -->

**Notes:** Deployed stop and concurrency acceptance remain unverified; cancellation fences and SDK release do not establish physical cessation, as documented in [Verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:** Non-operator sessions remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception)

**Verification:** Automated: [owned-session.test.ts](../../src/__tests__/operators/owned-session.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [owned-session-runtime.test.ts](../../src/__tests__/operators/owned-session-runtime.test.ts), [operator-context.test.ts](../../src/__tests__/container/operator-context.test.ts), [session-bootstrap.test.ts](../../src/__tests__/operators/session-bootstrap.test.ts)

**Status:** Implemented

---

<a id="req-operator-021-structured-owned-pi-conversation"></a>
### REQ-OPERATOR-021: Structured owned Pi conversation

**Intent:** The host exposes one bounded, durable Pi SDK conversation per owned session.

**Applies To:** User

**Acceptance Criteria:**

1. The host manages one owned structured SDK conversation with stable operation IDs and its admitted managed or native inference selection. <!-- @impl: host/src/operator-pi.ts::OperatorPiConversation --> <!-- @impl: host/src/operator-pi-sdk.ts::createProvisionedOperatorPiFactory --> <!-- @test: host/__tests__/operator-pi.test.js (REQ-OPERATOR-021: creates once, persists exact identity and reopens only the recorded file) --> <!-- @test: host/__tests__/operator-pi-isolated-runner.test.js (REQ-OPERATOR-007/021/047: native root and actual approved children send the admitted Codex model at Low despite High options) -->
2. The bounded API supports private native authentication binding before session creation, prompt, follow-up, steer, pre-authorized native tools, observation and awaited cancellation. <!-- @impl: host/src/operator-pi-http.ts::OperatorPiHttpController --> <!-- @test: host/__tests__/operator-pi-http.test.js (REQ-OPERATOR-021: fixed ensure/send/observe/abort API omits the private session file) -->
3. Conversation intent persists before submission, and same-ID retries, including concurrent submissions, reconcile to one invocation. <!-- @impl: host/src/operator-pi.ts::OperatorPiConversation --> <!-- @test: host/__tests__/operator-pi.test.js (REQ-OPERATOR-021: concurrent same-ID submission reserves one prompt invocation) -->
4. Only the recorded session file and ID may reopen a conversation. <!-- @impl: host/src/operator-pi-sdk.ts::createProvisionedOperatorPiFactory --> <!-- @test: host/__tests__/operator-pi-sdk.test.js (REQ-OPERATOR-021: reopens only a canonical file inside the owned session directory) -->
5. Missing conversations and uncertain tool effects are neither replaced nor replayed. <!-- @impl: host/src/operator-pi-service.ts::createOperatorPiService --> <!-- @test: host/__tests__/operator-pi-service.test.js (REQ-OPERATOR-021: trusted config binds identity/root/profile and produces a ready service) -->
6. The Pi router authenticates its fixed bounded contract; foreign, expired or stale native bindings cannot create or revive usable inference. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/operator-pi-router.test.js (REQ-OPERATOR-021: router authenticates then forwards fixed Pi request bytes/query and response) --> <!-- @test: host/__tests__/operator-pi-isolated-runner.test.js (REQ-OPERATOR-021/047: native private bind precedes ensure, is bounded/idempotent, and rejects foreign or stale descriptors) -->
7. Ordinary PTYs and root execution remain unchanged. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/request-router.test.js (request router) --> <!-- @manual: Ordinary PTY coexistence acceptance -->

**Notes:** Tools use the admitted allowlist and owner authorization, without a separate interactive approval-pause protocol. Ordinary PTY/root behavior retains its independent [qualification obligation](../../documentation/lanes/operators.md#ordinary-pty-coexistence-acceptance).

**Constraints:**

- Unknown SDK effects are not replayed.
- Production Operator Pi sessions disable compaction. <!-- @impl: host/src/operator-pi-sdk.ts::createProvisionedOperatorPiFactory -->
- Wrapper stand-ins do not establish public-SDK compaction acceptance.
- Derived request authentication is private to the admitted runtime lifetime, never environment, disk, tools or durable metadata.
- A matching bind is idempotent and cannot renew authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-005](#req-operator-005-owned-operator-session-lifecycle)

**Verification:** Automated: [operator-pi.test.js](../../host/__tests__/operator-pi.test.js), [operator-pi-isolated-runner.test.js](../../host/__tests__/operator-pi-isolated-runner.test.js), [operator-pi-http.test.js](../../host/__tests__/operator-pi-http.test.js), [operator-pi-sdk.test.js](../../host/__tests__/operator-pi-sdk.test.js), [operator-pi-service.test.js](../../host/__tests__/operator-pi-service.test.js), [operator-pi-router.test.js](../../host/__tests__/operator-pi-router.test.js), [request-router.test.js](../../host/__tests__/request-router.test.js); Manual: [Ordinary PTY coexistence acceptance](../../documentation/lanes/operators.md#ordinary-pty-coexistence-acceptance)

**Status:** Implemented

---

<a id="req-operator-022-restricted-operator-container-lifecycle"></a>
### REQ-OPERATOR-022: Restricted operator container lifecycle

**Intent:** Restricted containers stop without ordinary persistence or an unverified upload claim.

**Applies To:** User

**Acceptance Criteria:**

1. Restricted shutdown may drain an accepted explicit upload but never starts ordinary bidirectional sync. <!-- @impl: entrypoint.sh::drain_operator_sync_shutdown --> <!-- @impl: src/container/index.ts::stopOperatorSession --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPERATOR-022: restricted shutdown drains only accepted explicit upload and never starts bisync) --> <!-- @test: src/__tests__/operators/owned-session-runtime.test.ts (REQ-OPERATOR-005: owned container runtime) --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPERATOR-022: real shutdown waits for accepted upload settlement or authority expiry) -->
2. A stop under valid authority drains explicit persistence. <!-- @impl: entrypoint.sh::drain_operator_sync_shutdown --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPERATOR-022: restricted shutdown drains only accepted explicit upload and never starts bisync) --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPERATOR-022: real shutdown waits for accepted upload settlement or authority expiry) -->
3. Expired authority blocks persistence before an upload is accepted. <!-- @impl: src/operators/activity.ts::prepareSync --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003: instrumented activity state outcomes) -->
4. Expired authority blocks persistence during shutdown drain. <!-- @impl: entrypoint.sh::drain_operator_sync_shutdown --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPERATOR-022: restricted shutdown drains only accepted explicit upload and never starts bisync) --> <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPERATOR-022: real shutdown waits for accepted upload settlement or authority expiry) -->
5. On graceful host shutdown, the host awaits owned SDK cancellation before exiting. A cancellation error is reported as uncertain, not as confirmed settlement. <!-- @impl: host/src/server.ts::shutdown --> <!-- @impl: host/src/operator-pi.ts::OperatorPiConversation --> <!-- @test: host/__tests__/operator-pi.test.js (REQ-OPERATOR-022 AC7: stop waits for owned SDK cancellation and active prompt settlement) -->

**Notes:** The shutdown and cancellation evidence boundary is documented in [Explicit scoped persistence](../../documentation/lanes/operators.md#explicit-scoped-persistence).

**Constraints:** Ordinary non-operator persistence remains unchanged.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-005](#req-operator-005-owned-operator-session-lifecycle), [REQ-OPERATOR-021](#req-operator-021-structured-owned-pi-conversation)

**Verification:** Automated: [entrypoint-shutdown.test.js](../../host/__tests__/entrypoint-shutdown.test.js), [owned-session-runtime.test.ts](../../src/__tests__/operators/owned-session-runtime.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [operator-pi.test.js](../../host/__tests__/operator-pi.test.js), [index.test.ts](../../src/__tests__/container/index.test.ts)

**Status:** Implemented

---

<a id="req-operator-020-operator-scoped-r2-interception"></a>
### REQ-OPERATOR-020: Operator-scoped R2 interception

**Intent:** Operator storage operations remain bound to admitted owner and activity scope.

**Applies To:** User

**Acceptance Criteria:**

1. Server-bind R2 reads, listing, writes and multipart operations to authorized owner/activity. Explicit Sync writes require a stripped internal operation identity, unexpired preparation, and exact prepared nonprivate keys or canonical nonempty keys beneath the operation's canonical activity-private prefix. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @impl: src/operators/activity.ts::authorizeSyncWrite --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-OPERATOR-004: operator restrictions precede egress and R2 credentials) -->
2. Unsupported copy, deletion and control operations are denied. <!-- @impl: src/operators/interception-policy.ts::decideOperatorStorage --> <!-- @test: src/__tests__/operators/interception-policy.test.ts (REQ-OPERATOR-004: shared operator restriction decisions) -->
3. Writes to sealed operations are denied. <!-- @impl: src/operators/activity.ts::authorizeSyncWrite --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003: instrumented activity state outcomes) -->
4. Existing managed-resource protections remain enforced. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-OPERATOR-004: operator restrictions precede egress and R2 credentials) -->

**Constraints:** Storage access cannot escape the admitted owner or activity scope.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception)

**Verification:** Automated: [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [interception-policy.test.ts](../../src/__tests__/operators/interception-policy.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts)

**Status:** Implemented

---

<a id="req-operator-023-explicit-operator-synchronization"></a>
### REQ-OPERATOR-221: Restricted operator container startup

**Intent:** Restricted containers start with admitted inputs rather than ordinary workspace initialization.

**Applies To:** User

**Acceptance Criteria:**

1. Restricted startup restores only approved inputs and uses the trusted admitted source; native startup needs no managed Gateway publication and keeps owned authentication files empty. <!-- @impl: entrypoint.sh::run_operator_startup --> <!-- @test: host/__tests__/entrypoint-operator-startup.test.js (REQ-OPERATOR-022: operator startup selects only restricted initialization) -->
2. Restricted startup never restores the ordinary whole home or starts baseline or periodic bidirectional sync. <!-- @impl: entrypoint.sh::run_operator_startup --> <!-- @test: host/__tests__/entrypoint-operator-startup.test.js (REQ-OPERATOR-022: operator startup selects only restricted initialization) -->

**Constraints:** Ordinary non-operator persistence remains unchanged.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-005](#req-operator-005-owned-operator-session-lifecycle), [REQ-OPERATOR-021](#req-operator-021-structured-owned-pi-conversation)

**Verification:** Automated: [entrypoint-operator-startup.test.js](../../host/__tests__/entrypoint-operator-startup.test.js)

**Status:** Implemented

---

### REQ-OPERATOR-023: Explicit operator synchronization

**Intent:** Scoped Sync now persists only declared canonical files from the human-readable Operators folder through idempotent requests.

**Applies To:** User

**Acceptance Criteria:**

1. Scoped Sync now accepts only canonical files beneath the owned Operator output root matching their declared exact size and hash; [REQ-OPERATOR-052](#req-operator-052-opaque-package-resources) AC6 excludes package resources and staging copies. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @impl: host/src/operator-sync-io.ts::OwnedOperatorSyncFiles --> <!-- @test: host/__tests__/operator-sync-io.test.js (REQ-OPERATOR-023: local adapter reads only exact regular non-symlink files beneath the owned root) -->
2. Scoped Sync now mirrors declared paths under the `Operators/` storage prefix and writes no implicit deletions. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @test: host/__tests__/operator-sync.test.js (REQ-OPERATOR-023: persists intent then uploads exact files and canonical manifest last) -->
3. Scoped Sync now publishes the canonical manifest in private Operator coordination metadata after all declared files. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @test: host/__tests__/operator-sync.test.js (REQ-OPERATOR-023: persists intent then uploads exact files and canonical manifest last) -->
4. Stable receipts reconcile identical sync requests, including concurrent identical requests without duplicate upload, while changed request reuse conflicts. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @impl: host/src/operator-sync-service.ts::ConfiguredCoordinator --> <!-- @test: host/__tests__/operator-sync.test.js (REQ-OPERATOR-023: concurrent same-operation requests upload once and reconcile the receipt) -->
5. Interrupted sync effects become unknown before any further writes. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @test: host/__tests__/operator-sync.test.js (REQ-OPERATOR-023: interrupted upload becomes unknown and is never automatically replayed) -->
6. The sync router authenticates requests before forwarding the fixed explicit-sync contract. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/operator-sync-router.test.js (REQ-OPERATOR-023: router authenticates before forwarding fixed explicit-sync requests) -->

**Constraints:** Unknown upload effects are not replayed.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-020](#req-operator-020-operator-scoped-r2-interception), [REQ-OPERATOR-022](#req-operator-022-restricted-operator-container-lifecycle)

**Verification:** Automated: [operator-sync-io.test.js](../../host/__tests__/operator-sync-io.test.js), [operator-sync.test.js](../../host/__tests__/operator-sync.test.js), [operator-sync-router.test.js](../../host/__tests__/operator-sync-router.test.js)

**Status:** Implemented

---

<a id="req-operator-024-independent-synchronization-verification"></a>
### REQ-OPERATOR-024: Independent synchronization verification

**Intent:** Uploaded output becomes durable only after bounded independent verification.

**Applies To:** User

**Acceptance Criteria:**

1. Durability requires independent reads bounded during stream consumption matching the sealed activity, session, operation, request and policy identity. <!-- @impl: src/operators/owned-session-production.ts::createOperatorSyncReader --> <!-- @impl: src/operators/activity.ts::prepareSync --> <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003: instrumented activity state outcomes) --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-OPERATOR-004: operator restrictions precede egress and R2 credentials) --> <!-- @test: src/__tests__/operators/sync-verification.test.ts (REQ-OPERATOR-024 AC1: production R2 reader bounds bytes while consuming) -->
2. Independent reads must match every declared file hash and size. <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-024 AC6: per-operation receipts remain independent of cleanup) --> <!-- @impl: src/operators/sync-verification.ts::verifyOperatorSync --> <!-- @test: src/__tests__/operators/sync-verification.test.ts (REQ-OPERATOR-024: independently verified sync bytes) -->
3. Upload completion seals the operation against further writes. <!-- @impl: src/operators/activity.ts::prepareSync --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003: instrumented activity state outcomes) -->
4. Missing, corrupt, expired or out-of-scope evidence fails verification. <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-024 AC6: per-operation receipts remain independent of cleanup) --> <!-- @impl: src/operators/sync-verification.ts::verifyOperatorSync --> <!-- @test: src/__tests__/operators/sync-verification.test.ts (REQ-OPERATOR-024: independently verified sync bytes) -->
5. Uploader timestamps alone are not durability evidence. <!-- @impl: src/operators/sync-verification.ts::verifyOperatorSync --> <!-- @test: src/__tests__/operators/sync-verification.test.ts (REQ-OPERATOR-024 AC5: a current uploader timestamp cannot replace a file manifest) --> <!-- @test: src/__tests__/operators/sync-verification.test.ts (REQ-OPERATOR-024: independently verified sync bytes) -->
6. Destruction status never proves upload; missing or uncertain per-operation receipts do not establish persisted output. <!-- @impl: src/operators/sync-verification.ts::verifyOperatorSync --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-024 AC6: per-operation receipts remain independent of cleanup) -->

**Constraints:** Fixture upload success is not durability evidence.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-023](#req-operator-023-explicit-operator-synchronization)

**Verification:** Automated: [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [sync-verification.test.ts](../../src/__tests__/operators/sync-verification.test.ts)

**Status:** Implemented

---

<a id="req-operator-050-generic-conductor-capability"></a>
### REQ-OPERATOR-050: Generic Conductor capability

**Intent:** Any admitted Conductor package can use a profile-neutral owned session without receiving parent authority.

**Applies To:** User

**Acceptance Criteria:**

1. The parent binds the Conductor to the exact activity generation, installation revisions, human expiry and cancellation state before every protected effect except cleanup-only stopping of its already-owned session; revocation never grants new work. <!-- @impl: src/operators/conductor-capability.ts::OperatorConductorCapability --> <!-- @test: src/__tests__/operators/conductor-capability.test.ts (generic installed Conductor capability) -->
2. The parent selects and owns the restricted session profile, bucket and fixed attachment destination; package input cannot replace them. <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @test: src/__tests__/operators/conductor-capability.test.ts (generic installed Conductor capability) --> <!-- @manual -->
3. Before Conductor work, the parent restores only immutable attachment bytes bound to the admitted digest and size, including any claimed packets. Changed or undeclared bytes cannot enter the reviewer session. <!-- @impl: src/operators/attachments.ts::projectOperatorAttachments --> <!-- @impl: src/operators/attachments.ts::persistApprovedPacketAttachment --> <!-- @impl: src/operators/activity.ts::saveApprovedPacketAttachment --> <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @impl: scripts/restore-operator-attachments.mjs::restoreOperatorAttachments --> <!-- @test: src/__tests__/operators/attachments.test.ts (operator opaque attachment ownership) --> <!-- @test: src/__tests__/operators/approved-packet-storage.test.ts (REQ-OPERATOR-050/052: parent-owned immutable packet storage) --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-050/053: claimed parent packet crosses only the ordinary Host and sealed storage) --> <!-- @manual -->
4. For claimed packets, the parent compares requested initialization with the private current-generation Activity checkpoint before Pi startup. <!-- @impl: src/operators/activity.ts::getCurrentDriveCheckpointJson --> <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-050: claimed packet initialization requires its private Activity checkpoint) -->
5. Initialized Review tasks use restricted SDK file tools. Uninitialized generic tasks retain ordinary SDK file tools; their working directory is not filesystem confinement. Neither path is an operating-system sandbox, and the session interface grants no publisher credential. <!-- @impl: host/src/operator-pi-sdk.ts::createProvisionedOperatorPiFactory --> <!-- @impl: src/operators/conductor-capability.ts::OperatorConductorCapability --> <!-- @test: src/__tests__/operators/conductor-capability.test.ts (generic installed Conductor capability) -->
6. Synchronization seals exact declared outputs and requires independent verification before completion. <!-- @impl: src/operators/conductor-capability.ts::OperatorConductorCapability --> <!-- @test: src/__tests__/operators/conductor-capability.test.ts (generic installed Conductor capability) -->
7. Storage inspection is owner-scoped, canonical-path bounded and read-only. <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @test: src/__tests__/operators/conductor-capability.test.ts (generic installed Conductor capability) -->

**Notes:** See [claimed-packet initialization boundaries](../../documentation/lanes/operators.md#opaque-package-attachment-restore-req-operator-052) and [owned-session and resource acceptance](../../documentation/lanes/operators.md#owned-session-and-resource-acceptance).

**Constraints:**

- The resource/session interface grants no GitHub publisher credential.
- Packet, lane, finding, history and publication semantics are [Conductor-owned](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md).
- The production adapter retains fixed claim, packet-context and prior-publication validation.
- Claimed packets require the signed claim and drive, the fixed credential-free source Host task, conditional owner-bucket storage with exact readback or verified replay, and immutable Activity descriptors.
- Under [REQ-OPERATOR-005](#req-operator-005-owned-operator-session-lifecycle), owned-session reservation binds the request digest to the current attachment projection and denies later additions.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-005](#req-operator-005-owned-operator-session-lifecycle)

**Verification:** Automated: [Conductor capability](../../src/__tests__/operators/conductor-capability.test.ts), [attachment ownership](../../src/__tests__/operators/attachments.test.ts), [approved packet storage](../../src/__tests__/operators/approved-packet-storage.test.ts), [claimed packet restoration](../../src/__tests__/operators/conductor-production-packet.test.ts); Manual: [Owned-session and resource acceptance table](../../documentation/lanes/operators.md#owned-session-and-resource-acceptance)

**Status:** Implemented

---

<a id="req-operator-052-opaque-package-resources"></a>
### REQ-OPERATOR-052: Opaque package resources

**Intent:** Admitted packages may receive inert resources without gaining storage or path authority.

**Applies To:** User

**Acceptance Criteria:**

1. An admitted package may declare bounded generic resources; packages without resources retain existing behavior. <!-- @impl: src/operators/package-resources.ts::projectOperatorPackageResources --> <!-- @test: src/__tests__/operators/package-resources.test.ts (generic admitted Operator package resources) -->
2. The parent projects only digest-and-size-verified bytes from canonical declared paths. <!-- @impl: src/operators/package-resources.ts::projectOperatorPackageResources --> <!-- @impl: src/operators/package-resources.ts::verifyOperatorPackageResourceProjection --> <!-- @test: src/__tests__/operators/package-resources.test.ts (generic admitted Operator package resources) -->
3. Activity-owned resource persistence remains inert and non-authoritative. <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity --> <!-- @impl: src/operators/activity.ts::savePackageResources --> <!-- @impl: src/operators/activity.ts::getPackageResources --> <!-- @test: src/__tests__/operators/package-resources.test.ts (generic admitted Operator package resources) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains exact admitted resource bytes across Activity reconstruction and refuses another artifact) -->
4. Verified resources are available before package work starts. <!-- @impl: src/container/index.ts::configureOperatorResources --> <!-- @impl: src/operators/package-resources.ts::verifyOperatorPackageResourceProjection --> <!-- @impl: scripts/materialize-operator-inputs.mjs::materializeOperatorInputs --> <!-- @impl: entrypoint.sh::run_operator_startup --> <!-- @test: src/__tests__/operators/owned-session-runtime.test.ts (REQ-OPERATOR-005: owned container runtime) --> <!-- @test: host/__tests__/operator-review-startup.test.js (REQ-OPERATOR-021: stages the approved packets/resources at the actual restricted Pi paths before readiness) --> <!-- @manual -->
5. Missing, oversized, path-escaping, symlinked or digest-mismatched resources fail closed before package work starts. <!-- @impl: src/operators/package-resources.ts::verifyOperatorPackageResourceProjection --> <!-- @impl: scripts/materialize-operator-inputs.mjs::materializeOperatorInputs --> <!-- @impl: entrypoint.sh::run_operator_startup --> <!-- @test: src/__tests__/operators/package-resources.test.ts (generic admitted Operator package resources) --> <!-- @test: host/__tests__/operator-review-startup.test.js (REQ-OPERATOR-052 AC5: invalid inline resources leave no staged package input) --> <!-- @test: host/__tests__/operator-review-startup.test.js (REQ-OPERATOR-021: forged package resources cannot replace the approved reviewer instructions) --> <!-- @manual -->
6. Verified package resources and their staging copies never enter synchronized user storage. <!-- @impl: entrypoint.sh::run_operator_startup --> <!-- @impl: host/src/operator-sync-io.ts::OwnedOperatorSyncFiles --> <!-- @manual -->

**Notes:** See [owned-session and resource acceptance](../../documentation/lanes/operators.md#owned-session-and-resource-acceptance).

**Constraints:** Package resources grant no authority. Codeflare validates, stores and transports opaque bytes with their locator and integrity metadata; only package code interprets their application meaning.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation), [REQ-OPERATOR-050](#req-operator-050-generic-conductor-capability)

**Verification:** Automated: [package-resources.test.ts](../../src/__tests__/operators/package-resources.test.ts), [owned-session-runtime.test.ts](../../src/__tests__/operators/owned-session-runtime.test.ts), [operator-review-startup.test.js](../../host/__tests__/operator-review-startup.test.js), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts); Manual: [Owned-session and resource acceptance table](../../documentation/lanes/operators.md#owned-session-and-resource-acceptance)

**Status:** Implemented

---

<a id="req-operator-009-reusable-platform-interfaces-and-bounded-consumer-fixtures"></a>
### REQ-OPERATOR-009: Reusable platform interfaces and bounded consumer fixtures

**Intent:** Later operator implementations consume one versioned invocation contract without gaining business-workflow authority.

**Applies To:** User

**Acceptance Criteria:**

1. Version-1 direct, session and webhook invocation shapes are accepted without business-specific fields. <!-- @impl: src/operators/consumer-contracts.ts::invocationSchema = schemaVersion: z.literal(1), interfaceVersion: z.literal(1) --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
2. A changed source reference conflicts with the admitted invocation. <!-- @impl: src/operators/consumer-contracts.ts::reconcileOperatorConsumerInvocation --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
3. A changed revision digest conflicts with the admitted invocation. <!-- @impl: src/operators/consumer-contracts.ts::reconcileOperatorConsumerInvocation --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
4. A changed input digest conflicts with the admitted invocation. <!-- @impl: src/operators/consumer-contracts.ts::reconcileOperatorConsumerInvocation --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
5. A changed run identity conflicts with the admitted invocation. <!-- @impl: src/operators/consumer-contracts.ts::reconcileOperatorConsumerInvocation --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->

**Constraints:**

- [REQ-OPERATOR-219](#req-operator-219-operator-session-origin-helper) owns the separate inactive helper contract.
- Consumer compatibility grants no Review authority.
- Consumer compatibility grants no history authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-021](#req-operator-021-structured-owned-pi-conversation), [REQ-OPERATOR-024](#req-operator-024-independent-synchronization-verification), [REQ-OPERATOR-025](#req-operator-025-optional-encrypted-webhook-handoff), [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [consumer-contracts.test.ts](../../src/__tests__/operators/consumer-contracts.test.ts)

**Status:** Implemented

---

<a id="req-operator-037-bounded-operator-consumer-inputs"></a>
### REQ-OPERATOR-219: Operator session origin helper

**Intent:** The inactive session-origin validator binds consumer origin to the parent without authorizing production admission.

**Applies To:** User

**Acceptance Criteria:**

1. Operator-origin sessions cannot enter human admission recursively. <!-- @impl: src/operators/consumer-contracts.ts::validateOperatorSessionOrigin --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (binds session origin to the parent and denies operator recursion through human admission) -->
2. Operator session origin must match the parent activity. <!-- @impl: src/operators/consumer-contracts.ts::validateOperatorSessionOrigin --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (binds session origin to the parent and denies operator recursion through human admission) -->

**Constraints:** Session-origin validation is an inactive helper contract, not active human/session-admission acceptance.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-009](#req-operator-009-reusable-platform-interfaces-and-bounded-consumer-fixtures)

**Verification:** Automated: [consumer-contracts.test.ts](../../src/__tests__/operators/consumer-contracts.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-037: Bounded operator consumer inputs

**Intent:** Consumer-provided attachments and payloads remain bounded and carry no credentials.

**Applies To:** User

**Acceptance Criteria:**

1. Consumer invocations accept at most 16 attachments. <!-- @impl: src/operators/consumer-contracts.ts::attachments = .max(16) --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
2. Declared attachment bytes stay within the 8 MiB total limit. <!-- @impl: src/operators/consumer-contracts.ts::attachments.reduce = <= 8 * 1024 * 1024 --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
3. Attachment names are canonical non-path identifiers. <!-- @impl: src/operators/consumer-contracts.ts::parseOperatorConsumerInvocation --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
4. Credential-bearing consumer fields are rejected. <!-- @impl: src/operators/consumer-contracts.ts::parseOperatorConsumerInvocation --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->
5. Nested authority payloads are rejected. <!-- @impl: src/operators/consumer-contracts.ts::parseOperatorConsumerInvocation --> <!-- @test: src/__tests__/operators/consumer-contracts.test.ts (REQ-OPERATOR-009: reusable bounded consumer contracts) -->

**Constraints:**

- Consumer input cannot grant platform authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-009](#req-operator-009-reusable-platform-interfaces-and-bounded-consumer-fixtures)

**Verification:** Automated: [consumer-contracts.test.ts](../../src/__tests__/operators/consumer-contracts.test.ts)

**Status:** Implemented

---

<a id="req-operator-038-bounded-operator-consumer-fixtures"></a>
### REQ-OPERATOR-038: Bounded operator consumer fixtures

**Intent:** Small fixtures prove each reusable consumer seam without implementing private workflows.

**Applies To:** User

**Acceptance Criteria:**

1. A direct fixture proves bounded execution without a session. <!-- @impl: src/__tests__/operators/fixtures/platform-acceptance.ts::runDirectFixture --> <!-- @test: src/__tests__/operators/platform-acceptance-fixtures.test.ts (REQ-OPERATOR-009: platform acceptance fixtures) -->
2. A session fixture proves bounded owned-session execution. <!-- @impl: src/__tests__/operators/fixtures/platform-acceptance.ts::runSessionFixture --> <!-- @test: src/__tests__/operators/platform-acceptance-fixtures.test.ts (REQ-OPERATOR-009: platform acceptance fixtures) -->
3. A webhook fixture proves capability-authenticated handoff. <!-- @impl: src/__tests__/operators/fixtures/platform-acceptance.ts::runWebhookCallerFixture --> <!-- @test: src/__tests__/operators/platform-acceptance-fixtures.test.ts (REQ-OPERATOR-009: platform acceptance fixtures) -->
4. Fixture execution leaves local-review resources unchanged. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::buildReviewPacket --> <!-- @test: src/__tests__/operators/legacy-review-unchanged.test.ts (REQ-OPERATOR-009: unchanged canonical local-review resource) -->

**Constraints:**

- Consumer fixtures carry no credentials.
- Consumer fixtures carry no publisher authority.
- Consumer fixtures contain no private business workflow.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-009](#req-operator-009-reusable-platform-interfaces-and-bounded-consumer-fixtures), [REQ-OPERATOR-037](#req-operator-037-bounded-operator-consumer-inputs)

**Verification:** Automated: [platform-acceptance-fixtures.test.ts](../../src/__tests__/operators/platform-acceptance-fixtures.test.ts), [legacy-review-unchanged.test.ts](../../src/__tests__/operators/legacy-review-unchanged.test.ts)

**Status:** Implemented

---

## Webhook capabilities and edge handoff

<a id="req-operator-012-protected-operator-webhook-keys"></a>
### REQ-OPERATOR-012: Protected operator webhook keys

**Intent:** Retained parent-only webhook-key helpers protect optional key material without exposing it through ordinary projections.

**Applies To:** Admin

**Acceptance Criteria:**

1. The retained parent-only helper can generate an optional 256-bit per-operator webhook key. <!-- @impl: src/operators/registry.ts::rotateWebhookKey --> <!-- @impl: src/operators/protected-secrets.ts::createOperatorWebhookKey --> <!-- @test: src/__tests__/operators/webhook-key.test.ts (REQ-OPERATOR-012: optional per-operator webhook key) -->
2. Webhook-key rotation is revision-checked. <!-- @impl: src/operators/registry.ts::rotateWebhookKey --> <!-- @test: src/__tests__/operators/registry-webhook-key.test.ts (REQ-OPERATOR-012: encrypted registry webhook key rotation) -->
3. Only the winning mutation returns plaintext once to its parent caller; the administration/placement workflow remains inactive. <!-- @impl: src/operators/registry.ts::rotateWebhookKey --> <!-- @test: src/__tests__/operators/registry-webhook-key.test.ts (REQ-OPERATOR-012: encrypted registry webhook key rotation) -->
4. Normal projections expose neither webhook-key plaintext nor ciphertext. <!-- @impl: src/operators/registry.ts::rotateWebhookKey --> <!-- @test: src/__tests__/operators/registry-webhook-key.test.ts (REQ-OPERATOR-012: encrypted registry webhook key rotation) -->
5. Stale rotation or encryption failure preserves the prior revision and key. <!-- @impl: src/operators/protected-secrets.ts::createOperatorWebhookKey --> <!-- @test: src/__tests__/operators/registry-webhook-key.test.ts (REQ-OPERATOR-012: encrypted registry webhook key rotation) -->
6. Rotation replaces the stored webhook key without retaining the prior key in the Registry. <!-- @impl: src/operators/registry.ts::rotateWebhookKey --> <!-- @test: src/__tests__/operators/webhook-key.test.ts (REQ-OPERATOR-012: optional per-operator webhook key) -->

**Constraints:**

- Retained keys remain protected and absent from ordinary projections.
- Rotation has no production caller or shipped administration UX.
- Helper tests establish neither active placement nor deployed retired-key rejection. Rotation cannot invalidate a key copy previously returned to a caller.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration)

**Verification:** Automated: [webhook-key.test.ts](../../src/__tests__/operators/webhook-key.test.ts), [registry-webhook-key.test.ts](../../src/__tests__/operators/registry-webhook-key.test.ts)

**Status:** Implemented

---

<a id="req-operator-006-capability-authenticated-webhook-activity"></a>
### REQ-OPERATOR-006: Capability-authenticated webhook activity

**Intent:** External consumers start fixed activities and collect results without an independent execution identity.

**Applies To:** User

**Acceptance Criteria:**

1. Versioned webhook routes use distinct 256-bit capabilities for starting versus observing and redeeming terminal results. <!-- @impl: src/operators/activity.ts::startWebhook --> <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority) --> <!-- @test: src/__tests__/routes/operator-webhook.test.ts (routes fixed operations with exact response shapes, no-store and no token reflection) -->
2. Capability scope is fixed before issuance. <!-- @impl: src/operators/activity.ts::startWebhook --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority) -->
3. Concurrent start-capability consumers produce one winner. <!-- @impl: src/operators/activity.ts::startWebhook --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority) -->
4. Consuming a start capability durably queues execution. <!-- @impl: src/operators/activity.ts::startWebhook --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority) -->
5. Terminal failure, cancellation, expiry and supersession produce bounded results. <!-- @impl: src/operators/activity.ts::redeemWebhookResult --> <!-- @impl: src/operators/activity.ts::checkWebhookRead --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006: returns bounded terminal evidence for %s without rerunning work) -->
6. Valid result authority remains collectible after user JWT expiry or operator disablement without extending execution. <!-- @impl: src/operators/activity.ts::redeemWebhookResult --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority) -->
7. Lost terminal-result delivery remains consumed and never triggers execution rerun. <!-- @impl: src/operators/activity.ts::redeemWebhookResult --> <!-- @test: src/__tests__/operators/activity-state.test.ts (rereads identical immutable terminal bytes after lost delivery only with the original read capability) -->

**Constraints:**

- Capabilities are route-, activity-, operation- and purpose-bound.
- Capabilities do not renew human authority.
- Capabilities do not create an independent execution identity.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-018](#req-operator-018-request-attached-operator-orchestration)

**Verification:** Automated: [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [operator-webhook.test.ts](../../src/__tests__/routes/operator-webhook.test.ts)

**Status:** Implemented

---

<a id="req-operator-025-optional-encrypted-webhook-handoff"></a>
### REQ-OPERATOR-025: Optional encrypted webhook handoff

**Intent:** Webhook handoff protects capability delivery when an operator key is configured.

**Applies To:** User

**Acceptance Criteria:**

1. A configured optional operator webhook key protects handoff with authenticated encryption and bound context. <!-- @impl: src/operators/webhook-handoff.ts::createWebhookHandoff --> <!-- @test: src/__tests__/operators/webhook-handoff.test.ts (REQ-OPERATOR-025: optional encrypted webhook handoff) -->
2. Without a configured key, handoff permits the one-time token alone. <!-- @impl: src/operators/webhook-handoff.ts::createWebhookHandoff --> <!-- @test: src/__tests__/operators/webhook-handoff.test.ts (REQ-OPERATOR-025: optional encrypted webhook handoff) -->
3. Unencrypted handoff emits a dispatch-visibility warning. <!-- @impl: src/operators/webhook-handoff.ts::createWebhookHandoff --> <!-- @test: src/__tests__/operators/webhook-handoff.test.ts (REQ-OPERATOR-025: optional encrypted webhook handoff) -->
4. Configured encryption failure never silently downgrades to unencrypted handoff. <!-- @impl: src/operators/webhook-handoff.ts::createWebhookHandoff --> <!-- @test: src/__tests__/operators/webhook-handoff.test.ts (REQ-OPERATOR-025: optional encrypted webhook handoff) -->
5. Webhook tokens and keys stay out of logs and candidate-controlled steps. <!-- @impl: src/operators/webhook-handoff.ts::createWebhookHandoff --> <!-- @test: src/__tests__/operators/webhook-handoff.test.ts (REQ-OPERATOR-025: optional encrypted webhook handoff) -->

**Notes:** The handoff builder has no production publisher caller; its secret-safety tests qualify the helper, not active dispatch. Public-host callback acceptance in both handoff modes remains unverified; handoff behavior is documented in [Webhook capabilities](../../documentation/lanes/operators.md#webhook-capabilities).

**Constraints:** Handoff reveals no reusable execution credential.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-012](#req-operator-012-protected-operator-webhook-keys)

**Verification:** Automated: [webhook-handoff.test.ts](../../src/__tests__/operators/webhook-handoff.test.ts)

**Status:** Implemented

---

<a id="req-operator-026-managed-webhook-edge-bypass"></a>
### REQ-OPERATOR-026: Managed webhook edge bypass

**Intent:** Enterprise setup exposes only the capability-authenticated webhook path through Access.

**Applies To:** Admin

**Acceptance Criteria:**

1. Enterprise Access setup idempotently manages a narrow, higher-precedence bypass for the versioned operator webhook activity surface. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-OPERATOR-026: shows managed Webhook Endpoint Access bypass status only for enterprise Access) --> <!-- @impl: src/routes/setup/access.ts::upsertOperatorWebhookBypassAccessApp --> <!-- @test: src/__tests__/routes/setup/access.test.ts (REQ-OPERATOR-026: provisions a narrow operator-webhook bypass without changing host-wide or SilverBullet protection) --> <!-- @test: src/__tests__/routes/setup/access.test.ts (REQ-OPERATOR-026: idempotently updates the managed operator bypass app and policy) -->
2. Setup reports bypass provisioning failure. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-OPERATOR-026: shows managed Webhook Endpoint Access bypass status only for enterprise Access) -->
3. Setup attempts best-effort removal of an incomplete new bypass configuration; a failed rollback can leave that application present. <!-- @impl: src/routes/setup/access.ts::upsertOperatorWebhookBypassAccessApp --> <!-- @test: src/__tests__/routes/setup/access.test.ts (REQ-OPERATOR-026: removes a newly-created incomplete operator bypass and reports policy failure) -->
4. Bypass provisioning failure preserves all other Access protection. <!-- @impl: src/routes/setup/access.ts::upsertOperatorWebhookBypassAccessApp --> <!-- @test: src/__tests__/routes/setup/access.test.ts (REQ-OPERATOR-026: removes a newly-created incomplete operator bypass and reports policy failure) -->

**Constraints:** The bypass weakens no protection outside its exact versioned path.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity)

**Verification:** Automated: [EnvironmentAreaFields.test.tsx](../../web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx), [access.test.ts](../../src/__tests__/routes/setup/access.test.ts)

**Status:** Implemented

---

<a id="req-operator-029-capability-authenticated-webhook-edge"></a>
### REQ-OPERATOR-029: Capability-authenticated webhook edge

**Intent:** Users reach only the fixed enterprise webhook contract through the managed edge path.

**Applies To:** User

**Acceptance Criteria:**

1. Webhook-path requests reach the fixed Worker contract rather than the SPA fallback. <!-- @impl: wrangler.toml::run_worker_first --> <!-- @impl: src/index.ts::fetch --> <!-- @test: host/__tests__/wrangler-static-assets.test.js (REQ-AUTH-020 AC1, REQ-AUTH-022 AC7, REQ-OPERATOR-029 AC1: Worker-first asset routing) --> <!-- @test: src/__tests__/index.test.ts (REQ-OPERATOR-029: routes the public webhook family through Hono instead of SPA assets) -->
2. The Worker rejects invalid capabilities, methods, paths and non-enterprise requests. <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @test: src/__tests__/routes/operator-webhook.test.ts (rejects non-enterprise, missing capability, unknown paths, wrong methods and request bodies before activity RPC) -->
3. Webhook edge operations return fixed response shapes; status exposes only metadata and durable generation, never report bytes. <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @test: src/__tests__/routes/operator-webhook.test.ts (routes fixed operations with exact response shapes, no-store and no token reflection) --> <!-- @test: src/__tests__/routes/operator-webhook.test.ts (REQ-OPERATOR-029: terminal status wire response is metadata-only even when the internal projection includes report bytes) -->
4. Webhook edge responses are non-cacheable. <!-- @impl: src/routes/operator-webhook.ts::response --> <!-- @test: src/__tests__/routes/operator-webhook.test.ts (routes fixed operations with exact response shapes, no-store and no token reflection) -->
5. Repeated webhook requests are throttled before activity execution. <!-- @impl: src/routes/operator-webhook.ts::throttle --> <!-- @test: src/__tests__/routes/operator-webhook.test.ts (throttles repeated webhook requests before activity RPC) -->

**Constraints:** Edge access grants no identity outside the presented capability.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-026](#req-operator-026-managed-webhook-edge-bypass)

**Verification:** Automated: [wrangler-static-assets.test.js](../../host/__tests__/wrangler-static-assets.test.js), [index.test.ts](../../src/__tests__/index.test.ts), [operator-webhook.test.ts](../../src/__tests__/routes/operator-webhook.test.ts)

**Status:** Implemented

---

<a id="req-operator-031-non-consuming-webhook-observation"></a>
### REQ-OPERATOR-031: Non-consuming webhook observation

**Intent:** Users can observe pending webhook activity without consuming terminal result authority.

**Applies To:** User

**Acceptance Criteria:**

1. Status reads do not consume result authority. <!-- @impl: src/operators/activity.ts::getWebhookStatus --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority) -->
2. A not-ready result read does not consume result authority. <!-- @impl: src/operators/activity.ts::redeemWebhookResult --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-006/031: concurrent start yields one durable winner and observation preserves result authority) -->

**Constraints:** Observation cannot extend execution or capability expiry.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity)

**Verification:** Automated: [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts)

**Status:** Implemented

---

## Catalog, installation and invocation presentation

<a id="req-operator-008-enterprise-operator-administration-surface"></a>
### REQ-OPERATOR-008: Enterprise operator administration surface

**Intent:** Enterprise Administration opens the installed release catalog instead of the retired Gate 1 test editor, without granting authority through navigation.

**Applies To:** Admin

**Acceptance Criteria:**

1. The Enterprise Administration Operators link opens the Operator catalog; legacy Administration Operators bookmarks reach that same catalog instead of the old Endpoint URL editor. <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @impl: web-ui/src/App.tsx::App --> <!-- @test: web-ui/src/__tests__/components/AdministrationLayout.test.tsx (renders the %s navigation) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (opens the installed release catalog) -->
2. The catalog presents release registration, installation configuration, promotion and enablement as separate controls, with server-side grants rather than navigation as authority. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (REQ-OPERATOR-049) -->
3. Newly registered managed operators cannot start until separately approved and enabled. <!-- @impl: src/operators/registry.ts::registerManagement --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) -->
4. Conflicts require explicit reconciliation, and management mutations are never replayed automatically. <!-- @impl: web-ui/src/api/operator-management.ts::request --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (REQ-OPERATOR-049) -->
5. Enterprise admins reach the catalog through Administration, with mobile navigation below the header. <!-- @impl: web-ui/src/App.tsx::App --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (uses Enterprise Administration navigation for admins while preserving manager access) -->
6. Display names preserve verified package identity; an unavailable pin cannot borrow another release’s purpose. <!-- @impl: src/operators/registry.ts::getManagementReleases --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (projects the uniquely enabled pinned version rather than an arbitrary other release for multiple installations) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents first-party display names without replacing verified package identity or collapsing release details into status) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (does not rewrite package names according to repository identity) --> <!-- @manual: Verify an unavailable pin does not borrow another release's purpose. -->
7. Environment → Access & Identity owns global management eligibility and limits; installation permission presentation remains separately governed by REQ-OPERATOR-075. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (edits global eligibility alongside Access and Identity, not inside an operator) -->

**Constraints:**

- The catalog and its APIs are enterprise-only; SaaS has no legacy administration API.
- Secret readback is prohibited.
- The retired Gate 1 editor is not reinstated.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface), [REQ-OPERATOR-032](#req-operator-032-secret-safe-administration-readback)

**Verification:** Automated: [AdministrationLayout.test.tsx](../../web-ui/src/__tests__/components/AdministrationLayout.test.tsx), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

**Status:** Implemented

---

<a id="req-operator-049-operators-management-interface"></a>
### REQ-OPERATOR-049: Operators management interface

**Intent:** Authorized people manage and invoke operators from a separate responsive product area.

**Applies To:** User

**Acceptance Criteria:**

1. Operator management routes enforce management authorization independently of Administration navigation. <!-- @impl: src/routes/operator-management.ts::managementContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-049 AC1: management route denies self-nominated users outside global eligibility) -->
2. Catalog, registration, promotion, installation, grants and activity states expose no stored secrets. <!-- @impl: src/routes/operator-management.ts::presentInstallation --> <!-- @impl: src/operators/registry.ts::managementProjection --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-049 AC2: management registration, detail and catalog never return the stored GitHub credential) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-049 AC2: installed release and grant projections do not reveal stored credentials) -->
3. Detail leads with the uniquely enabled installed pin; ambiguous or unavailable pins remain distinguishable rather than borrowing another release. <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (REQ-OPERATOR-049: labels catalog enablement concisely for enabled and disabled operators) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (refreshes verified metadata for an older installed pin without changing its enablement) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (makes the installed version primary and updates the existing installation without creating another) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (reconciles a created but unpinned installation when %s without a duplicate or automatic enable) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (requires an explicit configuration choice when more than one is enabled) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (distinguishes an installed pin with unavailable release details from no installation) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (shows verified tag and publication time on installed and selectable versions while labelling legacy records honestly) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (projects the uniquely enabled pinned version rather than an arbitrary other release for multiple installations) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents the authored name, category and verified installed version in the catalog instead of an opaque release number) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (does not pretend an unverified installed version is a release number) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (offers each alternative version once with its description and publication date beside the choice) -->
4. Search filters as the person types without submission; stale responses cannot replace newer results. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/api/operator-management.ts::listManagedOperators --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents first-party display names without replacing verified package identity or collapsing release details into status) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (ignores late search responses when a newer search has already resolved) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (reveals Search beside Register, filters as the person types, and clears on close without a submit) -->  <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) -->
5. Operator ceilings remain editable separately from installation restrictions; changes disable installations without discarding saved policies. <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains limit ownership and resets inference to its default without changing other fields) --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: source default resets update only the selected ceiling or installation draft) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (edits the operator capability ceiling after registration without silently editing an installation or keeping it enabled) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (keeps saved missing grants, distinguishes unverified choices and shows local save feedback) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (explains global action limits and scope labels without raw capability keys or suggesting that an ID provisions resources) -->
6. Responsive controls retain focus and scrolling for long names and errors. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (retains the registration control and visible long error on a narrow viewport) --> <!-- @manual: Verify keyboard focus and scrolling on narrow and wide browser viewports. -->
7. Mobile sections remain horizontal and retain save feedback beside the action without silently enabling installations. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (confirms a restriction save beside its action without silently enabling the installation) -->

**Notes:** Guided-launcher acceptance remains separately qualified under [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation); component tests do not establish deployed [responsive/visual acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance).

**Constraints:**

- Server-policy ceilings apply.
- Automatic collection: [REQ-OPERATOR-098](#req-operator-098-automatic-owned-dispatcher-result-collection).
- Installed Gateway controls/Advanced drafts: [REQ-OPERATOR-075](#req-operator-075-installed-dispatcher-gateway-configuration) AC2–5.
- Operator-wide execution logging: [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control).
- Distinguish received-response ceilings/allowances from model-input limits. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains limit ownership and resets inference to its default without changing other fields) -->
- Capacity inputs: descriptive help, right-edge MDI autorenew icon; reset own approved default draft, never save or bypass ceilings. <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: $label exposes accessible help/default/reset and persists across reopening) -->
- Numeric controls: mobile/medium/wide-desktop columns 1/2/3. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @manual: Verify input/reset alignment and column count at narrow, medium and wide browser viewports. --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: source default resets update only the selected ceiling or installation draft) -->
- Operation capacity default/reset:1024; explain journal/headroom without completion guarantees. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains and persists operation budget independently then resets to 1024) --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-049: reset defaults remain subject to a lower inherited source ceiling) -->
- Submission attempts default/reset:1024; Save preserves inference/operation settings and admission pins. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: submission attempts %i persist independently and reset to 1024) -->
- Inference attempts default/reset:4; help explains initial attempts, optional retry costs and unchanged write fences. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: max inference attempts %i persist independently and reset to four) -->
- Concise Activate/Deactivate labels; standard spacing above logging. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @manual: Verify the repeat action and logging spacing on narrow and wide viewports after delivery. -->
- Administration typography for configuration descriptions/support text. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail -->
- Next-manual inference reuses installed-version card: white heading, muted model details, right-aligned selected-accent saved-status pill, no em dash. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (labels saved Native provider/model/reasoning as selection, not OAuth success, and preserves one collapsed inactive Gateway pair) --> <!-- @manual: Verify rendered hierarchy, status contrast, keyboard disclosure and narrow/wide layout after delivery. -->
- Links/disclosures use selected accent; warning/error/success semantics stay distinct. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail -->
- Catalog profile pills use selected theme accent; detail pills/muted catalog metadata retain their colors. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @manual: Run scripts/browser/check-operator-pill-colors.js in a real browser on the catalog and each profile's detail view under two selected accent themes; every returned color comparison must match. -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-046](#req-operator-046-explicit-release-promotion), [REQ-OPERATOR-107](#req-operator-107-exact-normal-dispatcher-activation)

**Verification:** Automated: [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-source-response-suite.tsx](../../web-ui/src/__tests__/operators/operator-source-response-suite.tsx), [operator-management-inference.test.tsx](../../web-ui/src/__tests__/operators/operator-management-inference.test.tsx); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

**Status:** Implemented

---

<a id="req-operator-058-guided-dispatcher-invocation"></a>
### REQ-OPERATOR-058: Guided Dispatcher invocation

**Intent:** Authorized owners enter the installed application's declared input and explicitly start its approved workflow; Root does not recognize application-specific fields or policy.

**Applies To:** User

**Acceptance Criteria:**

1. Guided preparation requires an invocation-eligible pinned Dispatcher installation, but no source Host selection or running user session/container; an empty session catalog does not prevent an authorized assessment. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (sends declared input unchanged even when it differs from legacy configuredRepository and never renders its start capability) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-058: AC1/3/6 empty catalog permits explicit %s input with no source or principal in preparation) --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (REQ-OPERATOR-058: AC1 native-enabled=%s preparation returns a bounded explicit-start capability without any source session) --> <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity -->
2. Input fields and validation come from the approved application schema, without Root-owned domain defaults or an Activity start on opening. <!-- @impl: web-ui/src/components/OperatorApplicationFields.tsx::OperatorApplicationFields --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-209: application-declared input is required and preserved, without a Renovate-specific form) -->
3. The launcher submits the entered input unchanged; application policy interprets it alongside the immutable saved configuration. <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (passes saved configuration to the actual application and survives reconstruction without retired registration authority) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (keeps reads independent of the write repository and does not treat input as a repository grant) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-209: application-declared input is required and preserved, without a Renovate-specific form) -->
4. An uncertain start blocks another start until the exact prepared activity has a known same-ID execution outcome reconciled by its owner; HTTP success with `unknown` or a list refresh does not clear uncertainty. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (does not allow another start after an uncertain response until the prepared activity is reconciled) -->
5. Failed preparation cannot be reconciled against a previous activity. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (does not reconcile failed preparation against an earlier accepted activity) -->

6. An application requiring no per-run fields can explicitly start with an empty input object while scheduling is OFF and no workspace is running. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-061: submits the ordinary configured invocation without requiring automatic runs or a workspace) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) -->
7. An unsupported installed application-control version exposes no launcher. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-014: an unsupported installed control contract cannot start work) -->

**Constraints:**

- The guided launcher cannot widen server-side invocation authority; opening or previewing it never starts work.
- Dispatcher preparation and child input require no source-session identity, generation or Host metadata.
- Native-enabled Dispatcher uses owner R2 configuration and SDK authentication; native-disabled inference uses its installation-selected Gateway route/reasoning without account-default substitution. <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @impl: src/operators/dispatcher-sdk-services.ts::readDispatcherSdkConfiguration --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (pins the saved built-in logical profile with zero Host catalog and no source-session descriptor) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (Native OFF ignores a foreign account default and retains the installation Gateway without Pi R2 access) -->
- Neither Dispatcher mode loads Pi extensions or starts a Pi session.
- Discovery and inference require no user-session creation, start, restart, warmup, live Pi process or additional persisted conversation.
- Missing owner, installation, policy, R2 or route authority fails closed without source/credential substitution; an empty user-session catalog is not an authority failure.
- Original admitted actor and prospective proofs remain immutable, with their existing authority fences; no current workspace or another session substitutes for them.
- Restricted Conductor authority cannot grant Dispatcher access; legitimate Conductor native authority remains unchanged. <!-- @test: src/__tests__/personal-pi-interception.test.ts (REQ-OPERATOR-058/047: actual Conductor parent grant refuses %s without broadening or retiring original authority) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission)

**Verification:** Automated: [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [operator-application-intake.test.tsx](../../web-ui/src/__tests__/operators/operator-application-intake.test.tsx), [generic-profile-admission.test.ts](../../src/__tests__/operators/generic-profile-admission.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [personal-pi-interception.test.ts](../../src/__tests__/personal-pi-interception.test.ts), [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts)

**Status:** Implemented

---

<a id="req-operator-073-installed-release-selection-and-first-installation"></a>
### REQ-OPERATOR-073: Installed release selection and first installation

**Intent:** The catalog distinguishes the installed release from other available versions without granting start authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. Detail defaults to the uniquely enabled installed release, with other versions and permissions secondary; multiple enabled configurations require explicit selection. <!-- @impl: src/operators/registry.ts::getManagementReleases --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (projects the uniquely enabled pinned version rather than an arbitrary other release for multiple installations) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (makes the installed version primary and updates the existing installation without creating another) -->
2. First installation pins an exact version without enabling it. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (offers guided first installation, pins the exact release, and never enables it automatically) -->
3. Reconciliation reuses an existing unpinned installation rather than creating another. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (makes the installed version primary and updates the existing installation without creating another) -->
4. Verified tag and publication time label available releases when retained, with a numeric ID fallback. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @manual -->

**Constraints:**

- Navigation and release selection never grant authority.
- Secret readback and the retired Gate 1 editor remain prohibited.
- Horizontal mobile sections remain explicit in [REQ-OPERATOR-049](#req-operator-049-operators-management-interface), and navigation below the header remains in [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

**Status:** Implemented

---

<a id="req-operator-075-installation-permission-choices-and-explanation"></a>
### REQ-OPERATOR-075: Installed Dispatcher Gateway configuration

**Intent:** Dispatcher Gateway settings save only eligible approvals and configuration without widening Native or global authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. A Dispatcher Gateway save atomically adds only selected eligible route/source/explicit-level approvals at operator and installation scope and saves installation defaults/configuration; refusal leaves all policies/configuration unchanged. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-075/045/068/070: atomic bounded Gateway approval) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-007/049/075: installed Dispatcher model settings) -->
2. Installed Dispatcher normal settings expose one Gateway-route dropdown, one Gateway-reasoning dropdown and one explicit save, without Pi reasoning overrides or duplicated inference permission editors. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (shows exactly one Gateway pair and explicit save, without Dispatcher Pi overrides or inference checkbox grids even in Advanced) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (opening and closing Advanced retains Gateway and numeric drafts and local resets without saving) -->
3. Collapsed Advanced retains technical capacities, source/inference limits, operation/attempt budgets, retry/timeouts and operator/installation advanced permissions, preserving independent saves, styles, help, default resets and Gateway/Advanced drafts across toggles and asynchronous selection readback. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (shows exactly one Gateway pair and explicit save, without Dispatcher Pi overrides or inference checkbox grids even in Advanced) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (opening and closing Advanced retains Gateway and numeric drafts and local resets without saving) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-075 AC5: a late Native status response collapses Gateway without resetting Gateway or Advanced drafts) -->
4. Gateway reasoning configuration is disclosed as independent of normal Dispatcher Native reasoning, without changing Native source authorization or saved R2 preferences. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-075/045/068/070: atomic bounded Gateway approval) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-007/049/075: installed Dispatcher model settings) -->
5. Stale/unavailable saved Gateway choices remain visible without substitution. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-075/045/068/070: atomic bounded Gateway approval) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-007/049/075: installed Dispatcher model settings) -->

**Constraints:**

- Restrictive-policy and original/current admission boundaries remain under [REQ-OPERATOR-014](#req-operator-014-restrictive-operator-policy) and [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission).
- Current verified catalog, Environment/manager authority, controls revision and operator/installation revision fences apply under [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation).
- Unrelated approvals, configuration and grants remain retained under [REQ-OPERATOR-068](#req-operator-068-scoped-restriction-controls) and [REQ-OPERATOR-070](#req-operator-070-installation-configuration-retention).
- Saves disable the selected installation; operator approval changes also disable and revision-bump other enabled installations, with separate revision-current re-enablement under [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation).
- Secret-safe readback and scheduling retain [REQ-OPERATOR-032](#req-operator-032-secret-safe-administration-readback) and [REQ-OPERATOR-061](#req-operator-061-authorized-application-triggers-and-coordination).
- Opening/changing selections never writes or enables; save errors follow the no-automatic-retry boundary in [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface) AC4.
- Dispatcher draft separation preserves Conductor's current restriction draft. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (preserves a Conductor restriction draft when changing Gateway reasoning and saving both edits) -->
- Global management eligibility and limits remain with Environment → Access & Identity under [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface) AC7, never widened by installation choices.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-management-inference.test.tsx](../../web-ui/src/__tests__/operators/operator-management-inference.test.tsx); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-224: Installation permission choices and explanation

**Intent:** Permission controls select existing authority without implying identity creation or resource provisioning.

**Applies To:** Admin

**Acceptance Criteria:**

1. Operator permission selectors use server-provided users and verified, issuer-bound group IDs, not free-text identities. Unresolved display names are not selectable. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: src/__tests__/operators/operator-access.test.ts (projects only verified configured identity options and authorized limits to eligible managers, not Access credentials) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (assigns only configured users, stable groups and supported limits without free-text identities) -->
2. Supported actions and resource limits are explained without implying provisioning. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @manual -->

**Constraints:**

- Existing restrictive, delegation and management revision guards remain in force.
- Global management eligibility and limits remain with Environment → Access & Identity under [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface) AC7, never widened by installation choices.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

**Status:** Implemented

---

<a id="req-operator-096-next-manual-dispatcher-inference-preview"></a>
### REQ-OPERATOR-096: Next-manual Dispatcher inference preview

**Intent:** The invoking user can inspect their saved next-manual-run selection without admitting work or mistaking selection for authentication success.

**Applies To:** User

**Acceptance Criteria:**

1. With optional installation context, existing options GET projects the current caller's next manual Dispatcher Native provider/model from saved settings, preserving exact-model → global → provider-default reasoning; without context, it returns caller-owned profile metadata, not installation eligibility. <!-- @impl: src/routes/operator-management.ts::manualInference --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-096 AC1/2/3/6: current caller next-manual-run inference options) -->
2. Contextual readback enforces independent invocation permission and current caller, owner, policy and installation guards without granting execution; it performs no credential read, authentication probe, OAuth refresh, inference or fabricated Activity admission. <!-- @impl: src/routes/operator-management.ts::manualInference --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-096 AC1/2/3/6: current caller next-manual-run inference options) -->
3. Options and the UI distinguish blocked, unconfigured and unavailable selections without substitution or fallback; Gateway reasoning configuration does not block an otherwise authorized Native R2 selection. <!-- @impl: src/routes/operator-management.ts::manualInference --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-096 AC1/2/3/6: current caller next-manual-run inference options) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-096 AC4/5/6/7: effective inference for your next manual run) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-096: Native Medium uses R2 reasoning without Gateway configuration or a separate selector) --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-007/096: Native inherits R2 reasoning %s independently of Gateway configuration) -->
4. The invoking owner's next-manual selection uses the installed-version card styling: neutral heading/model text and a separate selected-accent saved-status pill, never authentication or execution proof. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-096 AC4/5/6/7: effective inference for your next manual run) -->
5. Native preserves the existing Gateway route/reasoning pair collapsed and inactive, explicitly not used for the next manual run and not an automatic fallback, without introducing a separate Native reasoning override. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-096 AC4/5/6/7: effective inference for your next manual run) -->
6. Managed status reports the installation-selected route/reasoning pair, never account defaults, while retaining normal Gateway controls; provider-default reasoning remains distinct from Off. <!-- @impl: src/routes/operator-management.ts::manualInference --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-096 AC1/2/3/6: current caller next-manual-run inference options) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-096 AC4/5/6/7: effective inference for your next manual run) -->
7. Responses from an older installation context cannot replace the current next-manual-run selection or turn unsaved drafts into effective settings. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (ignores a previous installation response after the invoking context changes) -->

**Constraints:** This read-only preview does not expand existing inference, credential or execution authority.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection), [REQ-OPERATOR-032](#req-operator-032-secret-safe-administration-readback), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface), [REQ-OPERATOR-070](#req-operator-070-installation-configuration-retention), [REQ-OPERATOR-075](#req-operator-075-installation-permission-choices-and-explanation)

**Verification:** Automated: [operator-management-inference.test.ts](../../src/__tests__/routes/operator-management-inference.test.ts), [operator-management-inference.test.tsx](../../web-ui/src/__tests__/operators/operator-management-inference.test.tsx)

**Status:** Implemented

---

<a id="req-operator-066-verified-release-presentation"></a>
### REQ-OPERATOR-066: Verified release presentation

**Intent:** Verified release presentation preserves verified identity and caller authority.

**Applies To:** User

**Acceptance Criteria:**

1. Release choices show verified tags and UTC publication times; legacy gaps are labelled rather than inventing versions. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (shows verified tag and publication time on installed and selectable versions while labelling legacy records honestly) -->
2. Each alternative version appears once with its description and publication date. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (offers each alternative version once with its description and publication date beside the choice) -->
3. Uncertain promotion reconciles without duplicate installation or automatic enablement. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (reconciles a created but unpinned installation when %s without a duplicate or automatic enable) -->
4. Ambiguous enabled configurations require explicit selection. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (requires an explicit configuration choice when more than one is enabled) -->
5. Metadata refresh enriches an older pin without changing enablement. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (refreshes verified metadata for an older installed pin without changing its enablement) -->
6. Catalog enablement reads Enabled or Disabled. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (REQ-OPERATOR-049: labels catalog enablement concisely for enabled and disabled operators) -->

**Constraints:** Presentation cannot grant execution or management authority.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts)

**Status:** Implemented

---

<a id="req-operator-067-verified-catalog-identity-and-search"></a>
### REQ-OPERATOR-067: Verified catalog identity and search

**Intent:** Verified catalog identity and search preserves verified identity and caller authority.

**Applies To:** User

**Acceptance Criteria:**

1. Authored package names remain unchanged by Renovate-specific naming heuristics. Displayed verified source/repository identity remains distinct from the name and category, preventing a package name from substituting for provenance. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (does not rewrite package names according to repository identity) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents the metadata package name unchanged even for the historical first-party Dispatcher) -->
2. Catalog keeps purpose, version, publication and status distinct from technical identity. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents first-party display names without replacing verified package identity or collapsing release details into status) -->
3. Search is revealed beside Register and clears on close without submission. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (reveals Search beside Register, filters as the person types, and clears on close without a submit) -->
4. Category presentation does not replace verified package identity. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) -->

**Constraints:** Presentation cannot grant execution or management authority.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx)

**Status:** Implemented

---

<a id="req-operator-068-scoped-restriction-controls"></a>
### REQ-OPERATOR-068: Scoped restriction controls

**Intent:** Scoped restriction controls preserves verified identity and caller authority.

**Applies To:** User

**Acceptance Criteria:**

1. Capability ceiling edits preserve installation policies and disable existing enablement. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (edits the operator capability ceiling after registration without silently editing an installation or keeping it enabled) -->
2. Saved missing grants remain distinguishable from unverified choices, with local save feedback. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::GrantFields --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (keeps saved missing grants, distinguishes unverified choices and shows local save feedback) -->
3. Global limits use human scope labels; choosing an ID does not provision resources. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::ManagementAccessPanel --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (explains global action limits and scope labels without raw capability keys or suggesting that an ID provisions resources) -->
4. Source and technical identity stay outside restriction edits. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) -->
5. Realm remains compatibility metadata, not a registration choice, filter or permission boundary. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (does not present realm as a registration choice, catalog filter, or permission boundary) -->
6. Dispatcher has no resource profile; Conductor scope IDs select configured resources rather than provisioning profiles or an ad hoc launcher. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::ManagementAccessPanel --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-058: AC1/2 management opens a Dispatcher with native approval=%s and an empty session catalog without starting until explicit submission) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (explains that allowed scope IDs match requests rather than creating profiles) -->
7. Registration rejects blank limits. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (requires explicit usable registration limits before accepting a source) -->

**Constraints:** Presentation cannot grant execution or management authority.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx)

**Status:** Implemented

---

<a id="req-operator-070-installation-configuration-retention"></a>
### REQ-OPERATOR-070: Installation configuration retention

**Intent:** Restriction edits retain saved installation configuration.

**Applies To:** User

**Acceptance Criteria:**

1. Saving installation restrictions preserves saved unused configuration without requiring a JSON editor. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (keeps persisted configuration when saving restrictions, without an unused JSON editor) -->

**Constraints:** Restriction edits cannot enable an installation or expand caller authority.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-068](#req-operator-068-scoped-restriction-controls)

**Verification:** Automated: [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx)

**Status:** Implemented

---

## Owner-scoped observation and control

<a id="req-operator-027-owned-activity-user-surface"></a>
### REQ-OPERATOR-027: Owned activity user surface

**Intent:** Users observe and control owned activities without conflating execution, storage and collection outcomes.

**Applies To:** User

**Acceptance Criteria:**

1. The operator control remains accessible with zero activity. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) -->
2. The control distinguishes unread new summaries from working activity state. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-059: shows new summaries since last open and opening acknowledges only observed admissions) -->
3. The overview exposes only trusted pinned names and allowlisted admitted task coordinates. <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/operators/activity.ts::getBrowserSummary --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: projects only trusted pinned name and allowlisted admitted task coordinates) -->
4. Unknown activity values are never displayed as zero or offered replay. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: readable owned activity and bounded history) -->
5. The overview pages five owner-scoped entries at a time across at most 20 browsable summaries per operator, and navigates retained history without skips on updates. <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: retains at most 20 browsable summaries per operator without discarding owned results) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: retains only 20 per operator and pages by last seen ID across a new arrival and status update) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: readable owned activity and bounded history) -->
6. An expired or foreign cursor is rejected rather than silently omitting history. <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: exposes five owner-scoped entries and all-working count using a validated stable cursor) -->
7. The paged response counts persisted working owner activities, including those beyond the retained display index; pending boundary preparations without summaries contribute only when in the displayed projection. <!-- @impl: src/operators/registry.ts::upsertOwnedActivity --> <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: counts still-working activities after their historical rows leave the 100-entry index) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: recovers persisted working count beyond 1,000 historical summaries) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: exposes five owner-scoped entries and all-working count using a validated stable cursor) -->

**Notes:** Deployed 20-per-operator, second-account and other admission/isolation edge acceptance remains unverified. [Owned activity presentation](../../documentation/lanes/operators.md#owned-activity-presentation) distinguishes presentation and receipt evidence from settlement.

**Constraints:**

- Data routes are enterprise-only.
- Data routes are owner-scoped.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup)

**Verification:** Automated: [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts)

**Status:** Implemented

---

<a id="req-operator-085-evidence-qualified-sdk-release-observation"></a>
### REQ-OPERATOR-085: Evidence-qualified SDK release observation

**Intent:** Owners see confirmed Dispatcher SDK release without confusing it with physical cessation or new execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. Owner summary, detail, collection and retained overview report a matched Dispatcher SDK release as `cleanupStatus: released`. <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/operators/activity.ts::collectBrowserResult --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-085: confirmed SDK release is visible across owner projections and reconstruction) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-085: exact fenced SDK release remains known without restarting cancelled work) -->
2. Missing or mismatched release evidence leaves cleanup pending, or stopping during cancellation. <!-- @impl: src/operators/activity.ts::sdkCleanupReleased --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-085: unconfirmed cleanup preserves the immutable result without reporting release) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-085: mismatched %s cannot confirm SDK release) -->
3. The browser accepts released detail only with `sdkCleanupReleased: true`; server-confirmed summaries need no private SDK fields. <!-- @impl: web-ui/src/api/operator-activities.ts::getOperatorActivity --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: accepts confirmed SDK release without claiming physical cessation) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: rejects %s SDK release confirmation) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: accepts a server-confirmed released owner summary) -->
4. Released detail shows **SDK release confirmed** independently of execution and collection, never an unknown or physically stopped cleanup label. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: exposes full bounded multiline assessments and safe PR links without treating SDK release as physical cessation) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-085: renders confirmed SDK release without an unknown or stopped cleanup label) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-085: pending cleanup is not rendered as confirmed release) -->
5. Ordinary owner-detail cleanup refresh preserves newer execution/collection state, result bytes and unread-admission identity. <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @impl: src/operators/registry.ts::upsertOwnedActivity --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-085: owner detail reconciles the retained release summary without a new admission) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-085: delayed %s cannot regress concurrent %s) -->

**Notes:** Same-Activity hosted release readback remains unobserved. This does not equate SDK bookkeeping release with physical cessation or claim actual derived-SDK capture qualification ([verification boundaries](../../documentation/lanes/operators.md#verification-boundaries)).

**Constraints:**

- Release proof uses the existing current-generation or exact fenced-predecessor matcher with original input/artifact binding.
- Current-generation proof has no lease-status prerequisite.
- SDK release does not prove physical cessation; physical-cleanup observations remain independently unknown.
- Projection refresh introduces no admission, submission, effect replay, cleanup retry, deadline/authority renewal, journal migration or result consumption.
- Existing ordinary cold-entry recovery remains unchanged.
- Diagnostics v2 stays passive and manual.
- Enterprise-only, owner-scoped authorization and safe summary fields remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts)

**Status:** Implemented

---

<a id="req-operator-059-new-activity-observation"></a>
### REQ-OPERATOR-059: New activity observation

**Intent:** Owners notice new activity summaries since their last successfully acknowledged open without changing execution or collecting results.

**Applies To:** User

**Acceptance Criteria:**

1. Each new owned admission increases the unread count; status updates do not. <!-- @impl: src/operators/registry.ts::upsertOwnedActivity --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-059: counts only new admissions, resets through the observed revision and preserves later arrivals) -->
2. Opening the overview acknowledges only observed admissions for the authenticated owner, under CSRF protection; later admissions remain unread. <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @impl: src/operators/registry.ts::acknowledgeOwnedActivities --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-059: counts only new admissions, resets through the observed revision and preserves later arrivals) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-059: does not acknowledge an admission arriving during page construction) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-059: opening acknowledges only the authenticated owner through the observed sequence and requires CSRF) -->
3. The icon badge shows unread summaries rather than the working count. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-059: shows new summaries since last open and opening acknowledges only observed admissions) -->
4. Opening the overview clears successfully acknowledged unread without a button, result collection or replay. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-059: shows new summaries since last open and opening acknowledges only observed admissions) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-059: acknowledges the observed summary revision with authenticated CSRF POST) -->

**Constraints:** Activity state and the separate working count remain unchanged by acknowledgment.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads)

**Verification:** Automated: [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts)

**Status:** Implemented

---

<a id="req-operator-057-readable-owned-activity-results"></a>
### REQ-OPERATOR-057: Readable owned activity results

**Intent:** Owners can inspect complete Review and Dispatcher outcomes as selected readable fields in dropdown activity detail without exposing opaque result fields there.

**Applies To:** User

**Acceptance Criteria:**

1. Owned dropdown detail presents published Review reports as bounded readable fields, without raw API JSON or arbitrary result fields. <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: browser GET preserves original Review reports and settled Dispatcher assessment without collection) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: presents original Review lane findings and incomplete reports as readable evidence, not raw JSON) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: summarizes the actual Dispatcher assessment and rejects opaque result bytes) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: reads the cited Dispatcher compatibility assessment without equating safe with merge readiness) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: distinguishes unsafe assessment and refuses malformed or unreadable evidence) -->
2. Every published Review report, omission and finding remains represented beyond the former preview limits; fields outside the safe readable limit are explicitly marked unavailable. <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: presents every Review report, omission and finding without hiding later evidence) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: keeps early and late Review findings and omissions readable together) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: marks unreadable Review evidence explicitly without exposing unsafe text) -->
3. Detail distinguishes execution, cleanup, collection and explicit attention without turning stale observations into alerts. It retains safe progress and distinguishes pending, failed, unknown, unavailable, incomplete and already-collected outcomes without consuming result authority. <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: readable owned activity and bounded history) --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-057/048: progress and timestamps reflect admitted deliveries, not domain phases or pending polls) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (opens an in-app owner-scoped readable result, with diagnostics and a way back, without collecting or restarting) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: labels an old working observation as stale but reserves attention for an explicit signal) -->

4. Owned dropdown detail presents settled Dispatcher evidence as bounded readable fields, including an expandable full assessment, without raw API JSON or arbitrary fields. Text is inert; incomplete evidence is not an all-clear. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: exposes full bounded multiline assessments and safe PR links without treating SDK release as physical cessation) --> <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: summarizes the actual Dispatcher assessment and rejects opaque result bytes) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: reads the cited Dispatcher compatibility assessment without equating safe with merge readiness) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: distinguishes unsafe assessment and refuses malformed or unreadable evidence) -->

5. Even with logging OFF, run rows and detail show provider-specific recovery for validated native authentication failures instead of generic attention, without guessing current credential expiry. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (shows safe provider recovery with logging OFF while retaining failed execution state) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057 AC5: missing %s credentials replace generic attention in run row and detail) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-057 AC5: management explains missing %s credentials without generic attention) -->
6. Detail shows the nonsecret Native inference selection even with logging OFF. Managed selection may be present in the server projection without being rendered in detail. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (shows safe provider recovery with logging OFF while retaining failed execution state) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (reads pinned native selection and login recovery without an optional diagnostic report) -->
7. Detail omits source and session links when the authorized browser projection supplies neither. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057 AC7: source-less activity detail omits source and session links) -->

**Constraints:**

- Detail remains authenticated and owner-scoped under [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads).
- [REQ-OPERATOR-218](#req-operator-218-dispatcher-authentication-receipts-and-settlement) owns the evidence and retry boundaries for provider-specific recovery.
- `/operators` management detail renders authorized checkpoint/result JSON, not the dropdown's selected fields; equivalent client redaction is not guaranteed.
- Both surfaces retain server payload bounds, secret exclusion and tenant isolation; neither synthesizes nor exposes private source identity.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-218](#req-operator-218-dispatcher-authentication-receipts-and-settlement)

**Verification:** Automated: [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-218: Dispatcher authentication receipts and settlement

**Intent:** Verified native authentication failures remain recoverable without treating uncertain receipts as authority to settle, retry, or advance work.

**Applies To:** User

**Acceptance Criteria:**

1. Validated native authentication evidence survives live and cached receipts independently of optional logging. <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057 AC6/AC7 / 048: native top-level rejection remains visible with logging OFF and exact failed settlement (cached recovery: %s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-048/057: %s cannot establish definite failed-auth settlement) --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @impl: src/operators/dispatcher-sdk-services.ts::dispatcherSdkCredentials --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057 AC5/6: missing $selection.provider credential reaches owner recovery without settling a reserved operation) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057 AC6: an unavailable auth-file read is not diagnosed as missing native credentials) -->
2. Matching failed normal-SDK receipts settle pinned-provider authentication failure under current original authority only with no unresolved operations. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057 AC6/AC7 / 048: native top-level rejection remains visible with logging OFF and exact failed settlement (cached recovery: %s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-048/057: %s cannot establish definite failed-auth settlement) -->

**Constraints:**

- Native authentication failure details contain only PI_LOGIN_REQUIRED, missing/expired/rejected and provider ID.
- Authentication updates require successful R2 synchronization before explicit authorized retry; automatic restart and inference fallback remain prohibited.
- Foreign receipts, unresolved effects and unavailable observations retain uncertainty.
- Quota, managed-transport and private-refusal failures never establish personal authentication failure.
- Definite provider-authentication failure creates neither an assessment nor an automatic phase successor. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-048/057: historical non-application %s receipt closes authority without assessment or successor even with an empty journal) -->
- Verified failed-submission data may reach application policy without waiving native-login, authority or unresolved-effect fences.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts)

**Status:** Implemented

---

<a id="req-operator-212-reported-dispatcher-outcome-detail"></a>
### REQ-OPERATOR-212: Reported Dispatcher outcome detail

**Intent:** Owners can distinguish missing decisions from unreadable evidence and inspect reported outcome reasons without invented conclusions.

**Applies To:** User

**Acceptance Criteria:**

1. Owned dropdown Dispatcher detail distinguishes absent decisions from unreadable supplied decision content. <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: distinguishes absent decisions from unreadable content and shows the reported deferral reason) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: supplied unreadable decision and reason remain unavailable rather than absent) -->
2. Owned dropdown Dispatcher detail shows bounded application-reported outcome reasons, marking unreadable supplied reasons unavailable without exposing their content. <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: distinguishes absent decisions from unreadable content and shows the reported deferral reason) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: supplied unreadable decision and reason remain unavailable rather than absent) -->

**Constraints:**

- Detail remains authenticated, owner-scoped, bounded and secret-free; text is inert and arbitrary result fields and private source identity stay excluded.
- Reported reasons and absent decisions imply no generated assessment, execution authority, recovery authority or merge readiness.
- Existing native authentication, uncertain-effect and explicit-retry safeguards remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results)

**Verification:** Automated: [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx)

**Status:** Implemented

---

<a id="req-operator-040-owned-activity-control-presentation"></a>
### REQ-OPERATOR-040: Owned activity control presentation

**Intent:** Users can find and understand the owned activity control across dashboard and terminal layouts.

**Applies To:** User

**Acceptance Criteria:**

1. Without overflow, the dashboard header places the operator control after the user control and before Settings. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-OPERATOR-040 AC1: places the operator control between the user menu and settings in enterprise mode) --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-OPERATOR-040: Enterprise operator placement) -->
2. Without overflow, terminal headers place the operator control between VS Code and Storage. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-OPERATOR-040: Enterprise operator placement) -->
3. The panel is called “Operators” and opens from Profile when the toolbar control overflows. <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (moves Dashboard Operators into Profile when its measured header is compact) --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (moves VS Code, Operators, then Vault into Profile and restores them in reverse order) --> <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-040: presents concise Operators navigation with explicit refresh and dismissal) -->
4. Persistent Runs and Installed segments distinguish owned execution history from installations; contextual help explains one-time invocation and separately configured automatic runs. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-040: presents concise Operators navigation with explicit refresh and dismissal) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC1/8: keeps segments and nested navigation in the existing dialog without preparing work on opening) -->
5. Desktop and tablet render the activity control as an anchored popover. <!-- @impl: web-ui/src/styles/header.css::.operator-activity-panel --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (renders the panel outside the control so no filtered ancestor can contain it, anchored to the trigger) --> <!-- @manual: Owner verifies the opened overview remains anchored at desktop and tablet widths. -->
6. Mobile renders the activity control as a bottom sheet. <!-- @impl: web-ui/src/styles/header.css::.operator-activity-panel --> <!-- @manual: Owner verifies the opened overview is bottom-fixed at mobile width. -->
7. An ordinary unlocked open overview closes when the viewport width changes; a locked/pending overview remains open and is repositioned, preserving uncertain invocation state. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC6: pending %s retains review and prevents another launch or dismissal) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (closes on a width change so a measured layout cannot outlive the width it was measured at, but survives height-only resizes) -->

**Constraints:**

- Profile shows Operators only on overflow. Eligible workspace utilities overflow in the order VS Code, Operators, Vault and return in reverse. <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (moves VS Code, Operators, then Vault into Profile and restores them in reverse order) --> <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-OPERATOR-040: keeps Operators in the header but not in the Enterprise account menu) -->
- In Profile, the Operators icon and label align with the Usage row. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::renderTrigger --> <!-- @manual: documentation/lanes/terminal-and-ide.md#workspace-header-acceptance -->
- The control is enterprise-only. Route authorization remains under [REQ-OPERATOR-049 AC1](#req-operator-049-operators-management-interface).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Header.test.tsx](../../web-ui/src/__tests__/components/Header.test.tsx), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance), [Profile row alignment](../../documentation/lanes/terminal-and-ide.md#workspace-header-acceptance)

**Status:** Implemented

---

<a id="req-operator-042-activity-overview-sizing-follows-working-state"></a>
### REQ-OPERATOR-042: Activity overview sizing follows working state

**Intent:** Users can inspect operator activity without an oversized idle overview or losing access to active history.

**Applies To:** User

**Acceptance Criteria:**

1. An empty or single-completed-entry Runs overview uses content-sized compact presentation that accommodates the segment controls, search and footer without clipping. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown.operator-activity-panel --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (uses compact sizing for completed-only history) --> <!-- @manual: Verify compact content, segmented navigation and footer remain usable at desktop, tablet, and mobile viewports. -->
2. An overview with working activities or multiple retained entries, including completed-only history, and Installed, manual-review and run-detail views occupy a bounded panel of up to 60vh within the viewport. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown.operator-activity-panel--active --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/styles/header.css::.operator-activity-panel--active --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: overview changes only on manual refresh, not timer, focus or reconnect) --> <!-- @manual: Owner verifies the 60vh working height at desktop, tablet, and mobile viewports. -->
3. The bounded multi-entry overview scrolls its activity list while preserving accessible history and keyboard navigation. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown-body --> <!-- @impl: web-ui/src/styles/header.css::.operator-activity-list --> <!-- @manual: Owner verifies list scrolling at desktop, tablet, and mobile viewports. -->

**Constraints:**

- The responsive presentation rules of [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation) remain authoritative.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation)

**Verification:** Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

<a id="req-operator-086-dropdown-runs-and-installed-workspace"></a>
### REQ-OPERATOR-086: Dropdown Runs and Installed workspace

**Intent:** People inspect owned runs and visible installations inside the existing header dropdown without changing the surrounding dashboard or conferring new authority.

**Applies To:** User

**Acceptance Criteria:**

1. The existing Enterprise trigger opens the anchored dropdown with persistent Runs/Installed segments and nested back navigation. Preserve keyboard/outside dismissal, focus return, responsive bottom-sheet placement, and width-change dismissal; the navigation fence keeps locked/pending views open and repositions them on resize. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC1/8: keeps segments and nested navigation in the existing dialog without preparing work on opening) --> <!-- @manual: Operator dropdown visual acceptance -->
2. Runs and Installed present up to five entries per page through identical `LOAD 5 MORE` and `NEWER 5` navigation, including pages with no search matches. <!-- @impl: web-ui/src/components/OperatorActivityPages.tsx::OperatorActivityPages --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: %s uses identical five-entry navigation through every row and back) -->
3. Safe optional pinned-version and outcome-count metadata can accompany owner summaries without result-body fetching for each row. Missing metadata is unavailable, not zero; execution completion and merge outcomes remain distinct. <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-086 AC3: paging summary rows uses only summary and acknowledgement endpoints) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (projects pinned version and complete outcome quantities without exposing result bodies) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (does not manufacture outcome counts for missing, foreign or malformed result data) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (projects only completed application metadata through cold reconstruction and registry retention: %j) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (omits $name application metadata without fallback or lifecycle/result changes) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (omits metadata for nonobject application result %j) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (does not treat valid metadata as completion or authorization for %s application work) --> <!-- @impl: src/operators/browser-activity.ts::parseOperatorResultSummary --> <!-- @impl: src/operators/activity.ts::getBrowserSummary --> <!-- @impl: web-ui/src/api/operator-activities.ts::operatorActivitySummarySchema --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton -->
4. Detail exposes only validated repository, pull-request and comment links. Untrusted repository paths or opaque URLs never become links. <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: exposes full bounded multiline assessments and safe PR links without treating SDK release as physical cessation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: never creates external assessment links from an untrusted repository path or opaque URL) -->
5. Installed enumerates every installation the current verified human may invoke or manage in five-entry pages selected after grant filtering, including multiple configurations per operator and across operators. <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @impl: web-ui/src/api/operator-management.ts::listOperatorInstallations --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (enumerates every authorized installation in five-entry pages across operators without empty operator pages or skipped configurations) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (filters issuer-bound group visibility before the five-entry page: $issuer, groups=$groups) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (rejects a six-installation response rather than silently showing a different page size) -->

6. Run overview, detail and last-refresh timestamps use browser-preferred regional formatting and the saved IANA timezone, preserving native hour-cycle preferences and original instants; absent timezone uses browser defaults. <!-- @impl: web-ui/src/lib/operator-time.ts::formatOperatorTimestamp --> <!-- @impl: web-ui/src/lib/operator-time.ts::formatOperatorTime --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: regional run timestamps) -->

**Notes:** Component tests do not establish deployed responsive layout or rendered focus visibility; those remain separate acceptance boundaries in [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance).

**Constraints:**

- Existing owner isolation, enterprise gating, authenticated grants, CSRF, installation revisions, approved pins and input validation remain authoritative.
- Runs and Installed searches are page-local with explicit scope disclosure and uppercase Runs-only operator-filter labels. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: Installed search filters only the current page and survives empty matches, pagination and manual-review back navigation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: filters the visible page by operator independently of execution state) -->
- Page, query and filter context survive pagination, empty matches, segment switches, retries, details and manual-review returns. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: preserves current-page search and pagination when details return or no rows match) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2/10: retries an unavailable Installed page without losing its five-entry cursor or search) -->
- Invocation and management grants remain independent; globally ineligible managers cannot enumerate installations; platform-admin management visibility never implies invocation. <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps management visibility and invocation independent for %s) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (does not turn platform-admin management visibility into an invocation grant) -->
- Opaque pagination cursors identify the last returned installation, never its operator.
- Unknown, foreign and newly revoked installation cursors fail closed. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (rejects unknown, foreign and newly revoked installation cursors without leaking hidden records) -->
- Insertions do not skip original remaining installation identities. <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps original remaining installation identities reachable when another installation arrives between pages) -->
- No new scheduler, invocation schema, installation permission, default repository, global theme, imported font, dashboard shell or screenshot-coordinate positioning is introduced.
- Status/diagnostics reads do not start, restart, renew, replay or collect work.
- SDK release does not prove physical cessation.
- Existing catalog/management and full activity surfaces remain available; unsupported manual invocation is explained rather than invented.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-033](#req-operator-033-activity-surface-resilience), [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation), [REQ-OPERATOR-042](#req-operator-042-activity-overview-sizing-follows-working-state), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results), [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation)

**Verification:** Automated: [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-installations.test.ts](../../src/__tests__/routes/operator-installations.test.ts); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-099: Installed review, invocation and presentation

**Intent:** People review and start eligible installations explicitly while retaining invocation authority, uncertainty handling and accessible presentation.

**Applies To:** User

**Acceptance Criteria:**

1. Each installation preserves its own identity, pin and readiness. Disabled, unapproved, stale, unsupported or permission-limited installations cannot launch; sample inventory and Ready state are never fabricated. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC6: does not offer a usable launcher for installation state %j) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8: a stale or denied preview removes the launcher without preparing work) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (requires explicit operator and installation approval, persists restrictions and fences protected admission until re-enabled) -->
2. Top-right Dispatcher and Conductor badges explain the generic operator type, not the installed application’s tasks, without starting work. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC1/2: verified $profile defeats spoofed name $name and preserves real identity) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2/5: help closes on Escape before the dropdown, returns focus, and closes on outside tap without work) -->
3. Manual review reads the selected installation's current preview and displays its approved description, real version, package-declared input fields, effect disclosure and unchanged scheduling. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> Opening, switching segments and cancelling review do not prepare work. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC3: current preview version survives segment switching and cancellation without preparing work) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8: renders repository and numeric inputs only when the package declares them and sends them unchanged) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8/9: uses declared input and package disclosure without injecting the configured repository or touching scheduling) -->
4. Explicit Start one run uses the existing prepare/start contract once for the selected installation. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8/9: uses declared input and package disclosure without injecting the configured repository or touching scheduling) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: pending launch disables duplicate submission and navigation that would lose uncertain work) -->
5. Installed cards place the version beside the title and separate Run once from collapsed configuration; availability and automatic activation controls appear only in Administration. Compact themed layout, accessible focus and responsive recovery remain unchanged. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown.operator-activity-panel --> <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-run-search:focus-within --> <!-- @manual: Inspect Runs, detail, Installed and manual review on desktop, tablet, narrow and short viewports, including loading, empty, denied, stale, long-content and error states, search alignment, 20%-taller search fields with an inward focus outline and neither side clipped, general focus visibility, diagnostic section separation, adjacent record details, scrolling and unchanged surrounding UI. --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::Scheduling --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: explicitly saves supported scheduling with the current revision and unrelated configuration/policy preserved) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: lets a manager edit supported scheduling while the installation remains disabled) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: treats a stale scheduling save as unconfirmed and does not silently enable or replay it) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2: a changed revision at management read preserves configuration and never submits a scheduling save) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (rejects missing or stale revisions, unavailable choices and cross-scope authority with no partial policy or configuration changes) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC5: Configure is collapsed and independent of Run once; opening either disclosure starts no work) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2/5 /209 AC4: installed cards expose configuration and manual invocation, never availability or workspace plumbing) -->

6. Pending submission prevents duplicate work. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC6: pending %s retains review and prevents another launch or dismissal) -->
7. Before another launch, an uncertain start requires reconciliation with its exact prepared Activity, never an earlier Activity. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: a successful but unknown inspection cannot discard an uncertain start or authorize another launch) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: an uncertain start stays blocked until its exact prepared Activity can be inspected) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: failed preparation cannot borrow an earlier activity to authorize retry) -->

**Constraints:**

- Presentation retains compact monospace hierarchy, active accent and spacing tokens, desktop/tablet trigger anchoring, mobile safe-area padding, unchanged dashboard styling/structure, and unclipped search focus.
- Start capability bytes are never rendered or retained in UI state.
- No mutation is blindly replayed.
- All Constraints of [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace) apply unchanged here. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: Installed search filters only the current page and survives empty matches, pagination and manual-review back navigation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: filters the visible page by operator independently of execution state) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: preserves current-page search and pagination when details return or no rows match) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2/10: retries an unavailable Installed page without losing its five-entry cursor or search) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps management visibility and invocation independent for %s) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (does not turn platform-admin management visibility into an invocation grant) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (rejects unknown, foreign and newly revoked installation cursors without leaking hidden records) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps original remaining installation identities reachable when another installation arrives between pages) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards), [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace), [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-033](#req-operator-033-activity-surface-resilience), [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation), [REQ-OPERATOR-042](#req-operator-042-activity-overview-sizing-follows-working-state), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results), [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation)

**Verification:** Automated: [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-installations.test.ts](../../src/__tests__/routes/operator-installations.test.ts); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

<a id="req-operator-210-owner-authorized-application-state-recovery"></a>

### REQ-OPERATOR-210: Authorized application coordination recovery

**Intent:** An authorized manager can recover failed shared application coordination without deleting original execution evidence or granting new execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. Approved packages may declare bounded recovery labels, descriptions and an application key prefix; packages without that declaration gain no recovery control. <!-- @impl: scripts/operator-package/compiler.mjs::applicationMetadata --> <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (REQ-OPERATOR-210: preserves optional package-owned recovery metadata through compilation and acquisition) -->
2. Recovery preview requires current management authority and matching application/work-repository scope, classifies functional proof gaps independently of the previous actor, and exposes nonprivate coordination without prior private payloads. <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (B management discovers and releases a legacy head without a previous-owner scope anchor or private callback payload) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (B preview classifies unprovable legacy scope as evidence unavailable without authorizing its release) --> <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @test: src/__tests__/operators/application-recovery.test.ts (%s overlay is classified without foreign bytes) --> <!-- @test: src/__tests__/routes/operator-management-recovery.test.ts (denies %s before recovery) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s returns only the required %s category, never private evidence) -->
3. Scoped recovery requires matching original admission, unchanged versions, closed original authority and complete accounted no-write evidence, including supported historical formats. The caller need not be the original actor; absent optional SDK receipts or diagnostic bindings cannot invalidate qualifying proof. <!-- @test: src/__tests__/operators/application-execution.test.ts (management recovery uses the selected delivery while unrelated parent work is running, noWrites=%s) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (different requester obtains %s proof without access to private execution or archives) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (legacy %s automatic recovery requires a real closure time even when manual proof qualifies) --> <!-- @impl: src/operators/activity.ts::readRecoveryFacts --> <!-- @test: src/__tests__/operators/application-execution.test.ts (classifies %s without SDK receipt, mutation or new execution) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-210 AC3: logging=%s diagnostic binding=%s recovers the retained 42-operation failure without terminal SDK receipt or history mutation) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s cannot reset) -->
4. Recovery releases only selected safe claims as versioned vacancies for authorized fresh claimants, regardless of the previous actor. It preserves original execution/effect evidence and distinct requester/original provenance, never representing abandonment as SDK success or settlement. <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s shared null reset exposes vacancy to a fresh same-human Activity) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s %s proof separates automatic recovery from B explicit release and fresh claim) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (an authorized different manager releases shared coordination without A login and records both provenances) --> <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (resets a disabled approved installation, preserves origin/settings/ledger and replays without rewriting) --> <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (exposes only a non-null versioned vacancy to B, then supports B claim assertion and result CAS over A’s retained alias) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (does not treat an ordinary package-written reset marker as a Root-authorized vacancy) -->
5. Repeating the same recovery request returns its recorded result; changed input, newer claims, revoked authority or stale installation revisions cannot reset another state. <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (reconciles an applied reset after revision changes without resetting a newer claim) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s concurrent original-owner/new-owner claims elect one owner without exposing the loser’s history) -->
6. Package-declared recovery uses the same lock-reset icon button and hover/keyboard-accessible explanation in both surfaces: left of Run once in the installed card, right of Activate/Deactivate in Administration. Its preview opens below the actions; reset still requires explicit confirmation. <!-- @impl: web-ui/src/components/OperatorRecovery.tsx::OperatorRecovery --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx ($surface groups recovery beside the primary action when enabled=$enabled) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (%s previews read-only and confirms only exact eligible versions) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (%s omits undeclared recovery) --> <!-- @manual -->
7. Partial recovery reports each skipped record and its reason without treating it as reset. <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (reports partial application decisions and preserves every skipped original) -->

**Notes:** [Application recovery and hosted qualification](../../documentation/lanes/operators.md#application-recovery).

**Constraints:**

- Application code owns record meaning and recovery policy; Root provides only verified identity, original execution facts, atomic storage and generic rendering.
- Unknown writes, incomplete journals, unverified execution origin and active original authority remain protected; optional diagnostics and presentation metadata never authorize a reset.
- Different authorized actors alone do not block business coordination.
- Keep never-started retirement strict; abandonment cannot relabel started work, recreate a child, erase original evidence or introduce a replacement namespace.
- Fenced no-write eligibility for an unknown attempt requires explicit recovery.
- Automatic coordination cannot invent failed settlement; receipt-backed delivery or strict never-started proof and actual closure time remain required.
- Preview, cancel and reset never start a run or change scheduling, inference or installation settings.
- State pages and updates retain existing bounded transport limits without truncating the total recoverable work set.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace)

**Verification:** Automated: [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [registry-application-recovery.test.ts](../../src/__tests__/operators/registry-application-recovery.test.ts), [application-recovery.test.ts](../../src/__tests__/operators/application-recovery.test.ts), [operator-management-recovery.test.ts](../../src/__tests__/routes/operator-management-recovery.test.ts), [operator-configured-runs.test.tsx](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-209: Installed schema and scheduling safeguards

**Intent:** Installed input and scheduling controls preserve existing authorized contracts without enabling work implicitly.

**Applies To:** User

**Acceptance Criteria:**

1. Approved application metadata declares optional configuration schemas and scheduling pointers, never application predicates or Root-recognized Renovate fields or intent versions. Supported guided input schemas and existing styled scalar controls remain authoritative. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC6: does not offer a usable launcher for installation state %j) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8: a stale or denied preview removes the launcher without preparing work) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (requires explicit operator and installation approval, persists restrictions and fences protected admission until re-enabled) --> <!-- @impl: src/operators/application-configuration.ts::applicationSetting --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (application metadata, not %s identity or intent, exposes run settings) --> <!-- @impl: src/operators/distribution.ts::parsePinnedOperatorManifest --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-209/058: acquisition-normalized release exposes authenticated preview and saved scheduling without starting work) --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/application-configuration.test.ts (REQ-OPERATOR-014: resolves mutation resources only from a declared saved configuration path) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (requires an explicit saved write-repository selector while retaining authorized research) -->
2. Scheduling changes use the existing authorized, revision-checked management flow and preserve unrelated policy/configuration; unsupported or non-managed scheduling is explanatory, not a fake toggle. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::Scheduling --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: explicitly saves supported scheduling with the current revision and unrelated configuration/policy preserved) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: lets a manager edit supported scheduling while the installation remains disabled) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: treats a stale scheduling save as unconfirmed and does not silently enable or replay it) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2: a changed revision at management read preserves configuration and never submits a scheduling save) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (rejects missing or stale revisions, unavailable choices and cross-scope authority with no partial policy or configuration changes) -->
3. Saving configuration never silently enables a disabled installation. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-209 AC2/3: explicit quantity and unit Save preserves policy and unrelated configuration and disables) --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::Scheduling --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: explicitly saves supported scheduling with the current revision and unrelated configuration/policy preserved) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: lets a manager edit supported scheduling while the installation remains disabled) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: treats a stale scheduling save as unconfirmed and does not silently enable or replay it) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2: a changed revision at management read preserves configuration and never submits a scheduling save) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (rejects missing or stale revisions, unavailable choices and cross-scope authority with no partial policy or configuration changes) -->
4. Installed and Administration share duration input in hours, minutes or seconds that saves positive whole seconds and rejects out-of-range values. <!-- @impl: web-ui/src/components/OperatorRunSettings.tsx::createRunInterval --> <!-- @impl: web-ui/src/components/OperatorRunSettings.tsx::RunIntervalField --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-209 AC2: %i saved seconds round-trip as %s %s without rounding or implicit Save) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-209 AC2: invalid seconds quantity %j explains validation and cannot Save or Activate) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (REQ-OPERATOR-061: application-owned run settings switching automatic runs back on restores the saved interval rather than resetting it) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (REQ-OPERATOR-061: application-owned run settings reject invalid enabled interval %j without mutation) -->
5. Expanded Configure fieldsets have no visible border; keyboard-focus indicators remain. <!-- @manual -->

**Notes:** Installed configuration and its qualification boundaries are documented in [Configuration and activation](../../documentation/lanes/operators.md#configuration-and-activation).

**Constraints:**

- Start capability bytes are never rendered or retained in UI state.
- Metadata-driven fields retain separate Save/Activate/Deactivate, accessible scalar controls, unrelated configuration, and the interval while scheduling is OFF; no form framework, policy evaluator, or new scheduler is introduced.
- Save disables new runs pending explicit enablement and invalidates old callbacks.
- No mutation is blindly replayed.
- All Constraints of [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace) apply unchanged here. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: Installed search filters only the current page and survives empty matches, pagination and manual-review back navigation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: filters the visible page by operator independently of execution state) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: preserves current-page search and pagination when details return or no rows match) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2/10: retries an unavailable Installed page without losing its five-entry cursor or search) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps management visibility and invocation independent for %s) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (does not turn platform-admin management visibility into an invocation grant) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (rejects unknown, foreign and newly revoked installation cursors without leaking hidden records) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps original remaining installation identities reachable when another installation arrives between pages) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace), [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-033](#req-operator-033-activity-surface-resilience), [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation), [REQ-OPERATOR-042](#req-operator-042-activity-overview-sizing-follows-working-state), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results), [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation)

**Verification:** Automated: [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-installations.test.ts](../../src/__tests__/routes/operator-installations.test.ts), [configured activation](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

<a id="req-operator-041-owned-activity-browser-reads"></a>
### REQ-OPERATOR-226: Installed role and activation projection

**Intent:** Users distinguish authorized activation eligibility, saved configuration and observed schedule state.

**Applies To:** User

**Acceptance Criteria:**

1. Administration’s explicit Activate distinguishes pending, accepted and unconfirmed outcomes without automatic retry. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (REQ-OPERATOR-061 AC1/3/5: explicit installation Activate) -->
2. Installed role and activation eligibility come from authorized server metadata, never operator-name matching or management permission alone; approved disabled installations do not require aggregate enabled state for explicit Activate. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-061 AC1: a disabled approved installation retains advisory eligibility for explicit automatic activation, never implicit scheduling) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (saving the sole enabled configuration permits a fresh explicit enable-and-arm without a workspace) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-209 AC5: projects authorized $profile despite spoofed operator and manifest names) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-209 AC5: automatic activation eligibility is false for %s) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-209 AC5/6: rejects %s in the closed Installed wire) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-209 AC5: supported prospective eligibility does not depend on operator or manifest display names) -->
3. Saved configuration is not proof of an armed or running schedule. The owner’s activation projection distinguishes active, expired, inactive and unconfirmed registration; changed installation context cannot receive a late success. <!-- @impl: src/operators/application-schedule.ts::applicationScheduleStatus --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (an expired installation rearms from the same single Activate without toggling availability or requiring a workspace) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (pending activation cannot duplicate consent; a changed installation cannot receive its late success) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (unknown activation response %j is fenced until explicit refresh, never replayed) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (keeps the earliest surviving owner timer and distinguishes missing alarm from active consent) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (never refreshes original authority through live SSO and stops at the original deadline) -->

**Constraints:**

- Start capability bytes are never rendered or retained in UI state; no mutation is blindly replayed.
- Activation stays explicit and accessible, distinct from saving configuration; the Installed constraints in [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace) continue to apply.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards), [REQ-OPERATOR-216](#req-operator-216-explicit-application-schedule-activation)

**Verification:** Automated: [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [operator-installations.test.ts](../../src/__tests__/routes/operator-installations.test.ts), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts), [configured activation](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-041: Retired protected-write receipt reads

**Intent:** Users inspect original retired write receipts without widening authority, replaying effects or mistaking incomplete history for proof.

**Applies To:** User

**Acceptance Criteria:**

1. Result GETs expose original persisted protected-write response associations from the exact immediately retired cancel-requested or unknown intent4 lease. Receipt reconstruction performs no child/remote-source I/O, authority renewal or mutation; [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads) AC3 separately owns ordinary cold entry. <!-- @impl: src/operators/activity.ts::retiredEffectReceipts --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (archived comment and merge receipts retain exact identities across cold HTTP reads without contacting the job) -->
2. Receipt pages present stable, bounded original history with truthful completeness and unresolved-evidence states. <!-- @impl: src/operators/activity.ts::retiredEffectReceipts --> <!-- @impl: src/routes/operator-activities.ts::handleBrowserDetail --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (archived comment and merge receipts retain exact identities across cold HTTP reads without contacting the job) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (eight-item archived pages are exhaustive and preserve an unknown effect at its original ordinal) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (selection changes during archived storage reads discard the whole receipt page) -->
3. Receipt output includes only validated public effect identities, original pins and opaque identity hashes, never private payloads, headers, tokens or raw execution identities. <!-- @impl: src/operators/activity.ts::retiredEffectReceipts --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (archived comment and merge receipts retain exact identities across cold HTTP reads without contacting the job) -->
4. The strict client accepts the optional versioned receipt wire and rejects malformed claims. <!-- @impl: web-ui/src/api/operator-activities.ts::getOperatorActivity --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (accepts validated optional receipts without consuming or losing original result data) -->

**Notes:** Hosted attribution remains unverified: compare retained receipts with exact effects without restarting an Activity or replaying writes. [Owned activity presentation](../../documentation/lanes/operators.md#owned-activity-presentation) describes this non-executing boundary.

**Constraints:**

- Data routes are enterprise-only.
- Data routes are owner-scoped; receipt reads add no additional ownership restriction.
- Receipt reconstruction never migrates, replays, resolves, resumes, collects or changes journals, SDK storage, charges, lifecycle or execution fences.
- Separate cold-entry recovery and browser-index republishing from reconstruction; preserve original owner, generation, deadline and uncertainty fences without granting new protected work.
- Diagnostics-only reads never contact the SDK, recover, admit or replay work.
- Each receipt GET scans at most1,024 metadata entries and selects at most8 mutation responses; incomplete enumeration cannot claim complete attribution.
- Selection and integrity gaps fail closed; missing original responses, unknown/reserved writes and resolution-only records remain unresolved.
- Plain detail, collection and historical read contracts remain unchanged. <!-- @impl: src/routes/operator-activities.ts::handleBrowserDetail --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (completed archived result reads preserve exact stored result and collection state without reopening a job) -->
- Comment response-body digests identify returned text, not missing submitted request bodies; historical delivery hashes do not establish unavailable token-history equality.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads)

**Verification:** Automated: [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-227: Owned activity detail and result reads

**Intent:** Ordinary reads expose only owned activity information and may recover previously authorized work without creating a new Root admission.

**Applies To:** User

**Acceptance Criteria:**

1. Authenticated activity-detail requests expose only account-owned activities. <!-- @impl: src/routes/operator-activities.ts::owned --> <!-- @impl: src/routes/operator-activities.ts::browserDetail --> <!-- @impl: src/operators/registry.ts::listOwnedActivities --> <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation) -->
2. Authenticated result requests expose only account-owned activities, including the in-app result read. <!-- @impl: src/routes/operator-activities.ts::owned --> <!-- @impl: src/routes/operator-activities.ts::browserDetail --> <!-- @impl: web-ui/src/api/operator-activities.ts::getOperatorActivity --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: browser result stays owner-scoped even when another account knows the ID) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (reads owned result through the authenticated non-consuming GET) -->
3. Activity GETs cannot create a new Root admission, renew authority, replay effects or invoke explicit result collection. <!-- @impl: src/routes/operator-activities.ts::handleBrowserDetail --> <!-- @impl: src/operators/activity.ts::#reconcileNormalDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/069/078: cold GET %s adopts only the already-admitted normal job after a lost acknowledgement) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/069/078: a stale admitting generation cannot recover a successor or admit another job) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retired %s snapshot refuses execution without reopening the SDK or repairing stored evidence) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/069/078: cold result GET preserves normal abort intent and the original uncertain protected write) -->
4. A cold ordinary GET may wake recovery of the original persisted lease. Retired historical jobs remain local-only with no SDK lookup. <!-- @impl: src/operators/activity.ts::#reconcileNormalDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/069/078: cold GET %s adopts only the already-admitted normal job after a lost acknowledgement) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/069/078: a stale admitting generation cannot recover a successor or admit another job) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retired %s snapshot refuses execution without reopening the SDK or repairing stored evidence) -->
5. Successful ordinary cold reconciliation republishes the owned Activity's index under the original owner, generation, deadline and uncertainty fences. <!-- @impl: src/operators/activity.ts::#reconcileNormalDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-041/069/078: cold GET %s adopts only the already-admitted normal job after a lost acknowledgement) -->

**Notes:** Ordinary read and recovery behavior is documented in [Operator activities](../../documentation/lanes/api-reference.md#operator-activities).

**Constraints:**

- Data routes are enterprise-only and owner-scoped.
- Cold-entry recovery and index republication preserve original owner, generation, deadline and uncertainty fences.
- Diagnostics v2 reads only parent records. The legacy diagnostic path may read base storage of an already-bound compatible facet under its existing lease checks; neither path starts SDK execution or recovers, admits or replays work.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup)

**Verification:** Automated: [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-operator-036-owned-activity-user-mutations"></a>
### REQ-OPERATOR-036: Owned activity user mutations

**Intent:** Users mutate only their own activities through authenticated, non-replayed requests.

**Applies To:** User

**Acceptance Criteria:**

1. Authenticated cancellation requests affect only account-owned activities. <!-- @impl: src/routes/operator-activities.ts::owned --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: authenticated owned activity browser surfaces) -->
2. Browser activity-start requests require CSRF protection. <!-- @impl: src/routes/operator-activities.ts::requireMutationCsrf --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: authenticated owned activity browser surfaces) -->
3. Browser activity-start requests affect only account-owned activities. <!-- @impl: src/routes/operator-activities.ts::owned --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: authenticated owned activity browser surfaces) -->
4. Activity mutations are never replayed automatically. <!-- @impl: web-ui/src/api/operator-activities.ts::cancelOperatorActivity --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-036: failed activity mutations surface uncertainty instead of replaying) -->

**Constraints:**

- Mutation routes are enterprise-only.
- Mutation routes are owner-scoped.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts)

**Status:** Implemented

---

<a id="req-operator-033-activity-surface-resilience"></a>
### REQ-OPERATOR-033: Activity surface resilience

**Intent:** The owned-activity surface remains absent outside enterprise mode and usable across interaction states.

**Applies To:** User

**Acceptance Criteria:**

1. Non-enterprise mode renders no operator UI. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) -->
2. Non-enterprise mode issues no operator data request. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) -->
3. Keyboard and focus behavior remains usable. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-033 AC3: moves focus into the portalled panel and returns it to the trigger on dismissal) -->
4. Stale, loading and error states remain distinguishable and recoverable. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-033 AC4: failed manual detail refresh is unavailable until explicit retry) -->
5. The activity surface remains usable on mobile. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @manual: Verify the opened activity surface, controls and scrolling at a mobile viewport; inline-style assertions are not visual acceptance. -->

**Constraints:** Visual acceptance does not substitute for owner-scoped API enforcement. [REQ-OPERATOR-217](#req-operator-217-owned-activity-browser-lifetimes) owns snapshot and transport lifetimes.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-217: Owned activity browser lifetimes

**Intent:** The browser retains operator snapshots only within the authenticated owner's lifetime and refreshes them on explicitly defined events.

**Applies To:** User

**Acceptance Criteria:**

1. On successful resume as a different owner, retire the old shell and its list/detail/diagnostic lifetimes, stop polling/transports, and request a fresh `/app/` before exposing the new owner. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: authenticated owned activity browser surfaces) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC5/7: visibility resume retires A diagnostics before full owner reinitialization) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-OPERATOR-033 AC5: real Layout never renders cached A sessions under B while B reload is pending) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC5: persisted pageshow discards a late A %s response) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC5: late A opening list cannot repopulate B or acknowledge A sequence as B) -->
2. For the same authenticated owner, update dropdown list, detail and diagnostics only on initial load, opening, navigation, actions, Refresh or retry. Time, focus, visibility and reconnect never refresh them; same-owner resume preserves snapshots, and owner changes discard them under AC1. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC7: same-owner resume retains the opened diagnostic snapshot without background refresh) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: keeps the closed trigger snapshot until explicit opening) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: overview changes only on manual refresh, not timer, focus or reconnect) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: manually refreshes selected detail without leaving the result view) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-033 AC4: failed manual detail refresh is unavailable until explicit retry) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: keeps explicitly opened diagnostics visible across elapsed time, focus and reconnect) -->

**Constraints:**

- No previous-owner activity or stale response crosses the owner boundary.
- Never publish the new identity into the previous owner's module-global caches.
- Late old-owner responses cannot repopulate the retired surface or acknowledge its sequence as the new owner.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [App.test.tsx](../../web-ui/src/__tests__/components/App.test.tsx), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts)

**Status:** Implemented

---

<a id="req-operator-069-owner-summary-metadata-recovery"></a>
### REQ-OPERATOR-069: Owner summary metadata recovery

**Intent:** Historical summaries recover only trusted owner display metadata.

**Applies To:** User

**Acceptance Criteria:**

1. A five-entry owner page may recover missing pinned display metadata from the same owner's Activity without reading result bytes or changing history, status or cursors. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: recovers missing historical display metadata on the owner page without exposing result bytes) -->
2. Unavailable, mismatched or contradictory projections cannot supply substitute names or overwrite existing metadata. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: preserves indexed status and existing metadata; ignores unavailable or mismatched Activity projections) -->

**Constraints:**

- Display-metadata recovery cannot broaden owner access or mutate execution state.
- Ordinary Activity entry may separately perform original cold-entry recovery under [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads) AC3, without replaying effects or starting protected work.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts)

**Status:** Implemented

---

<a id="protected-review-enrollment-claims-and-independent-evidence"></a>
## Protected boundary identity, claims and evidence

<a id="req-operator-214-parent-bound-review-enrollment"></a>
### REQ-OPERATOR-214: Parent-bound Review enrollment

**Intent:** Ordinary Enterprise sessions resolve repository enrollment before authenticated GitHub discovery without granting Review execution or clearance.

**Applies To:** User

**Acceptance Criteria:**

1. Pi attempts parent-bound enrollment for the selected PR repository before authenticated GitHub discovery. If enrollment is unavailable, PR lookup can rule out a boundary but cannot grant either Review path. <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053: ${enrollment} enrollment selects local before unavailable GitHub discovery) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053: explicit GH_REPO selects enrollment before unavailable GitHub discovery) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053 AC3: unavailable enrollment with ${name} warns only for an unresolved boundary) -->
2. Confirmed absent or disabled target enrollment selects local Review, including enrollment for only other known repositories; unreadable, malformed or enabled unnamed legacy records cannot prove absence. <!-- @impl: src/operators/review-enrollment.ts::selectReviewEnrollment --> <!-- @test: preseed/agents/pi/test/review-enrollment.test.mjs (REQ-OPERATOR-053: ${name} enrollment is local without GitHub or Conductor) --> <!-- @test: preseed/agents/pi/test/review-enrollment.test.mjs (REQ-OPERATOR-053: legacy enabled enrollment without repository identity remains uncertain) --> <!-- @test: preseed/agents/pi/test/review-enrollment.test.mjs (REQ-OPERATOR-053: Registry failure cannot prove absent enrollment) --> <!-- @test: preseed/agents/pi/test/review-enrollment.test.mjs (REQ-OPERATOR-053: malformed enrollment cannot prove absence) -->
3. Enrollment reads require live parent-bound ordinary-session ownership; caller-selected owners and a generation change during the read are denied. <!-- @impl: src/operators/dispatcher-owner-inference.ts::OperatorOwnerInferenceAuthority --> <!-- @test: src/__tests__/operators/review-enrollment-preflight.test.ts (REQ-OPERATOR-053: owner-bound Review enrollment preflight) -->

**Constraints:** Candidate enrollment grants neither remote execution nor Review clearance.

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [operator-review-selection.test.mjs](../../preseed/agents/pi/test/operator-review-selection.test.mjs), [review-enrollment.test.mjs](../../preseed/agents/pi/test/review-enrollment.test.mjs), [review-enrollment-preflight.test.ts](../../src/__tests__/operators/review-enrollment-preflight.test.ts)

**Status:** Implemented

---

<a id="req-operator-053-enterprise-pr-boundary-review-handoff"></a>
### REQ-OPERATOR-053: Enterprise PR-boundary capability handoff

**Intent:** A protected GitHub Action can claim only the already-authenticated actor's exact prepared operator context; local selection, lifecycle and result-read boundaries remain unchanged.

**Applies To:** User

**Acceptance Criteria:**

1. Enterprise defaults to local Review. Remote Review requires a configured, enabled, trusted repository Action and an installed Conductor enabled for the user. Absent, disabled or ineligible installations stay local without remote execution prerequisites; non-enterprise behavior and configured workflow paths remain unchanged. <!-- @impl: src/operators/review-boundary-preparation.ts::selectVerifiedBoundaryAction --> <!-- @test: src/__tests__/operators/review-boundary-egress.test.ts (REQ-OPERATOR-053: $name automatically retains local Review without remote prerequisites) --> <!-- @test: src/__tests__/operators/review-boundary-egress.test.ts (REQ-OPERATOR-053: a current user outside Conductor invokers automatically retains local Review) --> <!-- @test: src/__tests__/operators/review-boundary-action-trust.test.ts (REQ-OPERATOR-053: unconfigured Review stays local without remote discovery or authority) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053: confirmed active Action selects only remote Review handlers) --> <!-- @test: src/__tests__/operators/review-boundary-selector.test.ts (REQ-OPERATOR-053: packaged Pi selection preserves $name through the real interceptor) --> <!-- @test: src/__tests__/operators/review-boundary-action-trust.test.ts (REQ-OPERATOR-053: confirmed absent target Action stays local with %s human authority and no Activity binding) --> <!-- @test: src/__tests__/operators/review-boundary-egress.test.ts (REQ-OPERATOR-053: absent target Action stays local with $name without staging) --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-OPERATOR-053 AC1: non-enterprise boundaries keep local Review) --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (retains unchanged local behavior only for confirmed absence or inactive enrollment) --> <!-- @test: preseed/agents/pi/test/enterprise-routing.test.mjs (REQ-OPERATOR-053: Pi loads only the selector, not the separately auto-discovered local Review extension) -->
2. Preparation binds one visible reservation to the verified human, installation, exact PR revision, trusted Action and eligible inference/resource scope. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @impl: src/operators/review-boundary-preparation.ts::prepareVerifiedBoundary --> <!-- @impl: src/operators/registry.ts::OperatorRegistry --> <!-- @test: src/__tests__/operators/review-boundary-egress.test.ts (REQ-OPERATOR-053: authenticated Git push prepares exactly one visible boundary reservation) --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-053: exact-context preparation is one durable Registry reservation) --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-053: a provider-default inference route admits a scoped Conductor session without a reasoning grade) --> <!-- @impl: src/operators/conductor-production.ts::bindClaimedConductorInvocation --> <!-- @test: src/__tests__/operators/conductor-prepared-runtime.test.ts (REQ-OPERATOR-053/056/074: prepared Conductor runtime projection (controlled composition, not native acceptance)) --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-053/064: a retained compatibility claim is not runtime start assurance) -->
3. Eligible checkouts select one local, remote or unavailable path. Foreground clones select the checkout they produce; repository changes reselect. See [REQ-AGENT-036](agents.md#req-agent-036-pr-boundary-review-trigger-conditions) for silent transitions. <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: ${name} from ${command} creates no review boundary) --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @impl: src/operators/review-boundary-preparation.ts::selectVerifiedBoundaryAction --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-OPERATOR-053: exclusive local versus dedicated remote Review extensions) --> <!-- @test: preseed/agents/pi/test/enterprise-routing.test.mjs (REQ-OPERATOR-053: Pi loads only the selector) --> <!-- @test: src/__tests__/operators/review-action-applicability.test.ts (REQ-OPERATOR-053: approved target Action applicability, not release provenance) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053: an enrolled upstream PR cannot inherit local selection from its unenrolled origin) -->
4. A continuation consumes its waiting generation once and cannot reserve a later drive. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/runtime.ts::driveOperatorRuntime --> <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity --> <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-053: webhook continuation is single-use for each durable waiting generation) --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-053: a delayed continuation cannot reserve or execute against a newer waiting checkpoint after eviction) --> <!-- @test: src/__tests__/routes/operator-webhook.test.ts (REQ-OPERATOR-029: continuation wire response acknowledges work without echoing capability or issuing new authority) -->
5. Only an independent trusted publisher holds publication credentials; fixed GitHub identity verification cannot be replaced by repository variables. <!-- @impl: scripts/operator-boundary-action.mjs::resolvePublisherIdentity --> <!-- @test: host/__tests__/operator-boundary-action.test.js (REQ-OPERATOR-056: independent publisher discovers GitHub Actions identity without per-repository variables) -->
6. Owner-visible progress reflects actual execution and cleanup; failed destruction or SDK stopped state cannot prove physical child cessation. <!-- @impl: src/operators/owned-session.ts::OwnedOperatorSessionService --> <!-- @impl: src/operators/owned-session-runtime.ts::ContainerOwnedSessionRuntime --> <!-- @impl: src/container/index.ts::stopOperatorSession --> <!-- @test: src/__tests__/operators/owned-session-runtime.test.ts (keeps Review child cleanup uncertain until the external container destruction is observed) --> <!-- @test: src/__tests__/container/index.test.ts (Review child stop requires the owned container destruction to finish) -->
7. Original result-read authority may reread identical terminal bytes only until the Activity deadline plus two hours; reread cannot restart work or mint authority. <!-- @impl: src/operators/activity.ts::redeemWebhookResult --> <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @impl: scripts/operator-boundary-action.mjs::collectBoundaryResult --> <!-- @test: src/__tests__/operators/activity-state.test.ts (rereads identical immutable terminal bytes after lost delivery only with the original read capability) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-053: original read authority survives only until activity deadline plus two hours) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (caps an already-issued read capability at the deadline plus two hours) --> <!-- @test: host/__tests__/operator-boundary-action.test.js (REQ-OPERATOR-053: lost result delivery rereads the identical terminal bytes without another start) -->

**Constraints:**

- Session ownership and GitHub identity grant no human authority.
- No new identity broker, workflow-selected principal, JWT renewal or candidate-controlled workflow.
- Pi/Codeflare never dispatch the auto-triggered workflow.
- Only the authenticated claim binds run/attempt ([REQ-OPERATOR-054](#req-operator-054-protected-action-claim-and-stop-fence)).
- Local `/review` never starts the operator.
- Uncertain applicability, expired authority for an active Action or failed active remote execution forbid silent fallback/check clearing.
- Operator prerequisites cannot block confirmed local review, including explicitly inactive or unconfigured enrollment.
- Verification cannot activate remote execution.
- Expired human authority stops protected execution; unmatched handoffs fail closed.
- Terminal reread grants no start/read authority.
- Status consumes nothing; continuation atomically consumes only the observed waiting generation.
- No browser JWTs/publisher credentials reach Pi/compiled children.
- Parent verifies numeric repo, PR/head/base/merge-base, acknowledged-head ancestry and installed Action bytes.
- Session ranges/rejected-finding evidence grant no principal authority.
- Retain an independent terminal receipt before publication ([REQ-OPERATOR-055](#req-operator-055-pr-wide-publication-ordering)).
- [Conductor REQ-CONDUCTOR-002/003/005/007](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md) owns packet preparation, reviewer order and result interpretation; evidence grants no principal/publication authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-214](#req-operator-214-parent-bound-review-enrollment), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-050](#req-operator-050-generic-conductor-capability), [REQ-OPERATOR-029](#req-operator-029-capability-authenticated-webhook-edge)

**Verification:** Automated: [operator-review-selector.test.ts](../../src/__tests__/lib/operator-review-selector.test.ts), [enterprise-routing.test.mjs](../../preseed/agents/pi/test/enterprise-routing.test.mjs), [review-boundary-egress.test.ts](../../src/__tests__/operators/review-boundary-egress.test.ts), [review-boundary-selector.test.ts](../../src/__tests__/operators/review-boundary-selector.test.ts), [review-boundary-reservation.test.ts](../../src/__tests__/operators/review-boundary-reservation.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [conductor-prepared-runtime.test.ts](../../src/__tests__/operators/conductor-prepared-runtime.test.ts), [owned-session-runtime.test.ts](../../src/__tests__/operators/owned-session-runtime.test.ts), [operator-webhook.test.ts](../../src/__tests__/routes/operator-webhook.test.ts)

**Status:** Implemented

---

<a id="req-operator-054-protected-action-claim-and-stop-fence"></a>
### REQ-OPERATOR-054: Protected Action claim and Stop fence

**Intent:** The automatically triggered protected Action can start only its actor-bound prepared activity; session Stop and ambiguous responses cannot turn that handoff into unowned execution.

**Applies To:** User

**Acceptance Criteria:**

1. Only the exact signed protected caller and maintained reusable runtime together authorize the one-time prepared start for the current PR, human and session generation. <!-- @impl: src/operators/boundary-action-oidc.ts::verifyBoundaryActionOidc --> <!-- @impl: src/operators/review-boundary-claim.ts::claimVerifiedBoundaryAction --> <!-- @impl: src/operators/registry.ts::claimBoundaryPreparation --> <!-- @test: src/__tests__/operators/review-action-oidc.test.ts (REQ-OPERATOR-054: trusted Action OIDC run identity) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-054: real prepared Registry and Activity owners at protected Action claim) --> <!-- @test: src/__tests__/operators/review-action-run.test.ts (REQ-OPERATOR-054: protected Action run and fresh GitHub PR context) --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-054: a verified run and attempt alone win the prepared exact revision once) --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (rejects redirected %s transport without consuming the protected handoff) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-053/064: %s runtime cannot discover or claim start authority) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-053/064: a signed caller with another reusable runtime cannot claim the handoff) -->
2. A D1 Stop intent closes claim and start admission for the exact session generation. <!-- @impl: src/lib/session-repository.ts::claimStop --> <!-- @impl: src/operators/review-boundary-claim.ts::claimVerifiedBoundaryAction --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-OPERATOR-054: Stop wins before claim or retains the exact Action activity until durable cancellation) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-054: real prepared Registry and Activity owners at protected Action claim) -->
3. The exact Activity is durably cancelled before Stop confirmation or restart, even when admission responds late. <!-- @impl: src/operators/activity.ts::cancelBoundaryStart --> <!-- @impl: src/routes/session/boundary-stop.ts::fencePendingBoundaryStart --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-054: real prepared Registry and Activity owners at protected Action claim) --> <!-- @test: src/__tests__/routes/boundary-stop.test.ts (Stop boundary admission fence) -->
4. A lost accepted claim response never redelivers start authority or creates a second Activity. <!-- @impl: src/operators/registry.ts::claimBoundaryPreparation --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-054: real prepared Registry and Activity owners at protected Action claim) -->
5. A lost Activity cancellation response preserves pending Stop until the exact durable fence is reconciled. <!-- @impl: src/routes/session/boundary-stop.ts::fencePendingBoundaryStart --> <!-- @impl: src/lib/session-repository.ts::D1SessionRepository --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-054: a lost durable cancellation response retains pending Stop until exact reconciliation) -->
6. The claim response carries the prepared context digest and session lifecycle generation. <!-- @impl: src/operators/review-boundary-claim.ts::claimVerifiedBoundaryAction --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-054: real prepared Registry and Activity owners at protected Action claim) -->
7. Caller-supplied context digest or session generation cannot select claim authority. <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @test: src/__tests__/routes/operator-boundary-claim.test.ts (operator boundary claim route) -->

**Constraints:**

- No workflow dispatch, workflow-selected principal, cross-owner transaction, new scheduler, replay on lost response or candidate-controlled workflow.
- Retained unverified or missing-runtime-pin bindings are inert for signed discovery, claim, publication and runtime start; compatibility records cannot supply start assurance.
- The parent keeps Access and GitHub credentials out of Action and child execution.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-053](#req-operator-053-enterprise-pr-boundary-review-handoff), [REQ-SESSION-018](session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced)

**Verification:** Automated: [review-action-oidc.test.ts](../../src/__tests__/operators/review-action-oidc.test.ts), [review-action-run.test.ts](../../src/__tests__/operators/review-action-run.test.ts), [review-boundary-claim.test.ts](../../src/__tests__/operators/review-boundary-claim.test.ts), [review-boundary-reservation.test.ts](../../src/__tests__/operators/review-boundary-reservation.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [boundary-stop.test.ts](../../src/__tests__/routes/boundary-stop.test.ts), [operator-boundary-claim.test.ts](../../src/__tests__/routes/operator-boundary-claim.test.ts)

**Status:** Implemented

---

<a id="req-operator-055-pr-wide-publication-ordering"></a>
### REQ-OPERATOR-055: PR-wide publication ordering

**Intent:** The parent journals only exact current-context publication effects and fences stale or ambiguous receipts without interpreting application outcomes.

**Applies To:** User

**Acceptance Criteria:**

1. The Registry admits journal effects only for the current claimed PR reservation, exact protected run/attempt and parent-verified terminal Activity drive generation. <!-- @impl: src/operators/registry.ts::beginBoundaryPublication --> <!-- @impl: src/operators/review-boundary-claim.ts::operateBoundaryPublication --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-055: durable PR-wide publication ordering) --> <!-- @impl: src/operators/activity.ts::getBoundaryPublicationState --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-055: Activity publishes only non-driving collected terminal generation metadata) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-055: protected run and collected terminal drive alone reach the PR journal) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-055: changed protected controls invalidate a previously claimed publication) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-055: cancellation during GitHub verification fences journal admission) --> <!-- @test: src/__tests__/routes/operator-boundary-claim.test.ts (REQ-OPERATOR-055: trusted publication journal boundary) --> <!-- @test: src/__tests__/operators/review-action-oidc.test.ts (REQ-OPERATOR-055: publication OIDC uses its own audience under the same protected workflow identity) -->
2. Artifact, comment and shadow-check effects each retain an independent pending digest across Registry reconstruction. <!-- @impl: src/operators/registry.ts::beginBoundaryPublication --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-055: durable PR-wide publication ordering) -->
3. Repeating a pending effect cannot authorize another write. <!-- @impl: src/operators/registry.ts::beginBoundaryPublication --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-055: durable PR-wide publication ordering) -->
4. An exact external effect ID binds once to its immutable pending digest. <!-- @impl: src/operators/registry.ts::completeBoundaryPublication --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-055: durable PR-wide publication ordering) -->
5. A lost completion acknowledgement retains the exact recorded ID without authorizing a replacement write. <!-- @impl: src/operators/registry.ts::getBoundaryPublication --> <!-- @impl: src/operators/registry.ts::getBoundaryPublicationGuard --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-055: durable PR-wide publication ordering) -->
6. A newer PR reservation fences an older effect's completion. <!-- @impl: src/operators/registry.ts::completeBoundaryPublication --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (REQ-OPERATOR-055: durable PR-wide publication ordering) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-055: protected run and collected terminal drive alone reach the PR journal) -->

**Constraints:**

- The Registry stores only opaque effect digests and IDs, never credentials, findings or publication policy.
- No cross-owner transaction or lock spanning GitHub I/O.
- A previous external success is not proof of current reservation or publication authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-053](#req-operator-053-enterprise-pr-boundary-review-handoff), [REQ-OPERATOR-054](#req-operator-054-protected-action-claim-and-stop-fence)

**Verification:** Automated: [review-boundary-reservation.test.ts](../../src/__tests__/operators/review-boundary-reservation.test.ts), [review-boundary-claim.test.ts](../../src/__tests__/operators/review-boundary-claim.test.ts), [operator-boundary-claim.test.ts](../../src/__tests__/routes/operator-boundary-claim.test.ts), [review-action-oidc.test.ts](../../src/__tests__/operators/review-action-oidc.test.ts)

**Status:** Implemented

---

<a id="req-operator-056-independent-review-publication"></a>
### REQ-OPERATOR-056: Protected publication evidence and credential isolation

**Intent:** The parent supplies authenticated frozen evidence to an independent publisher without exposing credentials or granting application-defined clearance.

**Applies To:** User

**Acceptance Criteria:**

1. Only the separate protected publisher holds publication credentials; Pi, candidate code and child cannot access them. <!-- @impl: .github/workflows/boundary-runtime.yml::publish --> <!-- @manual: Verify credential separation in a genuine protected PR Action run; live Action publication remains unproved. -->
2. Publication preparation returns only the exact current claim's frozen owner-backed projection, bound to the collected terminal Activity generation and result digest; missing or changed claim, resources, packet descriptors or owned-session initialization denies it. <!-- @impl: src/operators/review-boundary-claim.ts::prepareBoundaryPublication --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-056: authenticated publication-preparation projection) -->

**Notes:** Protected publication ownership and qualification are documented in [Protected publication and reassessment](../../documentation/lanes/operators.md#protected-publication-and-reassessment).

**Constraints:**

- The projection freezes admission policy and round identity, invocation and package/resource digests, accepted packet descriptors, owned-session initialization and consumed terminal-result digest.
- Round and Activity drive generations remain distinct.
- Bounded parent-authenticated fixed-operation history reads never pass a GitHub bearer to the child. <!-- @impl: src/operators/review-history-transport.ts::createAuthenticatedHistoryTransport --> <!-- @test: src/__tests__/operators/review-history-transport.test.ts (REQ-OPERATOR-050/056: parent-only fixed GitHub history reads) -->
- The credential-free [REQ-OPERATOR-055](#req-operator-055-pr-wide-publication-ordering) journal never proves GitHub provenance by itself.
- Actions concurrency and matching check names are not serialization or authorization proofs.
- Required-check activation and production deployment need separate explicit authorization.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-053](#req-operator-053-enterprise-pr-boundary-review-handoff), [REQ-OPERATOR-055](#req-operator-055-pr-wide-publication-ordering)

**Verification:** Automated: [review-boundary-claim.test.ts](../../src/__tests__/operators/review-boundary-claim.test.ts), [review-history-transport.test.ts](../../src/__tests__/operators/review-history-transport.test.ts), [conductor-prepared-runtime.test.ts](../../src/__tests__/operators/conductor-prepared-runtime.test.ts); Manual: [Protected publisher credential acceptance](../../documentation/lanes/operators.md#protected-publisher-credential-acceptance)

**Status:** Implemented

---

<a id="req-operator-064-protected-review-enrollment-and-discovery"></a>
### REQ-OPERATOR-064: Protected workflow enrollment and discovery

**Intent:** Enrollment and origin discovery remain separate from activation and human authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. Authorized administrators propose fixed-origin protected workflows through reviewed PRs. <!-- @impl: src/operators/boundary-action-installation.ts::proposeBoundaryWorkflow --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (creates a reviewable protected-workflow proposal without enabling Review or writing the protected base) -->
2. Only exact protected-base bytes and valid runtime identity permit verification. <!-- @impl: src/operators/boundary-action-installation.ts::verifyBoundaryWorkflow --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (refuses a moved protected head, unexpected workflow bytes and a revoked admin before binding) --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (rejects a pinned runtime that has named jobs but cannot execute collection or publication) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-053/064: %s runtime cannot discover or claim start authority) -->
3. Verification persists inactive trust and cannot mint start authority. <!-- @impl: src/operators/boundary-action-installation.ts::verifyBoundaryWorkflow --> <!-- @impl: src/operators/registry.ts::getBoundaryAction --> <!-- @test: src/__tests__/operators/review-boundary-action-trust.test.ts (REQ-OPERATOR-053: an explicitly inactive verified workflow leaves local review available without granting claim trust) -->
4. Pending proposals, moved bases and denied writes cannot install trust. <!-- @impl: src/operators/boundary-action-installation.ts::verifyBoundaryWorkflow --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (creates a reviewable protected-workflow proposal without enabling Review or writing the protected base) --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (fails closed on missing sdd, unprotected/wrong base, absent workflow-write permission and denied write) -->
5. Lost accepted enrollment writes reconcile exact receipts. <!-- @impl: src/operators/boundary-action-installation.ts::proposeBoundaryWorkflow --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (reconciles exact accepted branch, workflow and PR after lost responses without another target PR) -->
6. Generic edits and unrelated branch changes cannot forge protected workflow identity. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/boundary-action-installation.ts::proposeBoundaryWorkflow --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (refuses to propose an existing branch containing unrelated changes) --> <!-- @test: src/__tests__/operators/boundary-workflow-enrollment.test.ts (creates a reviewable protected-workflow proposal without enabling Review or writing the protected base) -->
7. Platform-admin registration accepts protected pull_request_target, pull_request and push events; registration alone does not activate execution. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-053: accepts protected pull_request_target registration only for a platform admin with CSRF protection) -->

**Constraints:**

- Existing parent authority and original deadlines remain mandatory; no activation or new principal is implied.
- Detailed preserved wire and fencing clauses remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-053](#req-operator-053-enterprise-pr-boundary-review-handoff)

**Verification:** Automated: [boundary-workflow-enrollment.test.ts](../../src/__tests__/operators/boundary-workflow-enrollment.test.ts), [review-boundary-action-trust.test.ts](../../src/__tests__/operators/review-boundary-action-trust.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [review-boundary-claim.test.ts](../../src/__tests__/operators/review-boundary-claim.test.ts)

**Status:** Implemented

---

<a id="req-operator-072-protected-review-registration-and-discovery-fences"></a>
### REQ-OPERATOR-072: Protected workflow registration and discovery fences

**Intent:** Protect workflow registration without activating execution or minting authority. [REQ-OPERATOR-215](#req-operator-215-protected-action-discovery) owns non-consuming discovery.

**Applies To:** Admin

**Acceptance Criteria:**

1. Registration accepts pull_request_target, pull_request and push; workflow_dispatch and other events are rejected. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-053: accepts protected pull_request_target registration only for a platform admin with CSRF protection) -->
2. Registration requires CSRF protection. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-053: accepts protected pull_request_target registration only for a platform admin with CSRF protection) -->

**Constraints:** Existing parent authority and original deadlines remain mandatory; registration grants no activation or new principal (see [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details)).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-064](#req-operator-064-protected-review-enrollment-and-discovery)

**Verification:** Automated: [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-215: Protected Action discovery

**Intent:** Find an authenticated actor-bound match without consuming or minting execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. The retained Action discovery adapter bounds concurrent audience-bound probes to ten seconds and refuses absent or ambiguous affirmative origins; its transport result grants no execution authority. <!-- @impl: scripts/operator-boundary-action.mjs::selectBoundaryOrigin --> <!-- @test: host/__tests__/operator-boundary-action.test.js (REQ-OPERATOR-053: exactly one observed affirmative selects its fixed origin despite an errored or timed-out peer) -->
2. Authenticated actor-bound discovery cannot consume a handoff or return capabilities. <!-- @impl: src/operators/review-boundary-claim.ts::discoverVerifiedBoundaryAction --> <!-- @impl: src/routes/operator-webhook.ts::app --> <!-- @test: src/__tests__/routes/operator-boundary-claim.test.ts (REQ-OPERATOR-053: non-consuming protected Action discovery route) --> <!-- @test: src/__tests__/operators/review-boundary-claim.test.ts (REQ-OPERATOR-053: discovers a verified actor-bound match without consuming start authority) --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (rejects redirected %s transport without consuming the protected handoff) -->

**Constraints:** Existing parent authority and original deadlines remain mandatory; discovery grants no activation or new principal (see [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details)).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-064](#req-operator-064-protected-review-enrollment-and-discovery)

**Verification:** Automated: [operator-boundary-action.test.js](../../host/__tests__/operator-boundary-action.test.js), [operator-boundary-claim.test.ts](../../src/__tests__/routes/operator-boundary-claim.test.ts), [review-boundary-claim.test.ts](../../src/__tests__/operators/review-boundary-claim.test.ts), [operator-live-identity.test.ts](../../src/__tests__/operators/operator-live-identity.test.ts)

**Status:** Implemented

---

<a id="req-operator-065-actor-bound-review-evidence-and-reassessment"></a>
### REQ-OPERATOR-065: Actor-bound publication evidence reads

**Intent:** The parent uses current actor/session authority to read authenticated PR-wide publication evidence without starting work, exposing private Activities or granting clearance.

**Applies To:** User

**Acceptance Criteria:**

1. A current authorized actor/session may read the PR-wide immutable published Review through existing repository access; that access does not expose another actor's private Activity. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @test: src/__tests__/operators/review-boundary-result.test.ts (REQ-OPERATOR-065: returns a bounded published prior round from the actual intercepted GitHub PR read without staging or starting a Review) --> <!-- @test: src/__tests__/operators/review-boundary-result.test.ts (REQ-OPERATOR-065: permits Bob to inspect the PR-wide published report with his own authorized session, not Alice private Activity) --> <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @impl: src/operators/review-history-transport.ts::readPublishedReview --> <!-- @test: src/__tests__/operators/review-published-result.test.ts (REQ-OPERATOR-053/056: independently published original Review evidence) -->
2. Reads independently authenticate returned publisher, workflow, run and artifact receipts. Explicit artifact pages do not retain the provider's total count. <!-- @impl: src/operators/review-history-transport.ts::readPublishedReview --> <!-- @impl: src/operators/review-history-transport.ts::readGithubActionsPublisherIdentity --> <!-- @test: src/__tests__/operators/review-history-transport.test.ts (projects authenticated artifact pages completely for the compiled reader without silently truncating) -->
3. Unavailable or foreign returned evidence is refused. Enumeration treats a short artifact page as complete, so an inconsistent short page can conceal another matching artifact. <!-- @impl: src/operators/review-history-transport.ts::readPublishedReview --> <!-- @impl: preseed/agents/pi/extensions/operator-review-remote.ts::registerOperatorReviewRemote --> <!-- @test: src/__tests__/operators/review-published-result.test.ts (REQ-OPERATOR-053/056: independently published original Review evidence) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (REQ-OPERATOR-053: dedicated remote Operator Review result consumer) -->
4. Result reads never start work or mint authority. <!-- @impl: src/operators/review-history-transport.ts::readPublishedReview --> <!-- @test: src/__tests__/operators/review-boundary-result.test.ts (REQ-OPERATOR-053/056: read-only authenticated Review publication projection) -->

**Constraints:**

- Existing parent authority and original deadlines remain mandatory; no activation or new principal is implied.
- Detailed preserved wire and fencing clauses remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-053](#req-operator-053-enterprise-pr-boundary-review-handoff)

**Verification:** Automated: [review-boundary-result.test.ts](../../src/__tests__/operators/review-boundary-result.test.ts), [review-published-result.test.ts](../../src/__tests__/operators/review-published-result.test.ts), [review-history-transport.test.ts](../../src/__tests__/operators/review-history-transport.test.ts), [operator-review-remote.test.ts](../../src/__tests__/lib/operator-review-remote.test.ts)

**Status:** Implemented

---

<a id="req-operator-074-finding-linked-rejection-and-independent-reassessment"></a>
### REQ-OPERATOR-074: Finding-linked evidence authentication

**Intent:** The parent binds submitted evidence to its authenticated original publication and actor before sealing; it grants no clearance from caller assertions.

**Applies To:** User

**Acceptance Criteria:**

1. Finding-linked rejection records bind the same session, repository, PR and later head. <!-- @impl: preseed/agents/pi/extensions/operator-review-remote.ts::registerOperatorReviewRemote --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (transmits only a matching published rejection on %s) -->
2. Rationale is bounded and publication references are independently verified. <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (rejects mismatched publication references and extraneous authority fields before sealing) -->
3. The parent rejects forged, omitted, truncated or duplicate references before packet persistence. <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (rejects mismatched publication references and extraneous authority fields before sealing) -->
4. Each accepted rejection retains its independently verified original finding. <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (puts an independently authenticated prior finding in the actor-bound approved packet) -->

**Notes:** Reassessment ownership and fixture limitations are documented in [Protected publication and reassessment](../../documentation/lanes/operators.md#protected-publication-and-reassessment).

**Constraints:**

- Reassessment policy remains [Conductor-owned](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md#req-conductor-007-authenticated-independent-reassessment); authenticated evidence is not authorization.
- Existing parent authority and original deadlines remain mandatory; no activation or new principal is implied.
- Detailed preserved wire and fencing clauses remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-053](#req-operator-053-enterprise-pr-boundary-review-handoff)

**Verification:** Automated: [review-published-result.test.ts](../../src/__tests__/operators/review-published-result.test.ts), [review-connected-lifecycle.test.ts](../../src/__tests__/operators/review-connected-lifecycle.test.ts), [review-history-transport.test.ts](../../src/__tests__/operators/review-history-transport.test.ts), [review-boundary-result.test.ts](../../src/__tests__/operators/review-boundary-result.test.ts), [operator-review-remote.test.ts](../../src/__tests__/lib/operator-review-remote.test.ts), [conductor-production-packet.test.ts](../../src/__tests__/operators/conductor-production-packet.test.ts)

**Status:** Implemented

---

## Relocated application policy and generic scheduling

<a id="req-operator-051-renovate-dispatcher-assessment"></a>
### REQ-OPERATOR-051: Renovate Dispatcher assessment

Relocated to [the Dispatcher application specification](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-051-renovate-dispatcher-assessment) with its original requirement ID. This is a compatibility link, not an active Root policy. Root retains generic identity, grants, transport, original operation/SDK receipts, lifecycle and collection fences under [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution) and [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport).


<a id="req-operator-060-fenced-renovate-publication"></a>
### REQ-OPERATOR-060: Fenced Renovate publication

Relocated to [the Dispatcher application specification](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-060-fenced-renovate-publication) with its original requirement ID. This is a compatibility link, not an active Root policy. Root retains generic identity, grants, transport, original operation/SDK receipts, lifecycle and collection fences under [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution) and [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport).


<a id="req-operator-071-renovate-publication-policy-and-reconciliation"></a>
### REQ-OPERATOR-071: Renovate publication policy and reconciliation

Relocated to [the Dispatcher application specification](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-071-renovate-publication-policy-and-reconciliation) with its original requirement ID. This is a compatibility link, not an active Root policy. Root retains generic identity, grants, transport, original operation/SDK receipts, lifecycle and collection fences under [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution) and [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport).


<a id="req-operator-061-prospective-admin-session-renovate-scan"></a>
<a id="req-operator-061-prospective-admin-authorized-renovate-scan"></a>
<a id="req-operator-061-authorized-application-triggers-and-coordination"></a>

### REQ-OPERATOR-061: Authorized application triggers and coordination

**Intent:** Manual and timer triggers deliver the same immutable application input/configuration through ordinary Activity intake. Root owns scheduling and atomic coordination, never candidate, retry, phase or effect policy.

**Applies To:** User

**Acceptance Criteria:**

1. A due timer uses the same Activity preparation and immutable application input/configuration as manual delivery. Scheduling OFF prevents timer delivery, not authorized manual invocation. <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (delivers an empty generic invocation through real orchestration with sealed original authority and declared interval) --> <!-- @test: src/__tests__/operators/application-configuration.test.ts (REQ-OPERATOR-061: uses the same saved configuration independently of manual or timer delivery) -->
2. Every intake and protected callback checks current local permissions, original owner/delegation, expiry, generation, release/configuration and connection pins. Reauthentication, reconstruction or timers cannot replace or extend authority, captured membership or expiry; identity outages grant no fallback. <!-- @impl: src/operators/application-schedule.ts::observe --> <!-- @impl: src/operators/application-schedule.ts::handoffAuthority --> <!-- @impl: src/operators/activity.ts::#applicationCallback --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (rechecks authority after %s and never delivers revoked work) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (never refreshes original authority through live SSO and stops at the original deadline) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s caller cannot read or mutate a retained app value) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (fresh current %s loss fences delegated work after logout, including cached receipts) -->
3. Exact-version application-state compare/exchange elects one claimant atomically within the authorized application/work-repository scope; a different authorized actor does not itself block that election. <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (A publishes processed coordination and a different authorized login sees no private value) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s contenders have one CAS winner after owner-neutral release) --> <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (exposes only a non-null versioned vacancy to B, then supports B claim assertion and result CAS over A’s retained alias) --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (checks every expected version before committing any member of a multi-key exchange) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (foreign %s receives neither private values nor replacement ownership) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (opaque keys cannot address raw Registry metadata, including an otherwise valid JSON value) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s Activities share one app scope and elect one complete winner without changing either admission) -->
4. Lost acknowledgement retains original registration, Activity and dispatch identity. <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (a lost start acknowledgement is never retried, while a later interval gets its own stable identity) -->
5. Pre-drive failure may fence only queued work, never a concurrent drive. <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s between read and retirement cannot consume a stale internal proof) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s cannot certify retirement or alter retained evidence) -->
6. Missing or interrupted evidence and later generation fences never prove non-admission or safe replacement. <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s between read and retirement cannot consume a stale internal proof) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s cannot certify retirement or alter retained evidence) -->

**Notes:** The scheduling tests exercise intake and preparation, but do not observe a due alarm reaching the installed workflow with the original input, configuration, and dispatch identity. See [generic scheduling](../../documentation/lanes/operators.md#application-control-and-generic-scheduling) and the [application API](../../documentation/lanes/api-reference.md#application-workflow-control).

**Constraints:**

- Destination authentication remains mandatory.
- Legacy session-scoped registrations remain read-only and are never upgraded or revived by timers.
- Historical records, owner/pins, receipts and uncertain effects remain immutable.
- Legacy mapping verifies application scope and ownership and rejects unknown or malformed records. <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (legacy %s remains held across passive reads, failed reset and reconstruction) -->
- Timer delivery requires explicit [activation](#req-operator-216-explicit-application-schedule-activation); dependency unavailability allows only bounded observation within original expiry.
- Denial, deactivation or changed pins stop rescheduling.
- Save fences subsequent callbacks under [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards); explicit timer activation is independent of configured values.
- Historical full values are read sequentially without a total-record/history cutoff. <!-- @impl: src/operators/activity.ts::#applicationExecutionSnapshot --> <!-- @test: src/__tests__/operators/application-execution.test.ts (retains complete supported large responses without exceeding the source live-payload allowance) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (persists each large history page before reading the next and reconstructs every original record) -->
- Compact proof never replaces complete encrypted originals, independent readback or capture/authority isolation under [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs) and [REQ-OPERATOR-091](#req-operator-091-protected-raw-logging-transport-and-delivery); logging failure/OFF cannot change execution eligibility. <!-- @impl: src/operators/activity.ts::#applicationExecutionCapture --> <!-- @test: src/__tests__/operators/application-execution.test.ts (original=%s current=%s captures only proven ON history) -->
- Root supplies facts/atomicity, not application interpretation or retry election.
- Write authority follows [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport).
- Storage namespaces remain server-derived; caller keys cannot address raw Registry metadata.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards), [REQ-OPERATOR-211](#req-operator-211-original-delivery-evidence), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport), [REQ-OPERATOR-216](#req-operator-216-explicit-application-schedule-activation)

**Verification:** Automated: [application-configuration.test.ts](../../src/__tests__/operators/application-configuration.test.ts), [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [dispatcher-application-ownership.test.ts](../../src/__tests__/operators/dispatcher-application-ownership.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [registry-application-recovery.test.ts](../../src/__tests__/operators/registry-application-recovery.test.ts)

**Status:** Partial

---


### REQ-OPERATOR-216: Explicit application schedule activation

**Intent:** Separate a delegated manager's explicit consent to scheduled delivery from ordinary installation settings and invocation intake.

**Applies To:** Admin

**Acceptance Criteria:**

1. Explicit authorized activation binds installation, approved release/configuration revisions, verified human delegation and original expiry without creating or waking a workspace. Save, reads and ordinary availability enablement do not arm automatic delivery. <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (duplicate consent and reconstruction retain the original activation, next due, ciphertext and deadline) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (activates only the declared schedule with revision and verified delegation, without a workspace or GitHub discovery) -->
2. Missing or invalid declared schedule data cannot arm a timer. <!-- @impl: src/operators/application-configuration.ts::applicationSchedule --> <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (does not register %s scheduling) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (refuses activation with %s and leaves no schedule or alarm) -->

**Constraints:**

- Preserve live administrator authentication, installation invoke permission, and verified human delegation; management access alone grants no activation.
- Unconfirmed activation requires same-identity readback, never duplicate consent.
- Save, Activate and Deactivate remain distinct under [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards)

**Verification:** Automated: [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-087: Protected transport cancellation

**Intent:** Carry original cancellation through existing protected transports without granting replacement work.

**Applies To:** User

**Acceptance Criteria:**

1. LLM REST request reconstruction preserves the incoming effective cancellation signal. <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-OPERATOR-047: AC2 LLM %s preserves cancellation to the actual recipient) --> <!-- @impl: src/llm-interceptor.ts::fetch -->
2. Compatibility fallback reconstruction preserves the incoming effective cancellation signal. <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-OPERATOR-047: AC2 LLM %s preserves cancellation to the actual recipient) --> <!-- @impl: src/llm-interceptor.ts::fetch -->
3. Ordinary egress reconstruction preserves effective cancellation through optional JWT stamping. <!-- @test: src/__tests__/egress-controller.test.ts (REQ-OPERATOR-047: AC2 %s egress preserves effective cancellation without changing transport policy) --> <!-- @impl: src/egress-controller.ts::fetch -->
4. Cancellation before REST404 fallback starts no live compatibility work. <!-- @impl: src/llm-interceptor.ts::fetch --> <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-OPERATOR-047: AC2 cancellation before REST404 fallback cannot start live compatibility work) -->
5. Cancellation reaches composed pending transports where supported. <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @impl: src/operators/activity.ts::#boundedDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-017: AC2/4/5 composed inference cancellation has no replacement or late commit (ignores abort=%s); REQ-OPERATOR-048 AC2/5) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: AC2 composed source cancellation cannot commit late bytes (ignores abort=%s); REQ-OPERATOR-048 AC5) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: AC2 composed source effective timeout cancels EGRESS without renewing authority) -->
6. Late transport results cannot commit or start replacement protected work. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::#boundedDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-017: AC2/4/5 composed inference cancellation has no replacement or late commit (ignores abort=%s); REQ-OPERATOR-048 AC2/5) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: AC2 composed source cancellation cannot commit late bytes (ignores abort=%s); REQ-OPERATOR-048 AC5) -->

**Notes:** Existing authority and qualification boundaries remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**
- Authorization, headers, redirects, original deadlines and retries remain unchanged.
- Unknown-effect receipts remain unknown; cancellation fabricates neither operation completion nor collectible results.
- Bounded parent waiting, logical fencing and SDK bookkeeping release do not prove physical cessation.
- Abort-ignoring recipients retain the same refusal, late-result and replacement fences.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [llm-interceptor.test.ts](../../src/__tests__/llm-interceptor.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-088: Host request preparation evidence

**Intent:** Retain bounded originating preparation causes without exposing private data or changing refusals.

**Applies To:** User

**Acceptance Criteria:**

1. Preparation labels use only closed step, failureClass and route values. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains originating overflow evidence only when logging=%s, without changing execution) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal) --> <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @impl: src/operators/operator-runtime-capability.ts::parseDispatcherOperation --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::eventSchema -->
2. Observed originating-reader overflow retains paired positive safe-integer byteLimit and observedBytesLowerBound, with the consumed lower bound exceeding the limit. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains originating overflow evidence only when logging=%s, without changing execution) --> <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::eventSchema --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal) -->
3. Failure transport fields retain the actual parent refusal status, reason and disposition. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains originating overflow evidence only when logging=%s, without changing execution) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves refusal and reader cancellation when %s) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) -->
4. Overflow-observer failure preserves the original reader Error and message. <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 overflow observer failure preserves the original body-limit Error and reader cancellation) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) -->
5. Overflow-observer failure preserves reader cancellation. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves refusal and reader cancellation when %s) --> <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 overflow observer failure preserves the original body-limit Error and reader cancellation) -->
6. Child reports and protected-request fields cannot assert host preparation metadata. <!-- @impl: src/operators/activity.ts::dispatcherDiagnosticReport --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC2 child %s cannot supply host preparation metadata) -->
7. Retained preparation metadata survives reconstructed owner history, detail, export and linked-capsule readback. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains originating overflow evidence only when logging=%s, without changing execution) --> <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-083: AC2/4/5/7 preparation cause survives reconstruction in passive owner history detail and export) -->

**Notes:** Existing authority and qualification boundaries remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details). The normal-host path shares the bounded reader's originating overflow observation without changing refusal or cancellation behavior.

**Constraints:**
- Activity/generation and label selection remain parent-owned; export no raw bodies, prompts, credentials, tokens, URLs, child values or exception text.
- The overflow lower bound measures consumed bytes, not total body size.
- Unverified host source frames remain unavailable; producer status never substitutes for actual parent refusal status.
- No resource or parallel phase-authority fields, store/read authority, endpoint, retention policy or SDK access are added.
- Diagnostics remain optional, bounded and non-authorizing; failure preserves original refusal, accounting, authority and unknown-effect fences.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-081](#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-089: Verified preparation attribution

**Intent:** Associate pre-reservation evidence only with demonstrably current delivery and validated input.

**Applies To:** User

**Acceptance Criteria:**

1. Delivery and submission digests require a verified incoming token bound to the same live generation and admitted receipt/submission. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::#recordDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (application preparation attributes only its actual admitted delivery (valid input=%s)) -->
2. Missing, spoofed or stale delivery proof supplies no phase/submission association. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::#recordDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a %s delivery cannot borrow current source authority or attribution) -->
3. A transition during a gated preparation read cannot adopt the successor submission. <!-- @impl: src/operators/activity.ts::#recordDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (a gated preparation cannot attribute its old parse failure to the successor application delivery) -->
4. A verified preparation binding exposes a canonical request digest only after complete body validation. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-078: AC1 validated capability refusal keeps canonical request digest without inventing SDK attempt) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (application preparation attributes only its actual admitted delivery (valid input=%s)) -->
5. Unvalidated or incomplete bodies omit the canonical request digest. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (application preparation attributes only its actual admitted delivery (valid input=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) -->

**Notes:** Existing authority and qualification boundaries remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**
- Retain only existing verified correlation fields; invent no pre-reservation ordinal, SDK attempt or host-attempt identity.
- Binding proof must remain the same current lease across preparation.
- Missing association does not erase trusted parent Activity/generation or grant authority.
- Original/catching provenance, immutable operation identity and passive readback remain owned by the existing diagnostic requirements.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-078](#req-operator-078-correlated-inference-pipeline-diagnostics), [REQ-OPERATOR-081](#req-operator-081-retained-dispatcher-causal-evidence)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-090: Protected raw execution logs

**Intent:** Preserve available execution evidence through protected runtime logs and private archives, independently of bounded diagnostic projections.

**Applies To:** User

**Acceptance Criteria:**

1. The parent-validated original logging decision controls raw capture independently of global log level, including runtime preparation before execution. <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @test: src/__tests__/operators/application-schedule.test.ts --> <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC1/4/5 admitted raw capture survives global level %s with complete large Unicode and noncredential data) -->
2. OFF skips all work performed solely for raw capture, without changing ordinary execution. <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (OFF never evaluates supplier, storage or scheduler, and policy is pinned for the session) --> <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC2 OFF does not evaluate even a throwing lazy raw supplier and preserves output and original thrown values) -->
3. Later settings changes cannot rewrite the original admitted logging decision. <!-- @impl: src/operators/registry.ts::getManagementAdmission --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @test: src/__tests__/operators/application-execution.test.ts (original=%s current=%s captures only proven ON history) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::send --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-090: AC1/3/4 original admitted logging=%s controls full request and SDK response despite mutable current setting) -->
4. Enabled capture retains available original errors/causes/stacks, admission/profile and callback evidence, requests/responses, reconciliation state and public SDK/tool events. Historical read/retire awaits archival; compact read-delivery returns first without archiving that read. <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (historical ON runtime read failure retains its error but cannot certify snapshot correlation) --> <!-- @impl: host/src/operator-raw-logging.ts::captureRawValue --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC4 retains native DOMException name, message and code instead of losing timeout evidence behind accessors) --> <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (REQ-OPERATOR-090/091/082/003/048: concurrent authorized state read preserves original authority and cold lossless binary capture) --> <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-090/081: authenticated installed callback failure logging=%s preserves cause and closed refusal evidence across reconstruction) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-090/081: unavailable callback evidence sinks cannot replace the authenticated refusal or authorize effects) --> <!-- @impl: host/src/operator-inference.ts::ownerInference --> <!-- @test: host/__tests__/operator-inference-raw.test.js (REQ-OPERATOR-090: authenticated ON transport captures the first owner lookup original error causes stacks and unbounded detail before the same 403) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::send --> <!-- @impl: src/operators/activity.ts::admitDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/090/081/082/083: profile $failure with logging=$loggingEnabled retains original evidence and closed failure classification) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-090: AC1/4 admission and protected tool input/output logging=%s preserve full raw content and the original single remote effect) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @impl: host/src/operator-inference-owner.ts::createOperatorInferenceOwnerResolver --> <!-- @test: host/__tests__/operator-inference.test.js (REQ-OPERATOR-090: failed owner profile privately retains original credential-shaped SDK diagnostics before generic 503) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (failed profile evidence has exact private readback with original logging=%s) -->
5. Application capture adds no string, depth, array, entry, sampling or event-count cutoff. <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (retains and cold-exports all 1200 paced events with bounded encrypted manifest pages and root) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (rebuilds >256 KiB binary and Unicode across arbitrary UTF-8 frame boundaries without console truncation) --> <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC4/5 retains deep objects, every array element and every object entry without inspection cutoffs) --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC4/5 emits all admitted events without sampling or an event-count budget) -->
6. When output is available, inaccessible evidence and capture failures remain explicit. <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-082: AC3/4 raw serialization never executes arbitrary getters or toJSON and marks inaccessible evidence) --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-082: AC3 %s capture failure cannot replace original success or rejection) -->
7. Protected private raw capture preserves full available values without redaction. <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @impl: src/operators/raw-capture-storage.ts::readRawCapture --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090/091: private capture stays unredacted when console failure=%s) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (rebuilds >256 KiB binary and Unicode across arbitrary UTF-8 frame boundaries without console truncation) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (opaque SDK credentials remain exact privately but unrecoverable from console on refused model work) -->

**Notes:** See [protected raw runtime logs](../../documentation/lanes/operators.md#protected-raw-runtime-logs) for capture architecture and separate source, CI, package installation and hosted-delivery qualification; deployed capture remains unaccepted.

**Constraints:**

- Keep separate console/browser projections and bounded producer, owner-diagnostic and metadata wires.
- Raw logs broaden no read, tenant or execution authority. <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @test: src/__tests__/lib/bedrock-native-diagnostics.test.ts (REQ-ENTERPRISE-079 AC2: %s enabled raw logs omit private thinking while replay stays exact) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (REQ-ENTERPRISE-079 AC2: raw request observation confidentiality) --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC7 redacts nested credential fields, auth, cookies, signed URLs and stringified JSON but preserves adjacent raw data) --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC7 SDK delta channels redact credentials with %s partials without changing functional values) -->
- Private records require authenticated encryption and owner-bound access. <!-- @impl: src/operators/raw-capture-storage.ts::createOwnerRawCaptureStorage --> <!-- @impl: src/operators/raw-capture-storage.ts::readRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091: encrypted private raw artifact, independent verified readback) -->
- Use supported public application/SDK interfaces; no interactive session, SDK storage/internal modification or dependency/pin change.
- Capture cannot consume functional streams or change authorization, request/response limits, accounting or uncertainty fences. Failure preserves independent outcomes; historical archival can delay read/retire responses and deadline/cancellation handling. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-090/082: throwing raw console cannot change configured-owner response bytes or replace the original transport failure) -->
- Disclose platform log loss; absent output proves neither completeness nor uncaptured causes.
- Passive terminal policy grants no work authority.
- Encode Uint8Array compactly and losslessly, without per-byte descriptors; console projections never disclose encoded credentials. <!-- @impl: host/src/operator-raw-logging.ts::captureRawValue --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: LOSSLESSBINARYWIRE keeps a model HTTP body compact, exact and frozen across repeated snapshots) --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: private binary credentials stay lossless while the console cannot reconstruct their encoded contents) -->
- Ordinary pending observations retain compact immutable owner/receipt/artifact pins; historical archival retains full admission and compares the receipt. <!-- @impl: src/operators/activity.ts::#retainRawObservation --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (REQ-OPERATOR-090/091/082/003/048: concurrent authorized state read preserves original authority and cold lossless binary capture) -->
- Outside atomic proof transactions, historical archival reads full values sequentially and persists each authorized record before advancing; no whole-page buffer or history cutoff. <!-- @impl: src/operators/activity.ts::#applicationExecutionCapture --> <!-- @impl: src/operators/activity.ts::#applicationExecutionSnapshot --> <!-- @test: src/__tests__/operators/application-execution.test.ts (persists each large history page before reading the next and reconstructs every original record) -->
- Snapshot mismatch leaves capture incomplete without changing independent execution eligibility. <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @impl: src/operators/activity.ts::#applicationExecutionSnapshot --> <!-- @test: src/__tests__/operators/application-execution.test.ts (retains complete supported large responses without exceeding the source live-payload allowance) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (persists each large history page before reading the next and reconstructs every original record) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (a concurrent %s invalidates capture correlation without changing independent proof rules) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control), [REQ-OPERATOR-079](#req-operator-079-bounded-execution-diagnostic-observations), [REQ-OPERATOR-088](#req-operator-088-host-request-preparation-evidence), [REQ-OPERATOR-089](#req-operator-089-verified-preparation-attribution), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-087](#req-operator-087-protected-transport-cancellation)

**Verification:** Automated: [dispatcher-application-ownership.test.ts](../../src/__tests__/operators/dispatcher-application-ownership.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts), [bounded-stream.test.ts](../../src/__tests__/lib/bounded-stream.test.ts), [raw-capture-storage.test.ts](../../src/__tests__/operators/raw-capture-storage.test.ts), [renovate-prospective-registry.test.ts](../../src/__tests__/operators/renovate-prospective-registry.test.ts), [bedrock-native-diagnostics.test.ts](../../src/__tests__/lib/bedrock-native-diagnostics.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts), [operator-raw-logging.test.ts](../../src/__tests__/lib/operator-raw-logging.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [operator-inference-raw.test.js](../../host/__tests__/operator-inference-raw.test.js)

**Status:** Implemented

---

### REQ-OPERATOR-228: Original-owner protected raw log readback

**Intent:** The original owner can verify retained protected evidence without live execution or broader log access.

**Applies To:** User

**Acceptance Criteria:**

1. Only the currently authenticated original-owner administrator can read retained private raw SDK and parent evidence, including pre-admission observations without live tails or an admitted Activity. <!-- @impl: src/operators/raw-capture-read.ts::requireOwnerRawReader --> <!-- @impl: src/operators/registry.ts::readOwnerRawCaptures --> <!-- @impl: src/operators/activity.ts::readOwnerRawCaptures --> <!-- @test: src/__tests__/operators/renovate-prospective-registry.test.ts (REQ-OPERATOR-090/091 AC6/7: Registry-native private observation reads) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-091: private original-owner administrator raw read adapter) --> <!-- @test: src/__tests__/index.test.ts (REQ-OPERATOR-091: mounted private raw read no-store boundary) -->
2. Owner export completes only after authenticated persisted segment/receipt readback and verified byte reconstruction, never console output, HTTP success or successful execution. <!-- @impl: src/operators/raw-capture-storage.ts::exportRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-091 AC6/7: bounded private raw READ export) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (REQ-OPERATOR-091 AC6/7: native owner Response exports every authenticated SDK byte after current OFF and generation advance without renewing execution) -->

**Constraints:**

- Reads retain original owner, generation and capture bindings with no execution, renewal, collection or replay authority.
- Hosted/package qualification remains separate from source tests.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-091](#req-operator-091-protected-raw-logging-transport-and-delivery)

**Verification:** Automated: [renovate-prospective-registry.test.ts](../../src/__tests__/operators/renovate-prospective-registry.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [index.test.ts](../../src/__tests__/index.test.ts), [raw-capture-storage.test.ts](../../src/__tests__/operators/raw-capture-storage.test.ts), [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-091: Protected raw logging transport and delivery

**Intent:** Carry the original logging policy through trusted boundaries and qualify protected log delivery without granting execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. First-lookup preparation receives parent-owned Activity, generation and original logging decision as a separate trusted forwarding context; public/caller fields cannot replace owner, tenant, model, authentication or generation authority. <!-- @impl: src/operators/dispatcher-owner-inference.ts::send --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-003/007/047: trusted %s uses public profile HTTP or legacy inference RPC with parent-owned correlation) --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-003/047/091: legacy inference delivers original logging=%s as a distinct native RPC argument without changing result authority) -->
2. Host and installed Worker retain unsampled invocation logs. <!-- @impl: src/operators/dispatcher-deployment.ts::provisionDispatcherDeployment --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (REQ-OPERATOR-030/044/045/046/091: provision requests complete persisted invocation logs at sampling one on the actual public upload wire) -->
3. Settings readback qualifies logging readiness separately from exact immutable deployment identity and cannot invalidate existing execution authority. <!-- @impl: src/operators/dispatcher-deployment.ts::verifyDispatcherDeployment --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (REQ-OPERATOR-046/091: actual settings readback qualifies logging readiness separately from exact immutable deployment identity) --> <!-- @test: src/__tests__/operators/dispatcher-activation.test.ts (REQ-OPERATOR-046/048/091: $name is not observability-ready but cannot invalidate an exact deployment or existing runtime) -->
4. Bodyless installation-authenticated policy reads prove the exact retained Activity/generation, deployment, receipt and original logging decision, including terminal runs and credential rotation; absent or malformed proof denies without mutable-setting fallback, dispatch, accounting, lease/status mutation or renewal. <!-- @impl: src/operators/activity.ts::dispatcherLoggingPolicy --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-003/047/091: exact original %s policy remains readable but grants no execution or current authority) -->
5. Installation-authenticated raw uploads bind the original owner/run and logging decision and never grant execution, operation replay, renewal or SDK recovery. <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (REQ-OPERATOR-090/091: authenticated unredacted installed SDK retention) -->
6. Raw SDK uploads and parent evidence, including retained pre-admission observation bytes, persist in existing private owner state. <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (immediate parent finalization retains the refused HTTP body through its delayed EOF) --> <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture --> <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091: encrypted private raw artifact, independent verified readback) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (original=%s current=%s does not copy historical responses into the current archive) --> <!-- @impl: src/operators/activity.ts::retainDispatcherOwnerObservation --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (ordinary Host observations require original logging=%s and retain full values without execution renewal) -->
7. Private archive completeness requires authenticated persisted segment/receipt readback and verified byte reconstruction, never console output, HTTP success or successful execution. <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091: authenticated bounded manifest pages) --> <!-- @impl: src/operators/raw-capture-storage.ts::readRawCapture --> <!-- @impl: src/operators/raw-capture-storage.ts::verifyRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (incrementally verifies every large private record without changing collecting readback) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (persists each diagnostic input chunk before requesting the next and reconstructs all large bytes) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091: encrypted private raw artifact, independent verified readback) -->

**Notes:** See [protected raw runtime logs](../../documentation/lanes/operators.md#protected-raw-runtime-logs) for private persistence and pending package/hosted-delivery qualification; implementation tests do not establish platform delivery completeness.

**Constraints:**

- Unredacted protected capture, separate console redaction and bounded-wire privacy remain governed by [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs).
- Trusted transport and persisted logging do not widen read access, tenant access or execution authority.
- Existing authentication, original outcomes, limits, deadlines, accounting, uncertainty fences and local cancellation remain unchanged.
- Reconciliation streams bounded, ordered evidence parts; failed capture storage does not replace the business result, and incomplete exchange cannot authorize replacement. <!-- @impl: src/operators/prospective-reconciliation.ts::consumeProspectiveReconciliation --> <!-- @test: src/__tests__/operators/renovate-prospective-registry.test.ts (REQ-OPERATOR-061/090/091: %s bounded exchange preserves business outcome and complete multi-batch private bytes/error chains or explicit incompleteness) -->
- No interactive session, SDK storage/internal modification, new pin or dependency is required.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs), [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-087](#req-operator-087-protected-transport-cancellation)

**Verification:** Automated: [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts), [raw-capture-storage.test.ts](../../src/__tests__/operators/raw-capture-storage.test.ts), [renovate-prospective-registry.test.ts](../../src/__tests__/operators/renovate-prospective-registry.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts), [dispatcher-activation.test.ts](../../src/__tests__/operators/dispatcher-activation.test.ts)

**Status:** Partial

---

### REQ-OPERATOR-213: Original raw capture acknowledgements

**Intent:** An installed producer can reconcile its original private capture without overwriting evidence or gaining execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. An acknowledgement binds the capture ID to verified original payload byte length and SHA-256, independently of archive framing counts. <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (raw POST receipt identifies original JSON bytes independently of archive counts and preserves legacy fields) -->
2. An identical repeated completed upload returns its original verified receipt without rewriting the archive. <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (identical raw POST after a lost acknowledgement returns the original verified receipt without overwriting (cold=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (concurrent %s same-ID raw POSTs serialize without replacing a completed archive) -->
3. Conflicting, partial, corrupt or unavailable prior evidence refuses replacement rather than overwriting it or assigning a new capture identity. <!-- @impl: src/operators/raw-capture-storage.ts::rawCapturePresence --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (same capture ID with changed %s refuses and preserves the original bytes) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (%s prior evidence stays held on the original raw POST rather than being inferred absent) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (prior archive read failure cannot authorize a new raw writer or overwrite) -->
4. Cancelled or failed input cannot receive a complete acknowledgement. <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (an identical replay ending in %s cannot reuse a complete receipt or change the archive) -->
5. Cancellation releases a stalled upload reader. <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (cancelling a raw POST with a stalled body releases its reader without any complete acknowledgement) -->

**Notes:** Wire and qualification limits remain in [protected raw runtime logs](../../documentation/lanes/operators.md#protected-raw-runtime-logs).

**Constraints:**

- Original owner, run, deployment, policy and current protected-I/O checks remain mandatory.
- Diagnostic reconciliation grants no SDK admission, mutation replay, renewal or recovery authority.
- A complete upload acknowledgement requires authenticated persisted segment/receipt readback and verified byte reconstruction; console output, HTTP success or successful execution cannot substitute. <!-- @impl: src/operators/activity.ts::dispatcherInstalledCallback --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (REQ-OPERATOR-090/091: authenticated unredacted installed SDK retention) -->
- Pending local logs cannot delay verified replacement cleanup under [REQ-OPERATOR-107](#req-operator-107-exact-normal-dispatcher-activation).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs), [REQ-OPERATOR-091](#req-operator-091-protected-raw-logging-transport-and-delivery)

**Verification:** Automated: [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts)

**Status:** Implemented

---

<a id="operator-registry-contract"></a>
## Normative appendix: Operator Registry contract

The shared registry, management API, package and directed-profile contracts grant no additional authority. Codeflare owns generic Interface, Loader, lifecycle, resources, sessions, synchronization, GitHub/inference boundaries and publication fencing; Conductor owns Review business behavior. Codeflare retains generic host-side Pi sandbox/security confinement and its existing fixed protected-Action, packet and history adapters. These contracts do not claim those adapters were removed or that a new runtime was introduced; Conductor policy and operating procedure are linked above.

Under REQ-OPERATOR-002/013/032/039, historical internal records/default-entrypoint compatibility remain, while legacy HTTP administration and new Gate 1 execution are retired. REQ-OPERATOR-062 owns generic protected transport and exact delivery fencing; Dispatcher owns all Renovate assessment, admission, phase, retry and effect policy, including interpretation of retained legacy evidence. No Root publisher or scanner is an alternative live business path. Verification/status qualifiers in each record remain unchanged.

<a id="records"></a>
### Records

These shared records are not permission grants or an exhaustive serialization of private helpers.

```ts
type OperatorProfile = 'conductor' | 'dispatcher';
type OperatorRealm = 'internal' | 'external';
type OperatorGrant = { users: string[]; groups: Array<{ issuer: string; id: string }> };
type GitHubReleaseSource = {
  kind: 'github-release'; repositoryUrl: string; repositoryId: number;
  credentialConfigured: boolean; approvedWorkflow: { id: number; ref: string };
};
type OperatorRelease = {
  id: string; operatorId: string; githubReleaseId: number; sourceCommit: string;
  manifestDigest: string; bundleDigest: string; interfaceVersion: 1; approved: boolean;
};
type OperatorInstallation = {
  id: string; operatorId: string; name: string; releaseId: string | null;
  revision: number; enabled: boolean;
  policy: { capabilities: string[]; resourceProfileId: string | null; sourceResponseBytes?: number };
};
```

The acquisition PAT is registration/source-replacement input only, write-only and never returned. Repository URL is also validated input but remains public source metadata; it is not a secret. Release approval and enablement are separate. Retained default-entrypoint state uses its compatibility adapter and cannot reinstate retired registration routes or Gate 1.

Current retained release metadata includes verified `tagName?: string` and `publishedAt?: string`; older gaps remain distinguishable. Name/description are verified display projections, not changes to immutable release identity. REQ-OPERATOR-044/049/066 preserve those semantics. Installation configuration is bounded and public readback returns a configuration object without replacing the shared policy/revision/release shape.

<a id="management-api"></a>
### Management API

All routes are Enterprise-only and reauthorize server-side. Unknown fields fail validation. List results are authorization-filtered and use `{ items, cursor }` with default 50/max 100.

One admin-owned control record lives in the existing OperatorRegistry:

```ts
{ revision: number, managers: OperatorGrant,
  ceiling: { capabilities: string[], resourceProfileIds: string[], sourceResponseBytes?: number } }
```

Missing controls mean revision 0 and empty grants/ceiling. Only a current verified human platform admin may read/change this record. Other managers need its explicit eligibility grant AND the operator's manager grant; request-body ACLs cannot grant global eligibility. Verified platform-admin management authority is preserved, but ceiling restrictions apply to everyone. A null resource profile requests no profile; other IDs and capabilities must be within the ceiling, and installation policy must only narrow its operator. Recheck controls/current grants after upstream I/O and CAS the controls revision with target mutations; no separate ACL service or hierarchy.

The optional `sourceResponseBytes` field is a positive safe integer in management validation; the configured Environment ceiling remains mandatory. Every omitted value means1048576 (1 MiB), including older saved records; installation allowance ≤ operator allowance ≤ Environment ceiling, without implicit raised inheritance or clamping. Edits preserve pins, scope, grants and saved installation policies, disable enabled installations and require explicit re-enablement. Out-of-ceiling policies cannot be enabled or admitted. The source allowance does not increase request, inference, result or SDK-history bounds.

The three byte fields default to1048576 (1 MiB), not extra model context. Input-adjacent autorenew icons reset drafts to these defaults; saving uses the same authorization, validation and revision fences. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains limit ownership and resets inference to its default without changing other fields) -->

| Method and route | Body / result |
|---|---|
| `GET /api/operator-management/access` | admin-only global management-control record |
| `POST /api/operator-management/access` | admin-only `{ revision, managers, ceiling }` → revision-CAS control record |
| `GET /api/operator-management/operators` | filtered catalog; query `cursor`, `limit`, `query`, `profile`, `realm`, `state` |
| `POST /api/operator-management/operators` | `{ repositoryUrl, githubPat, profile, realm, managers, invokers, policy }` → disabled operator projection; omitted `realm` defaults to `internal` |
| `GET /api/operator-management/operators/:operatorId` | operator, releases, installations and grants, never PAT/ciphertext |
| `POST /api/operator-management/operators/:operatorId/source` | `{ revision, repositoryUrl, githubPat }` → operator projection; source/trust change invalidates approval; PAT remains write-only |
| `POST /api/operator-management/operators/:operatorId/releases/refresh` | `{ revision }` → discovered releases only; reload detail for the new revision |
| `POST /api/operator-management/operators/:operatorId/installations` | `{ name, policy, revision, configuration? }` → disabled installation; omitted configuration is `{}` |
| `POST /api/operator-management/installations/:installationId/configure` | `{ revision, policy, configuration }` → installation; configuration JSON bounded to 64 KiB |
| `POST /api/operator-management/installations/:installationId/promote` | `{ releaseId, revision }` → approved pinned disabled installation |
| `POST /api/operator-management/installations/:installationId/enable` | `{ revision, enabled }` → installation |
| `POST /api/operator-management/operators/:operatorId/grants` | `{ managers, invokers, revision }` → operator projection |
| `POST /api/operator-management/operators/:operatorId/capabilities` | `{ revision, capabilities, sourceResponseBytes?, inferenceRequestBytes?, operationLimit?, loggingEnabled?, inferenceAttemptLimit?, submissionAttemptLimit?, ...capacityFields? }` → scoped operator projection; Dispatcher-only inference bytes/attempts/operation capacity, preserved installation policies, changed limits disable enablement |
| `GET /api/operator-management/options` | authorized configured users, verified issuer-bound groups and limits; non-admin managers do not receive the full directory |

Outcomes use existing error envelopes: validation 400, unauthenticated 401, denied/non-enumerating 404, conflict 409, unavailable/upstream failure 503. CSRF-protected mutation failure may return the existing 403; the old outcome summary is not an exhaustive status-code allowlist. A public invocation cannot select human identity, resource authority, source credentials, publisher authority or arbitrary artifact URLs. Management's explicitly authorized source input and bounded policy resource IDs are not prohibited by that invocation restriction. Realm remains compatibility metadata: the UI does not make it a security choice, even though the API retains the field/query for compatibility.

Installed invocation uses existing `POST /api/operator-activities` with `{ installationId, invocation }`, returning the existing prepared activity/start-capability envelope. The parent resolves installation/release/profile/configuration and verifies independent invocation rights before admission. Legacy `{ operatorId, invocation }` remains a compatibility shape for retained registrations; alternatives are exclusive, and retired Gate 1 is denied before I/O. Neither path accepts execution identity, profile or resource authority from the caller.

Protected Review enrollment/discovery/claim and publication remain separately governed by REQ-OPERATOR-053–056/064/072, not release provenance. No management shape can forge an activated protected binding.

<a id="parent-capability-operations"></a>
### Parent capability operations

The platform derives identity, input digest, release, installation and resource scope before loading a package. A package receives only its profile-specific fetcher. Package-owned Flue/Renovate execution receives activity-scoped parent primitives and the fixed non-authorizing diagnostic below. Application workflow decisions use authenticated normal control; Root treats their checkpoint, context and output as bounded opaque JSON, not a parent implementation of the model/tool loop. The generic Conductor uses REQ-OPERATOR-050's owned-session boundary, not Dispatcher session authority.

Dispatcher production requests use `https://operator.internal` and JSON bodies. Both inference request and response bodies use the admitted operator's `inferenceRequestBytes`, default1MiB, configurable through `Number.MAX_SAFE_INTEGER`; the stored field/API name remains unchanged. Platform limits still apply. Other request and non-source primitive response envelopes use admitted dispatcherRequestBytes (default1MiB). Source settings do not configure inference bytes; repository-only source responses retain their independent hierarchical allowance. An Activity admits at most its original `operationLimit` charged reservations (default1024), including inference successors; metadata and response bodies are separate bounded values. Oversized/invalid output and unresolved logical completion fence the lease. Only future-marked inference uses the bounded successor contract below; unknown mutations retain REQ-OPERATOR-062's authorized readback resolution without replay. A non-null Dispatcher resource profile is rejected until an existing parent resource resolver supports it; this slice adds no resolver or setting for one.

- Legacy `/v1/dispatcher/github/read` projections are not a live Root Renovate policy path. Application source selection, evidence validation and verdicts belong to [Dispatcher](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md); historical records remain immutable.
- The generic `/v1/dispatcher/state` contract and authenticated `/control/plan` handoff are documented in [the API reference](../../documentation/lanes/api-reference.md#application-workflow-control). They reuse existing Registry storage and normal hosting, with no new namespace, authority or scheduler. Integration/qualification is pending.
- `POST /v1/dispatcher/inference`: `{ operationId, input: { messages, tools?, tool_choice?, max_tokens?, temperature?, stream?, stream_options? } }`. Messages contain 1–inferenceMessageLimit JSON values (default256); tools are bounded by inferenceToolLimit (default128). `max_tokens` is an integer 1–inferenceTokenLimit (default32768), using inferenceDefaultTokens (default8192) when omitted; temperature is 0–2; stream is boolean; if present `stream_options` is exactly `{ include_usage: true }`. The installation must permit `inference`. The parent selects only the current human default eligible route/reasoning and sends OpenAI Chat Completions wire through `LlmInterceptor`; no child-selected model, identity, token, URL or headers are forwarded. Trusted stable Activity ID is the existing native inference replay namespace, not a workspace session or additional permission.
- `POST /v1/dispatcher/diagnostic`: exact `{ "stage": "fetch-rejected" }` or `{ "stage": "http-rejected", "status": 300..599 }`. At most 256 bytes are read within 250 ms and at most eight valid reports per live Activity instance/generation are logged with binding-trusted identity. It creates no protected receipt, renewal, replay, settlement or result. Tail is separately filtered and supplementary. Malformed, stale and unauthorized reports fail closed; no child error text, model input or provider body is forwarded.
- Historical facet ABI only (not the normal-host application workflow): the capability's RPC methods are the nine pinned Agents facet schedule/list/cancel, keepalive and fiber-registration methods. Paths must name the exact Activity and fixed `dispatcher` facet. Only Flue's `__flueWakeAgentSubmissions` callback is schedulable, with bounded timing/counts; root callbacks and foreign paths are denied. No direct egress or unrestricted parent namespace is supplied. For legacy code outbound is null; repository-only code may use the parent-authorized standard-fetch adapter, not direct networking.

The parent rejects unknown routes, mismatched activity/generation, expired/cancelled authority, changed operation digest and capability/resource requests outside installed policy. Dispatcher routes never create or expose a session/container. Outcomes are bounded and structured; upstream credentials remain parent-owned. Legacy comment/merge and separately fenced publisher contracts stay separate from generic transport; parsing a route never grants an effect.

<a id="dispatcher-capacity-defaults"></a>
#### Admitted capacity defaults

These optional operator policy fields also belong to the revision-fenced capabilities mutation. Omission preserves stored values; effective no-ops retain revisions/enablement. A changed capacity disables installations without changing their pins or restrictions. Each UI field describes its units and resets its own draft through the right-edge icon; saving remains explicit. The original receipt supplies every protected operation's capacity, never current edited policy or child input. Provider/platform limits, protocol shapes, original authority deadlines and uncertain-write fences remain independent.

| Field(s) | Default | Meaning |
| --- | --- | --- |
| inferenceMessageLimit / inferenceToolLimit | 256 / 128 | Complete inference messages / declared tools |
| inferenceTokenLimit / inferenceDefaultTokens | 32768 / 8192 | Maximum / omitted output-token request; default ≤ maximum |
| dispatcherRequestBytes | 1048576 | Non-inference request and non-source response envelope bytes |
| sourceRequestChars / sourceUrlChars | 262144 / 16384 | Source body / URL UTF-16 length units |
| commentChars / targetCommentChars | 16384 / 8192 | Generic / admitted-target comment UTF-16 length units |
| resolutionReadbackLimit | 128 | Matching receipts per uncertainty resolution |
| assessmentBytes | 1048576 | Complete serialized assessment bytes |
| updatePageBytes / projectedRecordBytes | 33554432 / 4194304 | Streamed SDK page / retained record bytes |
| completionObservationLimit / toolObservationLimit | 256 / 8192 | Retained completion / tool observations |
| preflightBytes / preflightObservationLimit | 4096 / 256 | Seal-preflight bytes / observations |
| readinessBytes / readinessObservationLimit | 4096 / 256 | Readiness bytes / observations |
| sourceTimeoutMs / releaseReadTimeoutMs | 30000 / 30000 | Source operation / release research milliseconds |
| guideReadTimeoutMs / composeReadTimeoutMs | 60000 / 60000 | Guide / compose research milliseconds |
| checkRunPageLimit / checkRunPageSize | 100 / 10 | Check-run pages / runs per page; page size ≤100 |
| guideBytes | 262144 | Verified upstream guide blob bytes |
| driveTimeoutMs / driveResponseBytes | 120000 / 1048576 | Separate drive milliseconds / response-update bytes |
| inferenceRetryBaseMs / inferenceRetryMaxMs | 2000 / 8000 | Persisted successor-delay base / cap; base ≤ cap |

Positive safe integers are required. All research/drive waits remain bounded by original authority. Source responses retain installation ≤ operator ≤ Environment and default1MiB; no additional fixed1MiB platform ceiling blocks an authorized higher Environment allowance. These controls do not alter SDK persistence, package/compiler bytes, source mappings, identifier formats, model context or result authority. Configurable projection bounds preserve overflow/truncation markers rather than advertising incomplete evidence as successful completion.

Verification: local implementation and behavioral coverage only; exact-head CI, browser rendering and hosted end-to-end acceptance remain unverified. <!-- @impl: src/operators/dispatcher-capacity-limits.ts::dispatcherCapacities --> <!-- @impl: src/operators/operator-runtime-capability.ts::parseDispatcherOperation --> <!-- @impl: src/operators/dispatcher-result.ts::readDispatcherUpdates --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: configured non-inference UTF-8 envelope and text bounds retain complete wire values) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts -->

### Future inference recovery contract

The parent-only preparation marker and admitted lease pin `inferenceAttemptLimit` (default4, positive safe integer including the initial request). Missing markers never opt historical work into recovery. Existing child operation IDs/input hashes and wire remain unchanged. A logical chain has an O(1) head, individual attempt metadata and immutable bounded body references; unknown predecessors are not refunded or relabeled successful.

Each attempt reserves operation capacity before dispatch. Identical live deliveries join; changed input conflicts. Unclaimed reservations reconcile without new charges, including lost allocation acknowledgements. Owner epochs reject stale results. A lost in-flight owner may receive a charged successor after persisted delays doubling from admitted inferenceRetryBaseMs to inferenceRetryMaxMs (defaults2/4/8seconds, capped at8seconds thereafter). Attempt count, operation budget, original deadline, current authority and pinned route/reasoning all constrain recovery.

Full-body classification retries supported transient HTTP/stream failures and incomplete completion, not sampled log observations. Known terminal protocol errors, including context-overflow signals, remain immutable SDK inputs without paid same-input retries. Invalid encoding/structure, oversize, lost authority or unresolved persistence cannot authorize fresh I/O. A usable or known terminal response commits once to the unchanged logical cache key. Exhaustion returns409 `OPERATOR_INFERENCE_RECOVERY_EXHAUSTED` and fences unresolved completion. Possible duplicate model cost is accepted; exactly-once upstream inference is not claimed. Repository mutations and historical unknown Activities remain nonrepeatable.

### Repository-only source, receipt and resolution wire

Repository-shaped invocation remains supported. Root passes immutable installation configuration/input and nonsecret runtime settings; Dispatcher validates configured repository selection, defaults and all Renovate policy. `manifest.application` declares control version, optional configuration schema and optional schedule pointers, never executable policy. Existing Loader compatibility supplies `env.OPERATOR`, validated `env.GITHUB_API_ORIGIN` and decimal `env.OPERATOR_SOURCE_RESPONSE_BYTES`; normal installed hosting uses public initial data. No caller configuration grants GitHub, inference or scheduling authority.

POST JSON through OPERATOR to `https://operator.internal/v1/dispatcher/source`:

```ts
{ operationId: string, url: string, method?: 'GET' | 'POST' | 'PUT', body?: string }
// Parent HTTP 200 envelope, not a claim of remote success:
{ url: string, status: number, headers: Record<string,string>, body: string }
```

IDs match `[A-Za-z0-9_-]{1,128}`. URL is HTTPS, bounded by admitted sourceUrlChars (default16384 UTF-16 units), without credentials, fragment or nondefault port; normalized HTTPS `:443` is permitted. GET is default and forbids body; POST/PUT require a string body sent verbatim with parent-selected JSON content type. String body is bounded by sourceRequestChars (default262144 UTF-16 units); encoded request obeys dispatcherRequestBytes (default1MiB). Upstream UTF-8 body and final encoded envelope both obey approved `sourceResponseBytes`; escaping and headers count. Requests/inference/final results/SDK history do not inherit the source allowance. POST/PUT must use GITHUB_API_ORIGIN and existing authenticated GitHubInterceptor. Internet GET uses approved EgressController/Gateway. No caller identity, credential, selector or header map is accepted. Redirects are manual. Response headers are limited to content-type, etag, last-modified, date, link and location. Current human authority, pins, capabilities, generation, cancellation and original expiry gate every operation.

Loader globalOutbound's parent adapter supports standard GET/POST/PUT only with `x-codeflare-operator-operation-id`; string bodies are bounded, caller headers cannot select upstream headers and credential-bearing requests deny. It unwraps the source envelope into a standard Response, retaining parent failure codes. This is intercepted transport, not direct egress.

Completed identical requests return cached receipts. Changed immutable arguments return HTTP 409 `OPERATOR_OPERATION_CONFLICT`. Uncertain mutation returns HTTP 409 `OPERATOR_OPERATION_UNKNOWN`, never resends and preserves the live generation for safe reads. Do not replace IDs after uncertainty. Any unresolved operation fences final result collection.

POST JSON to `https://operator.internal/v1/dispatcher/receipt`:

```ts
{ operationId: string }
// HTTP 200
{ operationId: string, generation: number, requestDigest: string,
  method: 'GET' | 'POST' | 'PUT', url: string,
  phase: 'reserved' | 'unknown' | 'completed', responseDigest?: string,
  operationCount: number, operationLimit: number }
```

Request digest is SHA-256 of `JSON.stringify({path, body})` for parsed immutable operation: use returned digest, not reconstruction. Response digest is SHA-256 of exact persisted response body (the source envelope, not just inner body). Projection exposes no credential, journal internal or remote body. Count includes all Activity journal entries, inference and earlier generations; it is an observation, not a capacity reservation or permission for unbounded inference.

The application validates domain evidence under its [own contract](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-dispatcher-006-original-evidence-get-recovery). Root validates the original operation and later immutable read receipts. POST to `https://operator.internal/v1/dispatcher/resolve`:

```ts
{ operationId: string, requestDigest: string,
  readbacks: Array<{ operationId: string, requestDigest: string, responseDigest: string }> }
// HTTP 200
{ resolved: true, operationId: string, requestDigest: string }
```

There must be 1 through the original admitted `resolutionReadbackLimit` unique references (default 128); application input cannot override that capacity. Parent verifies original unknown mutation/digest and every immutable completed successful GET receipt reserved later than that mutation in the same currently authorized Activity/generation. It durably records references and caches resolution. Identical resolution is idempotent; changed references conflict. Invalid/unavailable references stay unknown; authority loss denies. Parent does not interpret domain semantics or assert remote success. Resolved mutation's cached response is this resolution object, not a fabricated upstream envelope: consumer uses resolve receipt rather than unwrapping it as source response. Generic transport does not invoke legacy publisher routes, convert POST to GET, require blanket admin, add anonymous routing or change interceptor auth. Package owns domain safeguards and their limitations.

<a id="package-release-files"></a>
### Package release files

Each immutable GitHub release supplies exactly `operator-manifest.json`, `operator-bundle.json` and `operator-provenance.json`. Manifest extends existing v1 metadata with profile, declared input/output schemas and requested capability names. Parent verifies repository identity, approved workflow/ref, source commit and asset/bundle digests before approval. Package requests never grant capability. Compiler deterministically emits existing approved schemas, exact resource digests/sizes and matching discovery manifest; it rejects unsafe paths and package-supplied policy, bindings, credentials, environment or outbound authority. The compiler/package ABI and exact compiler pin remain unchanged.

<a id="dispatcher-durable-host"></a>
### Dispatcher durable host

REQ-OPERATOR-047/048 extend the existing admission/lifecycle owners, not a second runtime. Approved new Dispatcher packages use their normal generated Flue Worker/DO and public SDK admission/read/abort. Root owns the original Activity lease, current grants, operation journal, exact receipt observation, cancellation and collection; the application owns domain state, phases and outcomes. Historical private-facet artifacts remain evidence for their original source only, never the new normal-host contract.

One lease retains original generation, input/configuration/release, deployment, dispatch keys and expiry. Async admission and pending observations cannot manufacture waiting, renew authority or create replacement work. Matching completed or failed SDK proof precedes the next opaque application decision; failed evidence follows the [exact settlement wire](../../documentation/lanes/api-reference.md#application-workflow-control). After SDK work, final collection requires the designated successful final receipt; initial no-work completion follows REQ-OPERATOR-048 AC4. Both retain declared schema/byte bounds and generic journal fences. The application validates domain disposition coverage.

Cancellation fences before public SDK abort. Unknown mutations never replay, and old SDK records/identities are not rewritten or reopened. Shared installation hosting is not per-run sandboxing or physical destruction. The normal-runtime and ownership-extraction candidates still require exact-source checks and separately authorized hosted acceptance; no retired workload or historical facet result establishes it.

<a id="task127-actionable-bounded-diagnostics-amendment"></a>

### REQ-OPERATOR-097: Retained Dispatcher source evidence reads

**Intent:** Packages recover archived original evidence without retaining duplicate bodies in their working state or causing another upstream operation.

**Applies To:** System

**Acceptance Criteria:**

1. An authenticated receipt read returns retained source bytes only for an original completed GET matching generation, URL and request/response digests. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (recovers the original envelope after reconstruction without new source effects or budget consumption) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (recovers $name without changing the original URL proof or envelope digest) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (rejects proof URLs beyond the admitted capacity before reading archived bytes) -->
2. Missing or corrupt retained bytes refuse without upstream fallback or altering the original operation. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (refuses %s retained bytes without falling through to an upstream GET) -->
3. Mismatched evidence identity refuses without reserving or executing another operation. <!-- @impl: src/operators/operator-runtime-capability.ts::parseDispatcherOperation --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (refuses a mismatched %s without issuing another source operation) -->
4. Existing session, lease, generation and deadline fences govern release of retained bytes. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (retains the existing %s authority fence before releasing source bytes) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (refuses retained bytes when the admitted deadline expires during digest verification) -->
5. Reads preserve original uncertainty, operation consumption and settlement; they never turn a mutation into readable GET evidence. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (cannot release or replay an uncertain mutation as retained GET evidence) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (recovers the original envelope after reconstruction without new source effects or budget consumption) -->

**Constraints:**

- Optional source proof extends the existing receipt wire; metadata-only receipts remain unchanged.
- Session authority is checked before the receipt transaction. The later release check enforces the local lease/admission deadline, not fresh external Access membership.
- Existing source-envelope byte/header restrictions remain mandatory.
- No new storage service, execution authority, retry, SDK modification or credential exposure.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [dispatcher-retained-source.test.ts](../../src/__tests__/operators/dispatcher-retained-source.test.ts)

**Status:** Implemented

---
