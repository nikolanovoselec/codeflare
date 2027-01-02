<a id="operators"></a>
<a id="operator-registry"></a>
# Operators

<a id="domain-dependencies"></a>
Operator identity, installation, admission, execution, confinement, persistence, webhook and user-surface contracts. Dispatcher supports Enterprise and onboarding. Conductor, boundary Actions and webhooks remain Enterprise-only. This is the owner of generic runtime requirements; application requirements reside in their operator repositories. Existing authentication, enterprise authorization, session admission/lifecycle, storage, setup and provider routing remain their own authorities: Operator restrictions can narrow but never extend those permissions. Root sessions and existing human/local-review behavior remain unchanged. Required merge-check activation remains out of scope.

**Domain owner:** Backend (Worker), container host and enterprise frontend

Codeflare owns the generic Worker/container platform, compiler, runtime, baked seed, Operator Interface and publication fences. [Conductor requirements](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md) own Review packet, orchestration, result, history/reassessment and publication policy. Conductor also owns operating procedure; its separate guide is not available on `develop`. Dispatcher owns Renovate policy. Generic host-side Pi confinement remains Codeflare-owned. Fixed protected-Action, packet and history adapters still exist here; this documentation split does not move their implementation or security obligations. Managed content belongs to curation; non-default operational values and secrets belong to the private operator library.

Historical evidence is not current-head or deployment acceptance. The normative appendix owns the concrete shared registry contract; its schemas and capability wires are subordinate to the corresponding authorization and lifecycle requirements. Legacy record fragments remain explicit aliases in this canonical owner.

**Dispatcher applicability.** Only application packages running in private Workers may start new work. The platform owns Flue; installation deployment and connection credentials are not execution authority. No migration, replay, retention or readback of superseded Dispatcher records is required. Cutover cannot reactivate an old timer or make an outstanding write safe to repeat. Conductor is unchanged.

## Human identity, policy and protected authority

<a id="req-operator-001-verified-human-access-claims"></a>
### REQ-OPERATOR-001: Verified human Access claims

**Intent:** The platform verifies the deployment’s human credential, keeps its original expiry and rejects substitution without changing ordinary login behavior.

**Applies To:** User

**Acceptance Criteria:**

1. A reusable verifier returns subject, email, issuer, audiences, issued-at and expiry from a signed, valid human Access application token; it returns no raw credential. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (REQ-OPERATOR-001: verified human Access context) -->
2. Missing/empty human subject or email, a non-application token, or service-token provenance is rejected even if the token otherwise passes existing email authentication. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (REQ-OPERATOR-001: verified human Access context) -->
3. Invalid signature, issuer, audience, expiration, issued-at or not-before claims fail closed under the same validation rules as the existing email API. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (REQ-OPERATOR-001: verified human Access context) -->
4. Enterprise requires verified Access; only onboarding accepts an active account’s app-signed session bound to its numeric GitHub subject, issuer and login application, rejecting caller identities, Enterprise groups on onboarding, service authentication, unsupported deployments and cross-mode credentials. <!-- @impl: src/lib/operator-identity.ts::requireOperatorPrincipal --> <!-- @test: src/__tests__/operators/onboarding-identity.test.ts (binds the signed GitHub subject to its own issuer and audience and never trusts posted Access headers) --> <!-- @test: src/__tests__/operators/onboarding-identity.test.ts (rejects invalid and expired cookies, non-GitHub subjects, unsupported deployments and Access substitution) -->
5. Stricter Operator eligibility leaves ordinary email verification and its callers’ accepted claim shapes and results unchanged. <!-- @impl: src/lib/jwt.ts::verifyAccessJWT --> <!-- @test: src/__tests__/lib/jwt.test.ts (JWT verification / REQ-AUTH-003 (CF Access JWT validation + JWKS caching)) -->

**Constraints:**

- Human-context execution accepts no service, setup, unrelated session token or caller email fallback.
- This verifier does not itself grant enterprise access, resolve buckets, renew tokens or admit an activity.

**Priority:** P0

**Dependencies:** [REQ-AUTH-003](authentication.md#req-auth-003-cf-access-mode-for-all-other-deployments), [REQ-AUTH-021](authentication.md#req-auth-021-onboarding-mode-sign-in-choices-and-access-request-flow)

**Verification:** Automated: [jwt.test.ts](../../src/__tests__/lib/jwt.test.ts), [Onboarding identity](../../src/__tests__/operators/onboarding-identity.test.ts)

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
4. Human-authority expiry blocks new protected work and uploads. Recheck the sealed onboarding credential against the original subject and active account before effects and scheduling. Role or account revocation cannot be bypassed with a refreshed session. <!-- @impl: src/lib/operator-identity.ts::recheckOperatorSession --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-003: blocking an onboarding owner after preparation stops the next source read) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (REQ-OPERATOR-003: revoking the onboarding owner before a due %s delivery prevents admission) --> <!-- @impl: src/operators/activity.ts::beginDrive --> <!-- @impl: src/operators/activity.ts::authorizeSyncWrite --> <!-- @impl: src/operators/activity.ts::recordSyncUploaded --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003 AC4: shorter reauthentication fences prepared uploads but preserves sealed replies) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (queues authorized intent only when registry artifact and policy identities match) --> <!-- @test: src/__tests__/operators/execution-context.test.ts (REQ-OPERATOR-003: protected verified execution context) -->
5. Public activity projections expose no credential. The parent encrypts exactly one credential and never forwards an onboarding cookie as an Access assertion. <!-- @test: src/__tests__/operators/onboarding-identity.test.ts (REQ-OPERATOR-003: reopens only encrypted session authority and rechecks account, role and original subject) --> <!-- @impl: src/operators/execution-context.ts::projectOperatorExecution --> <!-- @test: src/__tests__/operators/execution-context.test.ts (REQ-OPERATOR-003: protected verified execution context) -->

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
7. Private and curated source ceilings only narrow current authority and declared permissions, including existing installations. Each requires explicit R2 permission under the environment `storage` ceiling in Enterprise and onboarding. Review and Catalog disclose scoped storage. Copies never inherit creator grants. <!-- @impl: src/operators/policy.ts::limitsWithinEnvironment --> <!-- @impl: src/operators/catalog-submission.ts::catalogPermissions --> <!-- @test: src/__tests__/operators/operator-storage-access.test.ts (REQ-OPERATOR-014/233/235: %s enforces the applicable limit on private and reviewed copies) --> <!-- @impl: src/operators/registry.ts::managementSelection --> <!-- @impl: src/operators/policy.ts::sourceRestriction --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (REQ-OPERATOR-014: private pins cannot claim curated trust and reductions stop already-enabled installations) -->

**Constraints:** Policy can narrow but cannot grant authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration)

**Verification:** Automated: [policy.test.ts](../../src/__tests__/operators/policy.test.ts), [inference-selection.test.ts](../../src/__tests__/operators/inference-selection.test.ts), [interception-policy.test.ts](../../src/__tests__/operators/interception-policy.test.ts), [registry-policy.test.ts](../../src/__tests__/operators/registry-policy.test.ts), [Private and curated limits](../../src/__tests__/operators/registry-application-recovery.test.ts), [Storage limits](../../src/__tests__/operators/operator-storage-access.test.ts)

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
- Check the current user or original delegation, package, installation and live step on each Dispatcher operation, resume, retry and redirect.
- Recheck after renewal, before persisting a rotated GitHub grant and before sending the repository request.
- Return publisher-match evidence, never the owner profile.
- Reject reflected credentials and ungranted R2, portal and specialized destinations before forwarding. <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @impl: src/operators/activity.ts::dispatcherSourceCurrent --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (revocation during GitHub renewal prevents the pending repository send) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-004/062: Dispatcher caller authority and routing) -->
- Specialized service credentials never enter child-controlled state.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-014](#req-operator-014-restrictive-operator-policy)

**Verification:** Automated: [interception-policy.test.ts](../../src/__tests__/operators/interception-policy.test.ts), [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [github-interceptor.test.ts](../../src/__tests__/github-interceptor.test.ts), [cloudflare-browser-interceptor.test.ts](../../src/__tests__/cloudflare-browser-interceptor.test.ts), [operator-env.test.ts](../../src/__tests__/container/operator-env.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-232: Dispatcher GitHub branch protection evidence

**Intent:** Dispatchers can distinguish explicitly absent classic branch protection from an inaccessible resource without receiving upstream error data.

**Applies To:** User

**Acceptance Criteria:**

1. Only an authorized, query-free `GET /repos/{owner}/{repo}/branches/{branch}/protection` returning GitHub’s explicit JSON 404 may expose the fixed `Branch not protected` message, on both direct and strict routes. <!-- @impl: src/github-interceptor.ts::dispatcherGithubError --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (retains only explicit GitHub branch-protection absence through the journal (strict=%s)) -->
2. All other GitHub errors retain their status with an empty body, including mutation errors and generic, incomplete, oversized, contradictory or credential-reflecting responses (even in JSON-escaped keys or values). <!-- @impl: src/github-interceptor.ts::dispatcherGithubError --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps repeated fields and escaped credential reflections opaque on original read and replay) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (does not turn ambiguous GitHub errors into evidence of absent protection) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (does not disclose protection evidence for a mutation) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (never promotes an oversized protection response into policy evidence) -->
3. Repeated top-level `message` or `status` fields make a response ambiguous even when the keys use different JSON escapes. <!-- @impl: src/github-interceptor.ts::safeProtectionFields --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps repeated fields and escaped credential reflections opaque on original read and replay) -->
4. Journal replay requires current authority and returns the original filtered result without another GitHub request. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (retains only explicit GitHub branch-protection absence through the journal (strict=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps repeated fields and escaped credential reflections opaque on original read and replay) -->

**Constraints:**

- Never forward upstream error headers or raw error bodies.
- The configured response size limit applies before classification.
- Absence of classic protection does not authorize a merge or bypass application policy.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception)

**Verification:** Automated: [Dispatcher protected tools](../../src/__tests__/operators/dispatcher-protected-tools.test.ts)

**Status:** Implemented

---

<a id="req-operator-007-operator-aware-inference-selection"></a>
### REQ-OPERATOR-007: Operator-aware inference selection

**Intent:** Operator defaults and restrictions reuse current provider eligibility rather than grant new inference access.

**Applies To:** User

**Acceptance Criteria:**

1. New Dispatcher runs use the execution owner’s exact verified Codeflare default: managed native targets and dynamic routes require current eligibility and all explicit restrictions; Pi permission never implies selection. Conductor retains trusted selection and inheritance; provider-default differs from Off. <!-- @impl: src/operators/inference-selection.ts::resolveOperatorInference --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-007: operator inference intersection) --> <!-- @impl: src/operators/inference-selection.ts::resolveDispatcherDefault --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-007: Dispatcher always narrows the configured default) --> <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-OPERATOR-048: Dispatcher uses real native inference with stable Activity-isolated signed tool replay) -->
2. Unsupported or unauthorized source/route/model/reasoning selection fails without substitution or clamping, including unsupported Off; child payload and lane/resource settings cannot override trusted selection. <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (refuses an explicit conflicting $name without admission, substitution or saved-profile writes) --> <!-- @impl: src/operators/inference-selection.ts::resolveOperatorInference --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-007: operator inference intersection) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007: profile discovery refuses %s without fallback or changes to admitted work) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-047: private Native generation refuses %s before provider I/O) -->
3. Supported Direct/Pi paths enforce admitted route/model and trusted attribution. Managed chat completions rewrite reasoning, managed Responses rewrites only the model, and the native factory enforces reasoning separately. <!-- @impl: src/llm-interceptor.ts::LlmInterceptor --> <!-- @impl: src/container/container-interception.ts::llm --> <!-- @impl: src/container/container-interception.ts::getNativeOperatorPiSession --> <!-- @impl: host/src/operator-pi-sdk.ts::createProvisionedOperatorPiFactory --> <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-OPERATOR-007: enforces parent-trusted route/reasoning over child payload and stamps trusted attribution) --> <!-- @test: host/__tests__/operator-pi-isolated-runner.test.js (REQ-OPERATOR-007/021/047: native root and actual approved children send the admitted Codex model at Low despite High options) -->
4. Native selection inherits the execution owner’s saved logical provider/model and SDK-supported authentication, subject to existing approvals and personal-provider permission. Onboarding is native only. Reject Gateway fallback, missing authority, cancellation and unsupported deployments before transport. <!-- @impl: src/lib/personal-pi-forwarding.ts::forwardPersonalPi --> <!-- @impl: src/llm-interceptor.ts::LlmInterceptor --> <!-- @test: src/__tests__/personal-pi-interception.test.ts (REQ-OPERATOR-007: private Dispatcher forwarding enforces native-only ownership: %s) --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/048: saved native configuration completes within the unchanged 30s budget and original deadline under finite authorization latency) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: verified Native generation, rotation and exact replay (%s)) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile -->
5. Pin only nonsecret inference identity. On manual and delegated recovery recheck the full selection under current authority; never refresh a grant or substitute a new default. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/048: private profile retains the original selection digest without giving it to the application) --> <!-- @impl: src/operators/inference-selection.ts::parseNativeOperatorInference --> <!-- @test: src/__tests__/operators/inference-selection.test.ts (REQ-OPERATOR-007: parent-prepared native inference narrowing) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007: a changed default fences a cold pending assessment (delegated=%s)) -->
6. Normal Dispatcher Native reasoning follows owner R2 exact-model → global → provider-default null independently of Gateway reasoning configuration. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::dispatcherNativeModel --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (uses the saved Codex subscription over SSE and never an ambient login, WebSocket or duplicate purchase) --> <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (inherits exact-model R2 Off instead of global High or legacy installation Low without changing saved preferences) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: normal Native admits saved R2 %s independently of Gateway Low) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: normal Native retains $scope $check authorization) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (shows effective native reasoning origin $source without changing admitted inference identity) -->
7. Conductor reasoning follows installation override → saved model → saved global → Medium. <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-007/047: Conductor reads only the owner fixed Pi keys and prepares native Low) --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (admits matching saved OpenAI/model at installation Low without changing saved global/model High) --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (refuses an explicit conflicting $name without admission, substitution or saved-profile writes) -->

**Notes:** Native and Gateway inference scope is documented in [Verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Native Responses requires the provider/model-specific SDK wire mapping for the supported, admitted reasoning level. <!-- @impl: src/operators/native-pi-profile.ts::validateNativePiEgress --> <!-- @test: src/__tests__/personal-pi-interception.test.ts (REQ-OPERATOR-007: native Responses accepts only the admitted provider-specific Astra effort) -->
- Legacy Dispatcher installation reasoning overrides are inert for new admissions and never grant approval.
- Existing non-Dispatcher Pi and Conductor behavior is unchanged.
- For existing non-Dispatcher Pi execution, no application allowlist, built-in-only lookup or provider-family substitution narrows the configured runtime.
- Source approval neither authorizes another owner/installation nor relaxes Conductor’s restricted factory.
- Managed defaults never open Pi settings or credentials.
- Profile selection cannot grant another route even when eligibility lapses. <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: Dispatcher owner Gateway default) -->
- The shared managed provider keeps verified route eligibility and provider-default reasoning distinct from Off; non-inference jobs require no SDK profile. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-007/048: private profile retains the original selection digest without giving it to the application) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (retains owner provider-default null rather than forcing policy Off) -->
- Child input cannot override trusted routing or attribution. The native SDK factory and managed chat enforce trusted reasoning; managed Responses does not rewrite reasoning.
- Parent egress retains authority, model, destination, deadline and budget checks, without universal provider-specific reasoning HTTP validation.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception), [REQ-OPERATOR-100](#req-operator-100-owner-credential-renewal-boundary)

**Verification:** Automated: [inference-selection.test.ts](../../src/__tests__/operators/inference-selection.test.ts), [conductor-production-inference.test.ts](../../src/__tests__/operators/conductor-production-inference.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [generic-profile-admission.test.ts](../../src/__tests__/operators/generic-profile-admission.test.ts), [operator-pi-isolated-runner.test.js](../../host/__tests__/operator-pi-isolated-runner.test.js), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-100: Owner credential renewal boundary

**Intent:** Dispatcher obtains owner-bound SDK request authentication without exposing or overwriting credential authority.

**Applies To:** User

**Acceptance Criteria:**

1. Dispatcher uses the owner’s saved provider/model and selected credential, with SDK-owned OAuth resolution/renewal and only derived authentication crossing the private boundary. Repository operations use a separate connected grant for the current owner. Reauthorize before credential lookup, renewal and sending. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-OPERATOR-100: Dispatcher only uses the current connected repository owner: %s) --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-007: ordinary Wrangler bundle OAuth delivery) -->
2. Renewal serializes per provider, rereads after gaining exclusive access, and saves complete credentials only if the whole file is unchanged, preserving unrelated entries. On conflict it neither retries refresh nor returns superseded authentication. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (successive credential requests cross SDK freshness and persist the full renewed credential (SSE: %s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (concurrent renewal reads again under metadata serialization and shares one rotation) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (concurrent %s wins CAS without refresh retry or superseded auth) -->

**Notes:** Hosted Native/Gateway qualification remains unverified; prior deployment or Host-dependent coverage does not establish it ([verification boundaries](../../documentation/lanes/operators.md#verification-boundaries)). Configured-service mechanics are documented at [trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting).

**Constraints:**

- Route OAuth renewal separately under current authority and identical egress policy, refusing token redirects and fallback from unavailable strict routes. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: private Pi renewal follows the selected transport without fallback or redirection (%s)) -->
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
2. The legacy registration and discovery HTTP paths are unavailable even in Enterprise mode; new registrations use the managed release catalog. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (returns 404 for the retired endpoint %s %s) -->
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
- [Dispatcher v3](#req-operator-230-application-only-dispatcher-delivery) accepts only the approved source commit, fixed compatibility settings, main module and application modules.
- The shared platform owns hosting, bindings, classes and migrations; reject these declarations in packages. <!-- @impl: src/operators/distribution.ts::parseDispatcherApplication --> <!-- @test: src/__tests__/operators/distribution.test.ts (rejects Dispatcher bytes with %s even with the correct digest) -->
- Only the platform controls accounts, connection secrets and protected services; packages supply no authority.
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

**Intent:** Only the authorized managed release catalog can mutate operator installations; the old test registration HTTP surface is gone.

**Applies To:** Admin

**Acceptance Criteria:**

1. The legacy operator administration HTTP route, including nested mutations, returns 404 even in Enterprise mode. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (returns 404 for the retired endpoint %s %s) -->
2. Managed mutations require a verified current human with delegated management authority. Only administrators edit revision-bound global permissions. Legacy Enterprise assignments remain limited to existing individual grants; onboarding starts without grants. <!-- @impl: src/operators/registry.ts::getManagementControls --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-013: only administrators set independent audiences; saved permissions survive older writes) --> <!-- @impl: src/routes/operator-management.ts::managementContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
3. Service or mixed-principal authentication cannot grant managed operator administration. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
4. Failed release discovery does not admit a release or enable an installation. <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
5. Managed mutations reject stale revisions without replaying mutations. <!-- @impl: src/operators/registry.ts::promoteManagementInstallation --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) -->
6. Identity collisions cannot silently replace another managed operator. <!-- @impl: src/operators/registry.ts::registerManagement --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043) -->
7. Retiring the test route leaves the ordinary API and installed management routes available. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (Edge-level setup redirect) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->

**Constraints:** Administration grants neither user eligibility nor execution authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-001](#req-operator-001-verified-human-access-claims), [REQ-OPERATOR-002](#req-operator-002-enterprise-distribution-registration)

**Verification:** Automated: [Managed compiler policy](../../src/__tests__/routes/operator-management-local-builds.test.ts), [index.test.ts](../../src/__tests__/index.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [github-release-source.test.ts](../../src/__tests__/operators/github-release-source.test.ts), [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts)

**Status:** Implemented

---

<a id="req-operator-032-secret-safe-administration-readback"></a>
### REQ-OPERATOR-032: Secret-safe administration readback

**Intent:** Managed operator readback cannot recover stored acquisition secrets or perform side effects; the old key-rotation test UI is retired.

**Applies To:** Admin

**Acceptance Criteria:**

1. Managed release and installation readback project safe public metadata, not stored credentials. <!-- @impl: src/operators/registry.ts::managementProjection --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-043) -->
2. The retired legacy HTTP endpoint cannot list connection secrets or rotate webhook keys. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (returns 404 for the retired endpoint %s %s) -->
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
4. Dispatcher management responses omit retired inference retry, SDK observation and domain policy fields even when older catalog records contain them. <!-- @impl: src/operators/registry.ts::managementProjection --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-101: projects current policy from a Dispatcher catalog with retired limits) -->
5. Personal pins on one shared release remain independent, each created disabled for its authenticated owner without copying settings, credentials or runtime state. <!-- @impl: src/operators/registry.ts::createPersonalInstallation --> <!-- @impl: src/operators/registry.ts::configurePersonalInstallation --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (REQ-OPERATOR-043: two verified owners independently configure one immutable pin without exposing either copy to management) -->
6. Shared catalog pages, counts and enabled status include only central installations before pagination, treating a missing owner marker as central and a malformed marker as inaccessible. <!-- @impl: src/operators/registry.ts::managementCatalogFacts --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (excludes personal and malformed bindings before central page limits and catalog facts) -->
7. Other owners and shared managers cannot read, change or admit personal pins through central installation controls, including via admission replay. <!-- @impl: src/operators/registry.ts::installationVisibleTo --> <!-- @impl: src/operators/registry.ts::admitManagement --> <!-- @impl: src/operators/activity.ts::consumeStart --> <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-043: the execution identity must own the personal pin even with the same email (onboarding=%s)) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (keeps owner pins private through configuration, admission and receipt replay) -->

**Constraints:**

- Catalog and installation projections contain no stored source credential or hidden unauthorized count.
- Shared operator-policy changes are not installation-local configuration changes.
- A definition owns shared source, policy and audience.
- Immutable release bytes and provenance contain no installation settings, execution identity, credentials, timers, Activities or history.
- Central installations retain explicit management and invocation grants.
- Personal Dispatcher installations bind the pin, configuration, restrictions and schedule to a parent-verified owner.
- Shared catalog facts, pages, history and management actions exclude personal installations, including for administrators.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation)

**Verification:** Automated: [Administrator Catalog](../../src/__tests__/operators/operator-admin-catalog.test.ts), [Catalog](../../src/__tests__/operators/operator-catalog.test.ts), [Personal isolation](../../src/__tests__/operators/registry-application-recovery.test.ts), [Execution identity](../../src/__tests__/operators/dispatcher-source-identity.test.ts), [Owner controls](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [Personal lifecycle](../../src/__tests__/operators/personal-installation-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-operator-044-github-immutable-package-acquisition"></a>
### REQ-OPERATOR-044: GitHub immutable package acquisition

**Intent:** Verify immutable GitHub releases against GitHub evidence. Accept reproducible private builds separately, without treating uploaded claims as verified origin.

**Applies To:** User

**Acceptance Criteria:**

1. Registration resolves a canonical GitHub repository identity and protects its acquisition-only PAT. <!-- @impl: src/operators/github-release-management.ts::registerGithubOperator --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
2. Promotion accepts bounded immutable assets only with matching repository, approved workflow provenance and digest. <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @impl: src/operators/github-release-management.ts::refreshGithubReleases --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
3. Unsafe URLs, redirects, unavailable bytes and provenance, digest or schema mismatches deny acquisition without exposing credentials or enabling releases. <!-- @impl: src/operators/github-release-management.ts::githubBytes --> <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) -->
4. Discovery retains the verified GitHub release tag and publication time for display. Re-discovery may enrich missing legacy display metadata only after comparing the immutable release identity; installed pins and enablement remain unchanged. <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @impl: src/operators/registry.ts::replaceManagementReleases --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (stores a canonical repository identity) --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (enriches a legacy retained release) -->
5. In Enterprise and onboarding, require Use, Create private, CSRF, explicit administrator opt-in and private limits before upload. Recheck authority before commit. Restrict the elevated body limit to this authenticated, stream-bounded route. Show local trust and requested actions without running or publishing. <!-- @impl: src/routes/operator-activities.ts::canImportLocal --> <!-- @impl: src/index.ts::/api/operator-activities/packages --> <!-- @impl: web-ui/src/components/OperatorImport.tsx::OperatorImport --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::ManagementAccessPanel --> <!-- @impl: scripts/operator-package/managed-compiler.mjs::managedCompilerCommit --> <!-- @test: src/__tests__/routes/operator-management-local-builds.test.ts (REQ-OPERATOR-013/044: only an explicit admin boolean can enable local imports, never a client pin) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (REQ-OPERATOR-044) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-044) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps private capability limits independent from curated limits without granting direct storage) -->
6. Direct uploads and ZIPs must reproduce the same three assets against the Codeflare-managed or retained legacy compiler pin, application version, source, manifest, bundle and digests, rejecting duplicates, links, paths, hidden entries, unsupported formats and excessive expansion without echoing package contents. <!-- @impl: src/operators/private-package.ts::readPrivatePackage --> <!-- @impl: src/operators/github-release-management.ts::packageArchive --> <!-- @test: src/__tests__/operators/private-package.test.ts (ZIP and direct assets verify identically without upgrading supplied origin claims) --> <!-- @test: src/__tests__/operators/private-package.test.ts (duplicate direct assets and over-limit expanded files cannot enter the registry) --> <!-- @test: src/__tests__/operators/private-package.test.ts (private package intake rejects %s without reflecting package contents) -->
7. GitHub import takes only a canonical repository URL. Require the current creator’s connection, read access and matching active release workflow, source, tag, artifact and immutable newest release. Refuse unavailable, changed or cancelled acquisitions without trying older versions, retaining tokens, running branches or authorizing application access. <!-- @impl: src/routes/operator-activities.ts::githubImport --> <!-- @impl: src/operators/github-release-management.ts::acquirePrivateGithubRelease --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding GitHub imports reject missing access, branches and forged source authority) -->

**Notes:** Evidence history and acceptance limitations remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details). Live installation remains unverified; existing CDN cases cover exercised allowlist outcomes, not an exhaustive artifact-only redirect matrix.

**Constraints:**

- Source credentials remain write-only; packages cannot grant capabilities.
- Intake never executes uploaded code or accepts a supplied workflow as verified GitHub evidence.
- Dispatcher validates only the newest listed release, retaining verified pins without historical fallback or reacquisition of superseded artifacts.
- Conductor retains its bounded release page. <!-- @impl: src/operators/github-release-management.ts::refreshGithubReleases --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-044: a fresh Dispatcher acquires the newest release without importing older artifacts and keeps verified pins) -->
- Dispatcher admission binds approved application modules, source, compiler and asset digests.
- Publication, acquisition, approval, enablement and timer activation remain separate gates.
- The platform verifies the shared runtime independently.
- Release assets use the existing exact GitHub CDN allowlist; only authenticated API Actions artifact ZIP endpoints additionally accept the existing Azure blob-account host family (`[a-z0-9]{3,24}.blob.core.windows.net`).
- At most one uncredentialed HTTPS redirect is allowed; nondefault ports, userinfo, fragments, lookalikes and onward redirects remain denied.
- Artifact identity, deadline, bounded bytes and release/build digest equality remain mandatory; this clarification authorizes no additional origin.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation), [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations)

**Verification:** Automated: [Managed compiler policy](../../src/__tests__/routes/operator-management-local-builds.test.ts), [github-release-source.test.ts](../../src/__tests__/operators/github-release-source.test.ts), [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts), [Private uploads](../../src/__tests__/operators/private-package.test.ts), [Import authority](../../src/__tests__/routes/operator-onboarding.test.ts), [Private imports](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Compiler limits](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-220: Deterministic operator package compilation

**Intent:** Package authors can build matching discovery and bundle artifacts without granting package-supplied authority.

**Applies To:** User

**Acceptance Criteria:**

1. The shared package compiler deterministically emits the approved bundle schema, exact resource digests and sizes, and a matching discovery manifest. <!-- @impl: scripts/operator-package/compiler.mjs::compileOperatorPackage --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (deterministically emits the existing standard bundle and exact resource metadata) --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (REQ-OPERATOR-220/044: reproduces all three release-brief assets and pins only the application modules) -->
2. The package compiler rejects unsafe paths and package-supplied authority rather than inferring policy or bindings. <!-- @impl: scripts/operator-package/compiler.mjs::compileOperatorPackage --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (REQ-OPERATOR-044: denies unsafe paths, invalid resources, and package-supplied authority) -->
3. Applications may reference the versioned platform client, never supply its bytes under the reserved module name. Reject collisions at compilation and acquisition. Only Dispatcher may request exact named portal tools alongside fetch. <!-- @impl: src/operators/distribution.ts::validateDispatcherManifest --> <!-- @impl: scripts/operator-package/compiler.mjs::buildBundle --> <!-- @impl: scripts/operator-package/compiler.mjs::buildManifest --> <!-- @impl: src/operators/distribution.ts::parseDispatcherApplication --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (refuses a package-supplied host module even with a matching digest) --> <!-- @test: scripts/ci/dispatcher-client.test.mjs (compiler reserves the host module and requires explicit, exact portal requests) -->
4. Only local Dispatcher builds emit deterministic local provenance bound to the source, compiler and both digests, rejecting mixed origin claims without changing the verified GitHub release format. <!-- @impl: scripts/operator-package/compiler.mjs::buildProvenance --> <!-- @test: src/__tests__/operators/private-package.test.ts (REQ-OPERATOR-220) --> <!-- @test: scripts/ci/dispatcher-client.test.mjs (REQ-OPERATOR-220: a local build reproduces its exact bytes without executing code or asserting GitHub identity) -->
5. For private GitHub imports compare the compiler provenance to the exact Codeflare compiler pin from the verified source commit and reproduce all three release assets with the host compiler. <!-- @impl: src/operators/github-release-management.ts::verifyCompilerPin --> <!-- @impl: src/operators/github-release-management.ts::reproduceDispatcherFiles --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (compiler pin creates only the owner’s disabled immutable copy) -->
6. Repo-free packaging binds local-only provenance to the tested TypeScript source and descriptor and rejects changes to either input. <!-- @impl: scripts/operator-package/private-build.mjs::buildPrivateOperator --> <!-- @test: host/__tests__/safe-local-check-image.test.js (restricted sessions test and package the starter without Git) --> <!-- @test: host/__tests__/operator-authoring.test.js (packages tested local sources without Git or project execution and rejects changed inputs) -->
7. Compilation and verified intake accept Dispatcher `storage` without fetch, inference or a session. <!-- @impl: src/operators/distribution.ts::validateDispatcherManifest --> <!-- @impl: scripts/operator-package/compiler.mjs::buildManifest --> <!-- @test: src/__tests__/operators/operator-storage-access.test.ts (REQ-OPERATOR-044/220: a storage-only package survives compilation and verified ZIP intake without fetch or a session) -->

**Constraints:** Compilation cannot grant capabilities or replace the separate acquisition and activation gates under [REQ-OPERATOR-044](#req-operator-044-github-immutable-package-acquisition).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-030](#req-operator-030-immutable-approved-bundle-validation)

**Verification:** Automated: [operator-package-compiler.test.ts](../../src/__tests__/operators/operator-package-compiler.test.ts), [Storage declaration](../../src/__tests__/operators/operator-storage-access.test.ts), [Client and provenance](../../scripts/ci/dispatcher-client.test.mjs), [Private builds](../../src/__tests__/operators/private-package.test.ts), [GitHub assets](../../src/__tests__/operators/github-release-source.test.ts), [Tested inputs](../../host/__tests__/operator-authoring.test.js), [Restricted packaging](../../host/__tests__/safe-local-check-image.test.js)

**Status:** Implemented

---

<a id="req-operator-045-delegated-management-and-invocation"></a>
### REQ-OPERATOR-045: Delegated management and invocation

**Intent:** Operator management and invocation have separately enforced access.

**Applies To:** User

**Acceptance Criteria:**

1. Platform-managed users and verified Enterprise groups may manage only assigned operators within the configured ceiling. Onboarding is restricted to Dispatcher and individual grants. Profile, management, activation, history, diagnostics and recovery share the same verified human boundary and retain CSRF protection. <!-- @impl: src/lib/operator-identity.ts::requireOperatorPrincipal --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (REQ-OPERATOR-045: onboarding profile, owner history, CSRF, admin and revocation use the same verified account) --> <!-- @impl: src/lib/access.ts::canManageOperator --> <!-- @impl: src/operators/registry.ts::withinManagementCeiling --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
2. Enforce independent Use, Create private, Schedule and Manage shared grants: private activation, Activity reads and execution require Use, scheduling additionally requires Schedule, and non-administrators need both global eligibility and assignment for shared management. <!-- @impl: src/lib/access.ts::operatorRights --> <!-- @impl: src/routes/operator-management.ts::managed --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (REQ-OPERATOR-045: onboarding is opt-in and separates private use from management, creation and scheduling) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-045: a global issuer-bound grant is required before preview, counts or scheduling) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045: global Use revocation blocks a prepared operation despite an individual invocation grant) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) -->
3. Interactive and non-delegated authorization requires live verified identity, withholding group authority for absent memberships and all access for malformed identity, revocation, expiry or unavailable verification; [REQ-OPERATOR-061](#req-operator-061-authorized-application-triggers-and-coordination) distinguishes central delegation from personal session rechecks. <!-- @impl: src/lib/operator-identity.ts::observePersonalDelegation --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (a personal timer uses the owner without a workspace and fails closed on %s) --> <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @impl: src/operators/registry.ts::activateApplicationSchedule --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (never refreshes original authority through live SSO and stops at the original deadline) --> <!-- @test: src/__tests__/lib/operator-grants.test.ts (captures routing labels separately from stable ACL IDs on the same verified identity) --> <!-- @test: src/__tests__/lib/operator-grants.test.ts (never captures an outage or malformed/foreign identity as verified empty membership) --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045/047: %s withholds source and model work as unavailable, not revocation) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (dependency unavailability consumes only the due tick and reports unconfirmed without inventing a retry) --> <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: distinguishes missing credential/configuration, invalid JWT and mismatched verified principal without revealing them) --> <!-- @impl: src/lib/access.ts::resolveOperatorGroupIdentity --> <!-- @impl: src/lib/access.ts::operatorAccessSessionCurrent --> <!-- @impl: src/routes/operator-management.ts::managementContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045/047: current Access identity gates Dispatcher GET source receipts) -->
4. Identity choices contain configured users and currently verified issuer-bound groups, not unresolved labels or a full directory for non-admin managers. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/operator-access.test.ts (projects only verified configured identity options and authorized limits to eligible managers, not Access credentials) -->
5. Grant edits retain saved identities absent from current choices until deliberately removed. Unavailable choices disable saves; an explicit stale-state refresh reloads choices. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (keeps saved identities absent from this session’s choices through unrelated grant edits and allows deliberate removal) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (disables permission saves when identity choices are unavailable) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (reloads configured identity choices during explicit stale-state reconciliation) -->
6. Scoped capability and Dispatcher budget edits require an exact revision; invalid values deny rather than clamp. Environment capability/source ceilings remain mandatory. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (edits operator capabilities within Environment limits and disables current runs without changing pins or installation restrictions) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator inference bytes with revision fencing and unchanged installation policy) --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045: operator inference maximum persists independently of installation source bytes) -->
7. A separate invocation grant allows an invoker to preview only the pinned package name, version and guided-form eligibility without Activity preparation or management access. <!-- @impl: src/lib/access.ts::canInvokeOperator --> <!-- @impl: src/operators/registry.ts::getOwnedActivity --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (previews authorized pinned schema and optional application metadata %j without interpreting business inputs) -->

**Notes:** Evidence history and acceptance limitations remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**

- Public human-context denials remain generic. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: distinguishes missing credential/configuration, invalid JWT and mismatched verified principal without revealing them) -->
- Check grant eligibility before search, counts, pagination and effects.
- Managers do not gain another user’s Activities, and invocation alone never permits management changes.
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

**Verification:** Automated: [Administrator Catalog API](../../src/__tests__/operators/operator-admin-catalog.test.ts), [Onboarding grants](../../src/__tests__/routes/operator-onboarding.test.ts), [Installation grants](../../src/__tests__/routes/operator-installations.test.ts), [Verified groups](../../src/__tests__/lib/operator-grants.test.ts), [Delegated schedules](../../src/__tests__/operators/application-schedule.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [dispatcher-source-identity.test.ts](../../src/__tests__/operators/dispatcher-source-identity.test.ts), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-source-response-suite.tsx](../../web-ui/src/__tests__/operators/operator-source-response-suite.tsx), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [operator-live-identity.test.ts](../../src/__tests__/operators/operator-live-identity.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-101: Operator budget policy

**Intent:** Operator budgets preserve independent settings, admitted limits and bounded retries within Environment ceilings.

**Applies To:** User

**Acceptance Criteria:**

1. Dispatcher management, admission and protected transport apply parent-validated budget policy with operator-only positive safe-integer capacities following the [admitted defaults](#dispatcher-capacity-defaults), never installation or caller overrides. <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts --> <!-- @impl: src/operators/dispatcher-capacity-limits.ts::dispatcherCapacities --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: capacity %s is operator-only revision-fenced and preserves independent settings) -->
2. Dispatcher `submissionAttemptLimit`: operator-only positive safe integer, default1024 including the initial SDK submission;1 disables SDK retries; no installation or model override. <!-- @impl: src/operators/dispatcher-submission-limits.ts::submissionAttemptLimit --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator submission attempt limit with revision fencing and unchanged installation policy) -->
3. The paid model request has no configurable retry chain. Refuse retired inference retry, SDK observation and domain policy fields without changing the saved grant. <!-- @impl: src/routes/operator-management.ts::capabilitiesBody --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: refuses retired model retries, observation and business settings without changing the admitted policy) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (never retries a provider error or commits reflected account credentials) -->
4. Dispatcher `operationLimit`: operator-only, default 1024, positive safe integer. <!-- @impl: src/operators/dispatcher-operation-limits.ts::dispatcherOperationLimit --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator operation limit with revision fencing and unchanged installation policy) -->
5. Omitted budget edits preserve saved values. <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045: operator inference bytes default without being added on an unrelated save) -->
6. Budget no-ops retain revisions/enablement. <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator inference bytes with revision fencing and unchanged installation policy) -->
7. Originally admitted policy selects inference bytes, operation capacity and every configured capacity; later edits cannot widen them. Enforce the pinned and current source limits on new operations and retained reads, including exact Portal tools and automatic delivery. <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherDestination --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-014: a source ceiling narrows HTTPS destinations without granting GitHub or R2) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-014: exact Portal declarations cannot override source restrictions) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (REQ-OPERATOR-014: source automation permission is independent of saved configuration and consent) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-047: actual private provider response respects the admitted byte limit (%s)) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: admitted %i-operation budget denies fresh work at its exact boundary) -->

**Notes:** Configuration response-ceiling and complete live acceptance remain unverified; the qualification boundary is documented at [Operator Interface](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Protected source requests use the current revision-pinned operator `sourceTimeoutMs` and the independent installation source-byte allowance.
- Application discovery runs through that transport; Root does not implement its policy. <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/application-schedule.test.ts -->
- Absent `sourceResponseBytes`: 1048576; installation ≤ operator ≤ Environment; no inheritance/clamp.
- Token default ≤ token maximum. <!-- @impl: src/operators/dispatcher-capacity-limits.ts::validDispatcherCapacities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: rejects incompatible capacity pairs without mutating current policy) -->
- Dispatcher `inferenceRequestBytes`: operator-only request/response byte limit, default 1048576, positive safe integer; existing stored field and API remain compatible. <!-- @impl: src/operators/dispatcher-inference-limits.ts::inferenceRequestBytes --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities -->
- Edits disable installations, preserving pins/scope/grants/policies; out-of-ceiling policies cannot enable/admit.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization), [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-source-response-suite.tsx](../../web-ui/src/__tests__/operators/operator-source-response-suite.tsx)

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

**Verification:** Automated: [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts), [dispatcher-installation.test.ts](../../src/__tests__/operators/dispatcher-installation.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-233: Private package installation and correction

**Intent:** An eligible creator can install a verified private build without sharing it and correct a safely failed delegated build without losing the installation’s identity.

**Applies To:** User

**Acceptance Criteria:**

1. Explicit private import atomically commits the verified GitHub release or uploaded package, policy and empty settings as one disabled personal installation in a separate owner and source namespace, without shared registration or another invoker. <!-- @impl: src/operators/registry.ts::installPrivatePackage --> <!-- @test: src/__tests__/operators/private-package.test.ts (private intake commits only a policy-approved disabled pin and never exposes a shared registration) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (a verified %s compiler pin creates only the owner’s disabled immutable copy) -->
2. Exceeding private limits, stale controls or a duplicate package identity or name blocks installation for that owner, including ordinary reimport of a delegated build. <!-- @impl: src/operators/registry.ts::installPrivatePackage --> <!-- @test: src/__tests__/operators/private-package.test.ts (private intake commits only a policy-approved disabled pin and never exposes a shared registration) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (a verified %s compiler pin creates only the owner’s disabled immutable copy) --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) -->
3. The **Allow local builds and ZIP imports** switch defaults off without prior authorization. Explain reproducibility versus authorship and warn before saving a revocation that blocks subsequent activation and execution of affected private pins. Unrelated saves leave this policy implicit. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::ManagementAccessPanel --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (defaults off without an opt-in, explains compatibility and affected copies, and saves only the boolean with the existing policy) --> <!-- @test: src/__tests__/routes/operator-management-local-builds.test.ts (REQ-OPERATOR-044/233: managed compiler compatibility gates ZIP intake; revocation blocks the saved copy without deleting it or denying GitHub) --> <!-- @impl: src/operators/registry.ts::managementSelection --> <!-- @test: src/__tests__/operators/private-package.test.ts (private intake commits only a policy-approved disabled pin and never exposes a shared registration) -->
4. The import view identifies source, version, requested capabilities and activation status without starting work. Show selected file names and allow clearing a local package before installation, retaining the copy name and returning focus to the picker. <!-- @impl: web-ui/src/components/OperatorImport.tsx::OperatorImport --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (the private import picker keeps GitHub separate from local trust, supports cancel and never starts a run) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (an eligible owner imports a disabled ZIP and sees local trust and requested actions without starting it) -->
5. Delegated local builds undergo the same pinned compiler checks as browser uploads. <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @impl: src/operators/private-package.ts::readPrivatePackage --> <!-- @impl: src/operators/registry.ts::installPrivatePackage --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @test: src/__tests__/operators/private-package.test.ts (ZIP and direct assets verify identically without upgrading supplied origin claims) -->
6. Only a confirmed failed test without unresolved operations or external writes permits a new immutable build to replace the original request’s private pin, disabling it while retaining installation identity, history and state. GitHub corrections retain the original repository and workflow and require a distinct release. <!-- @test: src/__tests__/operators/agent-journey.test.ts (delivers and corrects only the selected GitHub release) --> <!-- @test: src/__tests__/operators/agent-journey.test.ts (executes and repairs only a confirmed private failure) --> <!-- @impl: src/operators/activity.ts::agentTestRepairable --> <!-- @impl: src/operators/registry.ts::installPrivatePackage --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @test: src/__tests__/operators/agent-repair.test.ts (REQ-OPERATOR-233 AC6: permits repair of a failed private test with only a completed read) --> <!-- @test: src/__tests__/operators/agent-repair.test.ts (REQ-OPERATOR-233 AC6: refuses repair for a different owner, personal pin owner or installation) --> <!-- @test: src/__tests__/operators/agent-repair.test.ts (REQ-OPERATOR-233 AC6: a read-only journal cannot establish safe repair for an MCP-capable build) -->

7. GitHub delegation needs no local compiler grant. The owner connection verifies the immutable release before registration and again on correction. Changed release identities, local substitutions and unapproved source changes fail closed. <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @impl: src/operators/registry.ts::installPrivatePackage --> <!-- @test: src/__tests__/operators/agent-journey.test.ts (delivers and corrects only the selected GitHub release) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (inspects a GitHub release without installing and reconciles a lost response) -->

**Constraints:**

- No correction may expand the request’s authority, replace another installation or bypass private trust checks.
- If Cloudflare challenges the upload, keep the selected files and copy name, direct the user to an administrator for review and never retry automatically. <!-- @impl: web-ui/src/components/OperatorImport.tsx::OperatorImport --> <!-- @impl: web-ui/src/lib/operator-presentation.ts::failure --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (keeps the selected package and name for review when Cloudflare challenges an import) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-044](#req-operator-044-github-immutable-package-acquisition), [REQ-OPERATOR-220](#req-operator-220-deterministic-operator-package-compilation)

**Verification:** Automated: [Local build policy](../../src/__tests__/routes/operator-management-local-builds.test.ts), [Administration controls](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [Private packages](../../src/__tests__/operators/private-package.test.ts), [GitHub imports](../../src/__tests__/operators/github-release-source.test.ts), [Import view](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Delegated lifecycle](../../src/__tests__/operators/agent-lifecycle.test.ts), [Private installation and retest](../../src/__tests__/operators/agent-journey.test.ts), [Activity repair gate](../../src/__tests__/operators/agent-repair.test.ts), [Owner controls](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [Personal lifecycle](../../src/__tests__/operators/personal-installation-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-234: Administrator Catalog publication

**Intent:** Administrators choose who may activate one approved Dispatcher version without changing existing installations or central access.

**Applies To:** Admin

**Acceptance Criteria:**

1. Only a currently verified administrator may publish, narrow or disable a release’s audience, rejecting unauthorized direct requests, stale revisions, substituted digests and private sources. <!-- @impl: src/routes/operator-management.ts::publicationBody --> <!-- @impl: src/operators/registry.ts::setCatalogPublication --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) --> <!-- @test: src/__tests__/operators/private-package.test.ts (private intake commits only a policy-approved disabled pin and never exposes a shared registration) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps publication out of delegated management) -->
2. Publication of a curated release requires the exact approved version on an enabled central pin, verifying source revision, compiler provenance, capabilities, digests and current Operator, controls and publication revisions. <!-- @impl: src/operators/registry.ts::publishable --> <!-- @impl: src/operators/registry.ts::setCatalogPublication --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) -->
3. Publishing a reviewed submission requires its exact immutable approval instead of a central pin and rechecks source, compiler trust, policy, authority and revisions. <!-- @impl: src/operators/catalog-submission.ts::submittedPackage --> <!-- @impl: src/operators/registry.ts::publishable --> <!-- @impl: src/operators/registry.ts::setCatalogPublication --> <!-- @test: src/__tests__/operators/private-package.test.ts (reviews only the submitted local package, then separately publishes an isolated copy) -->
4. Everyone includes only eligible users, and selected groups require verified issuer-bound Enterprise membership; onboarding audiences cannot include groups. <!-- @impl: src/routes/operator-management.ts::publicationBody --> <!-- @impl: src/operators/registry.ts::setCatalogPublication --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding administrators cannot grant Catalog access to a group) -->
5. Publishing changes only the release audience, never creating, enabling, scheduling or altering installations, pins, central settings or invoker assignments. <!-- @impl: src/operators/registry.ts::setCatalogPublication --> <!-- @impl: src/operators/registry.ts::saveInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) --> <!-- @impl: web-ui/src/components/OperatorPublication.tsx::OperatorPublication --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (publishes the selected version to explicit identities, changes audience and disables without changing a shared pin) -->
6. Losing the last enabled central pin for a curated version withdraws its availability; re-enabling a shared installation does not republish it. <!-- @impl: src/operators/registry.ts::saveInstallation --> <!-- @impl: src/operators/registry.ts::activePublication --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) -->
7. Distinguish unpublished, published and withdrawn approvals, retaining ineligible audiences for inspection or withdrawal only. Confirm withdrawal by exact version, explain loss of activation and new runs without changing other versions or review history, and focus Cancel, which restores focus without writing. <!-- @impl: web-ui/src/components/OperatorPublication.tsx::OperatorPublication --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (inspects each approved version and allows withdrawal but no widening when eligibility has changed) -->

**Constraints:** Approval alone never publishes a version.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-046](#req-operator-046-explicit-release-promotion), [REQ-OPERATOR-237](#req-operator-237-administrator-submission-review)

**Verification:** Automated: [Administrator Catalog](../../web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx), [Catalog publication](../../src/__tests__/operators/operator-access.test.ts), [Reviewed packages](../../src/__tests__/operators/private-package.test.ts), [Onboarding audiences](../../src/__tests__/routes/operator-onboarding.test.ts), [Publication controls](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-235: Personal Catalog activation

**Intent:** Eligible owners can review a published release and activate their own independent copy without gaining shared authority or starting work.

**Applies To:** User

**Acceptance Criteria:**

1. Access to personal Catalog copies requires current Use and the per-release audience, never the central manager or runner list. <!-- @impl: src/lib/access.ts::canInvokeOperator --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding Catalog discovery and activation require the current eligible owner and CSRF) -->
2. Pair version and origin with View release or, for eligible updates, the installed version and Review update. Provide keyboard review of verified origin, version, purpose, actions, possible destinations, setup and limits before activation without enabling work. <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (reviews permissions by keyboard and activates once into the owner’s settings without running) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (describes each release before review and the disabled copy before activation) -->
3. Activation atomically rechecks authenticated identity, active publication, source revision, approval, applicable enabled version, compiler provenance, capabilities, policy and all observed revisions before creating one disabled personal copy per owner and Operator. <!-- @test: src/__tests__/operators/private-package.test.ts (reviews only the submitted local package, then separately publishes an isolated copy) --> <!-- @impl: src/routes/operator-activities.ts::catalogActivation --> <!-- @impl: src/operators/registry.ts::createPersonalInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (filters Catalog links and pages before counts and binds explicit version changes to the owner) --> <!-- @impl: src/operators/registry.ts::publishable --> <!-- @impl: src/operators/registry.ts::activePublication --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) -->
4. Explicit reviewed version changes return the same owner’s copy disabled; stale or duplicate requests cannot overwrite settings, arm a schedule or start work. <!-- @impl: src/operators/registry.ts::createPersonalInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (filters Catalog links and pages before counts and binds explicit version changes to the owner) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (reviews permissions by keyboard and activates once into the owner’s settings without running) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (requires permission change review and reconciles stale upgrades without retrying) -->
5. Loss of publication or eligibility blocks new work without rewriting the existing personal pin. <!-- @impl: src/operators/registry.ts::activePublication --> <!-- @impl: src/operators/registry.ts::managementSelection --> <!-- @test: src/__tests__/operators/operator-access.test.ts (publishes only an enabled approved version and fences Catalog copies separately from central workflows) --> <!-- @impl: src/lib/access.ts::canInvokeOperator -->
6. Confirmed activation opens that exact disabled copy’s settings in My Operators and focuses the selected tab without starting a run or arming a schedule. <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (reviews permissions by keyboard and activates once into the owner’s settings without running) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) -->
7. Catalog display names never replace personal installation names. A reviewed version switch keeps the existing name and settings, independently of the current display label. <!-- @impl: src/operators/registry.ts::createPersonalInstallation --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (renames a %s entry without changing its package, audience or personal names, including after an upgrade) -->

**Constraints:** Catalog activation grants neither scheduling consent nor permission to invoke a shared installation.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-234](#req-operator-234-administrator-catalog-publication)

**Verification:** Automated: [Personal updates](../../web-ui/src/__tests__/operators/operator-updates.test.tsx), [Administrator Catalog API](../../src/__tests__/operators/operator-admin-catalog.test.ts), [Release and owner checks](../../src/__tests__/operators/operator-access.test.ts), [Independent consumer activation](../../src/__tests__/operators/private-package.test.ts), [Onboarding eligibility](../../src/__tests__/routes/operator-onboarding.test.ts), [Review and activation](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-248: Personal Catalog updates

**Intent:** Owners can review and update one or all of their personal Catalog copies without automatically enabling work.

**Applies To:** User

**Acceptance Criteria:**

1. Catalog and My Operators show **Update Available** only for the owner’s eligible Catalog copy and its unique latest eligible release, strictly newer by verified GitHub publication time, never by tags, IDs, approval order or hidden metadata. Highlight the eligible Catalog card separately from ordinary releases. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @impl: src/operators/registry.ts::catalogUpdates --> <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (marks only the eligible target in Catalog and keeps an update from turning into a fresh activation) --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (reviews the exact installed copy before switching and opening its disabled settings) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (offers only the latest strictly newer eligible release for the current Catalog owner) -->
2. Count updates across all pages regardless of search, checking the owner’s eligibility for both versions before counting each copy. <!-- @impl: src/operators/registry.ts::catalogUpdates --> <!-- @impl: src/operators/registry.ts::listPublishedReleases --> <!-- @test: src/__tests__/operators/operator-access.test.ts (offers only the latest strictly newer eligible release for the current Catalog owner) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (renames a %s entry without changing its package, audience or personal names, including after an upgrade) -->
3. For one update or **Update All** across pages, require the complete selection and review of each copy’s versions, access and permission changes before explicit confirmation. <!-- @impl: web-ui/src/components/OperatorUpdates.tsx::readUpdates --> <!-- @impl: web-ui/src/components/OperatorUpdates.tsx::OperatorUpdates --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (reviews the exact installed copy before switching and opening its disabled settings) --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (does not present a %s batch for confirmation) --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (reviews every page before one confirmation and reports each independent outcome) --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (separates all-page review from copy actions and describes consent before confirmation) -->
4. Switch each copy independently only after rechecking its reviewed pin, both publications and current eligibility, rejecting stale or withdrawn versions without creating a new copy. <!-- @impl: src/operators/registry.ts::createPersonalInstallation --> <!-- @impl: web-ui/src/components/OperatorUpdates.tsx::readUpdates --> <!-- @test: src/__tests__/operators/operator-access.test.ts (offers only the latest strictly newer eligible release for the current Catalog owner) --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (marks only the eligible target in Catalog and keeps an update from turning into a fresh activation) -->
5. Show progress across the full review and report each copy’s outcome independently. Offer Configure on confirmed batch results only, never claiming success, retrying or opening settings for a stale or unconfirmed change. Visually distinguish confirmed and unconfirmed results as well as labeling them. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (opens the confirmed copy from batch results without repeating its update) --> <!-- @impl: web-ui/src/components/OperatorUpdates.tsx::OperatorUpdates --> <!-- @impl: web-ui/src/api/operator-management.ts::updateCatalogRelease --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (never hands off to settings or reports success on an unconfirmed receipt %#) --> <!-- @test: web-ui/src/__tests__/operators/operator-updates.test.tsx (reviews every page before one confirmation and reports each independent outcome) -->

**Constraints:** Updated copies keep their settings but require fresh enablement and schedule consent.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-235](#req-operator-235-personal-catalog-activation)

**Verification:** Automated: [Chromium Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Personal updates](../../web-ui/src/__tests__/operators/operator-updates.test.tsx), [Administrator Catalog API](../../src/__tests__/operators/operator-admin-catalog.test.ts), [Release and owner checks](../../src/__tests__/operators/operator-access.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-236: Private creator submission

**Intent:** A creator can offer an exact private package or a newer release from its verified GitHub source for review without sharing or replacing their installation.

**Applies To:** User

**Acceptance Criteria:**

1. In My Operators, only verified creators with current Use and Create private may submit their exact imported GitHub or local package and description or explicitly resubmit a compliant build after requested changes (only follow-up proposals require GitHub-confirmed access to the original repository). <!-- @impl: src/operators/registry.ts::submitPrivateRelease --> <!-- @impl: src/routes/operator-activities.ts::submissionBody --> <!-- @impl: src/operators/github-release-management.ts::verifyGithubProposalAccess --> <!-- @impl: web-ui/src/components/OperatorSubmission.tsx::OperatorSubmission --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (a verified %s compiler pin creates only the owner’s disabled immutable copy) --> <!-- @test: src/__tests__/operators/private-package.test.ts (reviews only the submitted local package, then separately publishes an isolated copy) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding submissions separate creator and administrator, enforce CSRF and reject stale privilege) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (verifies and reviews a newer GitHub version without moving either pin) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (preserves restricted proposal feedback and accepts a compliant replacement after changes) -->
2. Only the eligible creator sees private review status and feedback in My Operators, even when policy now blocks the proposal but still permits the installed source. <!-- @impl: src/operators/registry.ts::privateSubmission --> <!-- @impl: src/operators/registry.ts::creatorSubmission --> <!-- @impl: web-ui/src/components/OperatorSubmission.tsx::OperatorSubmission --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (shows owner feedback and resubmits only the reviewed version and description) --> <!-- @test: src/__tests__/operators/private-package.test.ts (reviews only the submitted local package, then separately publishes an isolated copy) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (verifies and reviews a newer GitHub version without moving either pin) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (preserves restricted proposal feedback and accepts a compliant replacement after changes) -->
3. In Enterprise and onboarding, only the authorized creator of a private GitHub package can explicitly check for a newer immutable release after approval or requested changes, never for local builds, drafts or pending reviews. <!-- @impl: src/routes/operator-activities.ts::githubSubmissionBody --> <!-- @impl: src/operators/registry.ts::githubSubmission --> <!-- @impl: web-ui/src/components/OperatorSubmission.tsx::OperatorSubmission --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (verifies and reviews a newer GitHub version without moving either pin) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (preserves restricted proposal feedback and accepts a compliant replacement after changes) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (submits a newer GitHub build directly from requested changes) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding submissions separate creator and administrator, enforce CSRF and reject stale privilege) -->
4. Preview shows the verified candidate’s version, digest, permissions, destinations and setup without submitting or installing it. <!-- @impl: src/operators/registry.ts::githubSubmission --> <!-- @impl: web-ui/src/components/OperatorSubmission.tsx::OperatorSubmission --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (previews verified GitHub permissions and submits only the confirmed version) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (verifies and reviews a newer GitHub version without moving either pin) -->
5. Confirmation re-verifies the newest release against the preview’s repository identity, workflow, application ID, release, provenance and bytes using the owner’s current connection, rejecting stale controls, installation or review revisions, substitutions, non-newer publications, duplicates and versions outside private or curated policy. <!-- @impl: src/operators/registry.ts::githubSubmission --> <!-- @impl: src/routes/operator-activities.ts::ownerGithubRelease --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (verifies and reviews a newer GitHub version without moving either pin) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (preserves restricted proposal feedback and accepts a compliant replacement after changes) -->
6. Explicit confirmation creates a separate pending review under the same Catalog identity, with status and feedback tracking that submission and no change to private or Catalog pins or prior publications. <!-- @impl: src/operators/registry.ts::creatorSubmission --> <!-- @impl: src/operators/registry.ts::githubSubmission --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (verifies and reviews a newer GitHub version without moving either pin) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (preserves restricted proposal feedback and accepts a compliant replacement after changes) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (submits a newer GitHub build directly from requested changes) -->
7. After an uncertain submission result, the creator must refresh status before retrying. <!-- @impl: web-ui/src/components/OperatorSubmission.tsx::OperatorSubmission --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (refreshes status after an uncertain GitHub submission before offering another check) -->

**Constraints:**

- Submission transfers no installation, configuration, credentials, consent, state, logs or history.
- A proposal grants neither approval nor publication.
- Delegated repair remains unchanged.
- A proposal never switches an installation or starts a run.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-233](#req-operator-233-private-package-installation-and-correction), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation)

**Verification:** Automated: [GitHub submissions](../../src/__tests__/operators/github-release-source.test.ts), [Local submissions](../../src/__tests__/operators/private-package.test.ts), [Creator privileges](../../src/__tests__/routes/operator-onboarding.test.ts), [Feedback and resubmission](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Personal lifecycle](../../src/__tests__/operators/personal-installation-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-237: Administrator submission review

**Intent:** Administrators can inspect and decide one submission without making it available to anyone. Approving a GitHub update appends only the verified Catalog version and decision, preserving earlier evidence, labels, audiences and installations. Only GitHub publication time determines recency, never labels, release IDs, approval order or audience.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration separates Access & Permissions, Catalog, Submissions and My activity with history navigation and section controls that cannot interrupt a pending save. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-008/049/237: all four administrator destinations have one current link, a section heading and restorable history) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-049: administrators edit four independent audiences in Operators; managers cannot see the editor) -->
2. Restrict Submissions and its API to current platform administrators, grouping by Operator ID before pagination into distinct name-searchable cards with All, Needs review and Approved filters and paged version history. Compare submitted and live versions when available and isolate each decision. <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (groups versions by Operator and isolates review, filters and history) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (groups before pagination and restricts version reads to the matching Operator and administrator) --> <!-- @impl: src/operators/registry.ts::submissionQueue --> <!-- @impl: src/operators/catalog-submission.ts::submittedPackage --> <!-- @impl: src/operators/registry.ts::listSubmissions --> <!-- @impl: web-ui/src/components/OperatorSubmissions.tsx::OperatorSubmissions --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding submissions separate creator and administrator, enforce CSRF and reject stale privilege) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (reviews submissions separately from audience publication) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (a verified %s compiler pin creates only the owner’s disabled immutable copy) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (announces the pending decision and uncertain result on just the reviewed version) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (explains unavailable audience choices and recovers without repeating review) -->
3. Only a current platform administrator may request changes with feedback or approve through the human API. Reject stale, substituted or competing decisions against the submission revision, digests and controls revision. [Delegated scheduled approval](#req-operator-247-delegated-scheduled-catalog-review) uses a separate application capability. <!-- @impl: src/routes/operator-management.ts::reviewBody --> <!-- @impl: src/operators/registry.ts::reviewSubmission --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding submissions separate creator and administrator, enforce CSRF and reject stale privilege) --> <!-- @test: src/__tests__/operators/private-package.test.ts (reviews only the submitted local package, then separately publishes an isolated copy) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (a verified %s compiler pin creates only the owner’s disabled immutable copy) -->
4. Approval creates only an isolated Catalog definition for the reviewed version, never publication, an installation, an audience, shared management access or approval of another version. <!-- @impl: src/operators/registry.ts::reviewSubmission --> <!-- @impl: web-ui/src/components/OperatorSubmissions.tsx::OperatorSubmissions --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (reviews submissions separately from audience publication) --> <!-- @test: src/__tests__/operators/private-package.test.ts (reviews only the submitted local package, then separately publishes an isolated copy) -->
5. Catalog inspection shows only approved versions, their reviewed package facts and current eligibility. Exclude creator identity, feedback, private pins and settings. The projection grants no central management authority. <!-- @impl: src/operators/registry.ts::getApprovedCatalogDetail --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (inspects approved facts and changes or withdraws only the audience, without exposing personal data or unlocking central operations) -->
6. For approved GitHub submissions, read-only checks and update approvals require CSRF and rechecking the administrator’s identity, role and own GitHub grant, latest approval, Operator and controls revisions and curated policy. Neither uses registration credentials or requires the creator’s connection, installation, Use or Create private. <!-- @impl: src/routes/operator-management.ts::catalogUpdateBody --> <!-- @impl: src/routes/operator-management.ts::catalogAdministrator --> <!-- @impl: src/operators/registry.ts::getCatalogUpdateSource --> <!-- @impl: src/operators/registry.ts::reviewCatalogUpdate --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (requires current administrator, CSRF, a closed command and the exact approved GitHub definition before acquisition) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (does not require private creation, use or a working creator review path for Catalog approval) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (fences grant rotation, role revocation, stale labels and curated limits even after GitHub verification) -->
7. Approve only the newest listed immutable build, published strictly later on GitHub than the newest approved build and reacquired with matching repository identity, workflow/ref, application ID, release, tag, compiler, artifact, provenance and bytes. Reject substitutions, duplicate builds and competing reviews. <!-- @impl: src/operators/catalog-update.ts::catalogUpdateCandidate --> <!-- @impl: src/operators/registry.ts::reviewCatalogUpdate --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (checks and approves from Catalog with only the administrator grant in %s, retaining both earlier audiences) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (rejects source substitution, non-newer builds, competing reviews and changed releases without overwriting history) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (does not open a second review when Catalog approves a build after the creator previewed it) -->

**Constraints:**

- Audience publication requires a separate administrator decision.
- Keep the flat agent cursor separate from the human queue.
- Identify pending updates and show only the selected version’s source, digest, requirements, actions, destinations, validation, changes and review or publication controls.
- Request changes collects feedback separately for that version; Cancel returns to review without sending.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-236](#req-operator-236-private-creator-submission), [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization)

**Verification:** Automated: [Administrator Catalog](../../src/__tests__/operators/operator-admin-catalog.test.ts), [Administration and review](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [Review authority](../../src/__tests__/routes/operator-onboarding.test.ts), [Local decisions](../../src/__tests__/operators/private-package.test.ts), [GitHub review](../../src/__tests__/operators/github-release-source.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-255: Responsive submission review

**Intent:** Keep the selected version and its decisions distinct from neighboring submissions across screen sizes.

**Applies To:** Admin

**Acceptance Criteria:**

1. Show adjacent submission cards on wide screens, then place the selected review beside the queue. On narrow screens stack the cards and replace the queue with the selected review. <!-- @impl: web-ui/src/styles/operator-submissions.css::.operator-review-workspace --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) -->
2. Back restores the queue and returns focus to the originating control when it is still available. <!-- @impl: web-ui/src/components/OperatorSubmissions.tsx::OperatorSubmissions --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-237](#req-operator-237-administrator-submission-review)

**Verification:** Automated: [Chromium Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-OPERATOR-246: Read-only Catalog update safety review

**Intent:** Help administrators decide whether to approve an exact proposed GitHub build, without giving a package, chat or assessment decision authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. Assess a Catalog update only after reacquiring it with the administrator’s own GitHub grant and rechecking current authorization, identity, approved baseline, policy, workflow, build integrity and exact candidate fingerprint. Stale or unavailable evidence yields no reusable recommendation. <!-- @impl: src/routes/operator-management.ts::catalogUpdateBody --> <!-- @impl: src/routes/operator-management.ts::catalogAdministrator --> <!-- @impl: src/operators/registry.ts::reviewCatalogUpdate --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (checks and approves from Catalog with only the administrator grant in %s, retaining both earlier audiences) --> <!-- @test: src/__tests__/operators/catalog-update-safety.test.ts (distinguishes no new access from expanded access, and refuses unavailable or mismatched source) -->
2. A Catalog safety review reports the exact source and build, changed permissions, destinations and setup, static source signals, verification limits and a recommendation only for the matching candidate. <!-- @impl: src/operators/catalog-update-safety.ts::assessCatalogUpdate --> <!-- @impl: web-ui/src/api/operator-management.ts::assessCatalogUpdate --> <!-- @impl: web-ui/src/components/OperatorCatalogUpdates.tsx::CatalogUpdatePreview --> <!-- @impl: web-ui/src/components/OperatorCatalogUpdates.tsx::SafetyReview --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (reviews the exact update without approval and refuses mismatched evidence) --> <!-- @test: src/__tests__/operators/catalog-update-safety.test.ts (reports added access and source signals without evaluating untrusted modules) -->
3. A browser-mediated assessment proposal returns only the pinned build’s safety evidence and recommendation to chat, without package-authored instructions. <!-- @impl: web-ui/src/api/operator-admin-proposals.ts::assessUpdate --> <!-- @test: web-ui/src/__tests__/api/operator-admin-proposals.test.ts (assesses only a pinned Catalog build and keeps package text out of chat) -->
4. In each hosted chat mode, Vibe and Code, an administrator can request a Catalog update assessment and receive the exact build’s recommendation without approving the update. <!-- @manual: Request the same GitHub update review in each mode, compare the reported build with Catalog and verify that approval remains unchanged. -->

**Constraints:**

- Untrusted package data must never execute or supply instructions.
- Assessment never approves, publishes, installs or runs a release.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-237](#req-operator-237-administrator-submission-review), [REQ-OPERATOR-245](#req-operator-245-browser-approval-of-operator-proposals)

**Verification:** Automated: [Administrator Catalog API](../../src/__tests__/operators/operator-admin-catalog.test.ts), [Static assessment](../../src/__tests__/operators/catalog-update-safety.test.ts), [Catalog safety review](../../web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx), [Browser proposals](../../web-ui/src/__tests__/api/operator-admin-proposals.test.ts); Manual: [Hosted administrator review in Vibe and Code](../../documentation/lanes/operators.md#check-approved-submissions-for-updates)

**Status:** Implemented

---

### REQ-OPERATOR-247: Delegated scheduled Catalog review

**Intent:** An eligible manager can explicitly authorize a scheduled Operator to decide exact submitted versions or leave concerns for an administrator.

**Applies To:** User

**Acceptance Criteria:**

1. The delegated application receives only bounded facts and changes for pending submissions and updates, never private settings, credentials or feedback. Exclude the manager’s submissions, packages matching the reviewer’s identity, source or build, and any package declaring `catalog-review`. <!-- @impl: src/operators/registry.ts::reviewCandidates --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (approves one verified version once without publication and leaves an update for an administrator) --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (refuses self review, stale pins, missing consent and revoked authority) -->
2. Only an explicit application decision consuming a confirmed answer can approve the exact reverified candidate. Reject self-review, missing evidence, policy drift, substitutions, stale baselines and competing decisions. <!-- @impl: src/operators/activity.ts::#applicationState --> <!-- @impl: src/operators/registry.ts::applyCatalogReview --> <!-- @test: host/__tests__/operator-storage-client.test.js (REQ-OPERATOR-247: only application code can submit an exact Catalog decision) --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (approves one verified version once without publication and leaves an update for an administrator) --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (refuses self review, stale pins, missing consent and revoked authority) --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (cannot approve lost package bytes or override a competing human decision) -->
3. Flagging a submission leaves it pending for human review and blocks another automated decision on that submission. <!-- @impl: src/operators/registry.ts::applyCatalogReview --> <!-- @impl: src/operators/registry.ts::reviewCandidates --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (approves one verified version once without publication and leaves an update for an administrator) -->
4. Persist each automated approval or flag against the exact submitted version with its reason, reviewer release, delegating manager, Activity and time. <!-- @impl: src/operators/registry.ts::applyCatalogReview --> <!-- @impl: src/operators/registry.ts::listSubmissions --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (approves one verified version once without publication and leaves an update for an administrator) -->

**Constraints:** Delegated approval never publishes or installs a version or grants audience or execution rights.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-237](#req-operator-237-administrator-submission-review), [REQ-OPERATOR-251](#req-operator-251-scheduled-catalog-review-authority)

**Verification:** Automated: [Catalog review](../../src/__tests__/operators/catalog-review.test.ts), [Dispatcher client](../../host/__tests__/operator-storage-client.test.js)

**Status:** Implemented

---

### REQ-OPERATOR-251: Scheduled Catalog review authority

**Intent:** An assigned manager controls whether a personal Catalog schedule may review submissions on their behalf.

**Applies To:** User

**Acceptance Criteria:**

1. Only a Dispatcher declaring a schedule and inference qualifies for `catalog-review` at compilation and acquisition. <!-- @impl: scripts/operator-package/compiler.mjs::buildManifest --> <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (REQ-OPERATOR-247: review requires a scheduled Dispatcher at compilation and acquisition) -->
2. Only the owner of a published registration’s personal Catalog copy may explicitly delegate review when activating its schedule, with Use, Schedule, automation, invocation, Manage shared and assignment as that registration’s manager. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-247: only an eligible manager can opt in on a personal Catalog schedule) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-247: names the delegated decision before starting a review schedule) -->
3. Recheck the original delegation, live account, restricted memberships, publication, policy, manager grants, installation and admission at delivery and on each application request. Deny review after expiry, revocation, a schedule stop or a pin change. <!-- @impl: src/operators/application-schedule.ts::observe --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @impl: src/operators/registry.ts::applyCatalogReview --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (REQ-OPERATOR-247: only a live manager delegation reaches a timer Activity) --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (refuses self review, stale pins, missing consent and revoked authority) -->

**Constraints:**

- Ordinary activation, installation, settings, manual runs, assessments, tools and recovery confer no review authority.
- No automatic enrollment or administrator impersonation.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-240](#req-operator-240-personal-schedule-consent), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation)

**Verification:** Automated: [Authorization](../../src/__tests__/routes/operator-activities.test.ts), [Delivery](../../src/__tests__/operators/application-schedule.test.ts), [Compiler](../../src/__tests__/operators/operator-package-compiler.test.ts), [Opt-in](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Revocation](../../src/__tests__/operators/catalog-review.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-252: Administrator review of scheduled decisions

**Intent:** Administrators can distinguish automated approvals from concerns that still need a human decision.

**Applies To:** Admin

**Acceptance Criteria:**

1. Only current administrators can inspect or decide submissions through the human review APIs, even when a manager has delegated scheduled review. <!-- @impl: src/operators/registry.ts::listSubmissions --> <!-- @impl: src/operators/registry.ts::reviewSubmission --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (refuses self review, stale pins, missing consent and revoked authority) -->
2. Administrators see the scheduled outcome and reason on the corresponding submission alongside its existing decision controls. <!-- @impl: src/operators/registry.ts::listSubmissions --> <!-- @impl: web-ui/src/components/OperatorSubmissions.tsx::OperatorSubmissions --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-247: distinguishes flagged submissions from automated approvals) --> <!-- @test: src/__tests__/operators/catalog-review.test.ts (approves one verified version once without publication and leaves an update for an administrator) -->

**Constraints:** None.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-247](#req-operator-247-delegated-scheduled-catalog-review)

**Verification:** Automated: [Administrator decisions](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [Submission access and outcomes](../../src/__tests__/operators/catalog-review.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-242: Administrator Catalog inventory and labels

**Intent:** Administrators can find and label approved versions without confusing publication with a shared installation.

**Applies To:** Admin

**Acceptance Criteria:**

1. List central registrations and approved submissions once per Operator, excluding private and pending records. Apply authority, search, shared enablement and profile filters before the cursor limit. <!-- @impl: src/operators/registry.ts::listManagementOperators --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (pages and searches approved submissions alongside registrations, never private or pending packages or manager-invisible entries) -->
2. Distinguish approval, publication and shared installation status per Operator card in Enterprise and onboarding. Require separate publication consent and confirm all-version withdrawal by a reverified administrator against current Operator, controls and publication revisions, even when the latest approval is unpublished. <!-- @impl: src/operators/registry.ts::withdrawCatalogOperator --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (withdraws only the confirmed publication set and preserves registrations and approved history) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (confirms removal on the named Operator card even when only older versions are published) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (keeps approval and audience separate through publication and withdrawal without an enabled installation) -->
3. Keep navigation responsive while the initial Catalog loads without setup choices or inference previews. Administrators inspect approved submissions from the searchable Catalog without shared installation, execution, credential or grant controls. Returning preserves the selected page and filters. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (finds an approved submission in the paged catalog and inspects its release without offering shared management) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (Back to catalog restores focus to the inspected row with the search intact) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (loads the administrator inventory without setup reads and leaves navigation usable during a slow response) -->
4. Only a reverified administrator can change Catalog display names for registrations or approved definitions. Require CSRF, a nonblank label of at most 256 characters and current Operator and controls revisions. Reject private targets and stale authority. <!-- @impl: src/operators/registry.ts::setCatalogDisplayName --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (rejects delegated managers, revoked admins, private targets, stale controls and invalid rename commands without changing the catalog) --> <!-- @impl: src/routes/operator-management.ts::displayNameBody --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (lets onboarding administrators inspect and label an approval but not publish to groups) -->
5. One administrator-set display name applies across versions. Search authorized listings by current label or original package identity, invalidate old labels, keep verified names and source visible and require explicit refresh after conflicting edits. <!-- @impl: src/operators/registry.ts::listPublishedReleases --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (renames a %s entry without changing its package, audience or personal names, including after an upgrade) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::CatalogDisplayName --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (saves a Catalog-only label for $operator.id while preserving authored identity) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (locks stale renames until explicit refresh and never offers the field to a delegated manager) -->
6. Check approved GitHub submissions individually or by visible page, excluding shared registrations: distinguish updates, current releases and failures. Compare verified source, build, permissions, destinations and setup before explicit approval without assigning an audience; discard outdated results and require refresh after stale or uncertain approval. <!-- @impl: web-ui/src/components/OperatorCatalogUpdates.tsx::OperatorCatalogUpdates --> <!-- @impl: web-ui/src/components/OperatorCatalogUpdates.tsx::createCatalogUpdates --> <!-- @impl: web-ui/src/components/OperatorCatalogUpdates.tsx::CatalogUpdatePreview --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (checks only approved GitHub submissions on this page and compares before approving without publishing) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (keeps other checked rows after an approval but discards changed pins) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (distinguishes no update from a failed check and isolates late results after navigation) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (requires refresh and a new check after %s, never replaying approval) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (offers no update checks for local submissions, shared registrations or delegated managers) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (announces an in-progress safety review without enabling approval) -->
7. Successful inventory reads expose only numeric authentication, identity, controls and inventory durations in Server-Timing. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (separates authentication, identity, controls and inventory timing without exposing identity or choice data) -->

**Constraints:**

- A Catalog display name never changes the authored identity or a personal copy name.
- Require CSRF on withdrawal and preserve approvals, registrations, other Operators, shared workflows and history.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-237](#req-operator-237-administrator-submission-review)

**Verification:** Automated: [operator-admin-catalog.test.ts](../../src/__tests__/operators/operator-admin-catalog.test.ts), [operator-admin-catalog.test.tsx](../../web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-253: Recoverable Catalog removal

**Intent:** Administrators can remove any listing without deleting a registration, losing approval history or silently changing shared automation.

**Applies To:** Admin

**Acceptance Criteria:**

1. Offer removal on every listed card, including unpublished and withdrawn approvals and enabled or disabled registrations. Confirm the Operator, published version count and whether shared automation can still run. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::CatalogListingAction --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (offers removal for every approval and shared profile and warns when automation stays enabled) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (keeps unpublished and withdrawn approvals recoverable and rejects changed version sets in onboarding) -->
2. Reverify administrator identity for listing changes and the removed inventory. Reject stale actions, changed versions, audiences or shared enablement. Filter listed and removed inventories before pagination. <!-- @impl: src/routes/operator-management.ts::catalogAdministrator --> <!-- @impl: src/operators/registry.ts::catalogActions --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (rechecks listing authority and exact snapshots and filters both inventories before the cursor) -->
3. Removal hides the listing and withdraws every live version together. Prevent new activations and new runs of withdrawn copies without erasing prior admissions, personal copies or review evidence. <!-- @impl: src/operators/registry.ts::setCatalogListing --> <!-- @impl: src/operators/registry.ts::publishable --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (withdraws every live version on removal, fences new Catalog admissions and retains evidence and copies after restore) -->
4. Keep removed registrations manageable. Restore only the listing, never publication or enablement. Preserve shared settings, permissions and execution across both changes. <!-- @impl: src/operators/registry.ts::listManagementOperators --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (keeps %s configurations, authority and admissions intact while removing and restoring the listing) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (keeps removed registrations manageable and the removed view admin-only across navigation) -->
5. Keep approved version facts visible in Catalog and Submissions. Explain how to restore a removed listing instead of offering publication or audience retries. <!-- @impl: src/operators/registry.ts::listSubmissions --> <!-- @impl: web-ui/src/components/OperatorSubmissions.tsx::OperatorSubmissions --> <!-- @impl: web-ui/src/components/OperatorPublication.tsx::OperatorPublication --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (shows removed version facts without offering publication until the listing is restored) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps removed approval evidence visible and requires listing restoration before publication) -->

**Constraints:** Require CSRF for mutations. Private definitions and pending-only submissions are not listing targets. Withdrawal alone does not remove a listing.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-242](#req-operator-242-administrator-catalog-inventory-and-labels)

**Verification:** Automated: [Registry and routes](../../src/__tests__/operators/operator-admin-catalog.test.ts), [Catalog](../../web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx), [Submissions](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx)

**Status:** Implemented

---

<a id="req-operator-107-exact-normal-dispatcher-activation"></a>
### REQ-OPERATOR-107: Obsolete Dispatcher deployment retirement

**Intent:** A retired installation cannot provide execution authority or cause a new deployment.

**Applies To:** User

**Acceptance Criteria:**

1. Enabling or replacing an application never creates an installation Worker, namespace or connection secret. <!-- @impl: src/operators/registry.ts::setManagementInstallationEnabled --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (binds enablement and admission to the exact approved application: %s) -->
2. Older approval, deployment and timer records cannot authorize work, even if an owner and installation still match. <!-- @impl: src/operators/application-schedule.ts::selectionDigest --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (REQ-OPERATOR-230: a due pre-cutover consent cannot start work even while its owner and installation still match) -->
3. Old installation credentials cannot authorize profile access, subclass entrypoints or sends. <!-- @impl: src/operators/activity.ts::OperatorDispatcherCapability --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (denies the installed SDK callback protocol before opening a profile or sending a request) -->
4. An Activity containing retired authority or publication state cannot drive, establish a new claim origin or certify a never-started execution. <!-- @impl: src/operators/activity.ts::applicationFenced --> <!-- @test: src/__tests__/operators/application-execution.test.ts (retired %s cannot authorize proof or drive, even for the same ID) -->

**Notes:** Activation and its qualification boundary are documented in [Trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting).

**Constraints:**

- Live retirement requires separate authorization.
- Before removing dedicated infrastructure, fence old timers and admissions, reconcile unknown writes and verify actual parent and installation bindings, not name prefixes.
- No purge tool, compatibility adapter or shared namespace reset.
- Deployment removal proves neither settlement nor absence of writes.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-225](#req-operator-225-exact-normal-dispatcher-activation)

**Verification:** Automated: [application enablement](../../src/__tests__/operators/dispatcher-installation.test.ts), [schedule](../../src/__tests__/operators/application-schedule.test.ts), [protected operations](../../src/__tests__/operators/dispatcher-protected-tools.test.ts), [execution](../../src/__tests__/operators/application-execution.test.ts); Manual: [cutover boundary](../../documentation/lanes/operators.md#replacement-cleanup-verification)

**Status:** Implemented

---

### REQ-OPERATOR-225: Exact normal Dispatcher activation

**Intent:** Enable verifies the exact approved application without deploying infrastructure.

**Applies To:** User

**Acceptance Criteria:**

1. A Dispatcher release starts disabled. Enable verifies the promoted source, compiler provenance, descriptor, profile, required capabilities and module bytes. <!-- @impl: src/operators/registry.ts::verifiedApplication --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (binds enablement and admission to the exact approved application: %s) -->
2. No matching deployment, connection details, workspace or timer is required; activation alone never arms a schedule. <!-- @impl: src/operators/registry.ts::setManagementInstallationEnabled --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-045/046/225: pins the release brief disabled and enables without an installation Worker or timer) -->
3. A stale revision, changed authority, unsupported package or invalid configuration refuses enablement and admission without external work. <!-- @impl: src/operators/registry.ts::managementExecution --> <!-- @test: src/__tests__/operators/dispatcher-installation.test.ts (binds enablement and admission to the exact approved application: %s) -->

**Notes:** The enablement-fence evidence boundary is documented in [Trusted Dispatcher hosting](../../documentation/lanes/operators.md#normal-dispatcher-hosting).

**Constraints:** Management checks, revisions, release pins and original expiry govern protected I/O. Registry transactions recheck expiry and revisions, not live Access membership.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-044](#req-operator-044-github-immutable-package-acquisition)

**Verification:** Automated: [application enablement](../../src/__tests__/operators/dispatcher-installation.test.ts), [schedule](../../src/__tests__/operators/application-schedule.test.ts), [protected operations](../../src/__tests__/operators/dispatcher-protected-tools.test.ts), [execution](../../src/__tests__/operators/application-execution.test.ts), [acquisition](../../src/__tests__/operators/github-release-source.test.ts)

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

1. Durable activity state owns intent, operation IDs, progress, result and cleanup. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) -->
2. Admission persists private pending intent before registry reconciliation; prepared state is not published as queued. <!-- @impl: src/operators/activity.ts::prepareAuthorized --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-016 AC2 /061 AC3/7: shared preparation carries the exact scheduler reservation and current management pins) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-003: instrumented activity state outcomes) --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
3. Admission consumes start authority only after a matching receipt and fresh expiry check. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
4. Concurrent starts queue once, and uncertain responses reconcile against the same receipt. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
5. Disable-first admission remains unqueued, and unknown external mutations are never replayed automatically. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-016: activity admission consume and queue) -->
6. Cancellation or expiry stops only owned compute and reports truthful cleanup without post-expiry uploads; never-driven management Dispatcher cancellation without a resource profile is idempotent through summary acknowledgement and durable no-runtime proof. <!-- @impl: src/operators/activity.ts::cancelDrive --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-016/104: never-started Dispatcher cancellation is confirmed across repeats and cold reconstruction without compute) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-104: absent SDK lease does not prove stopped compute for %s) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-016/104: cancellation acknowledgement satisfies the strict summary wire contract after configuration revocation) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (accepts the original cancellation fence through the strict summary client) --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/routes/operator-activities.ts::app -->     <!-- @manual: Verify owned compute stops, cleanup receipts and no post-expiry uploads on an authorized fresh activity; a cancellation fence alone is insufficient. --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (an abort acknowledgement with %s settlement cannot certify cleanup) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (cancels a never-driven admission idempotently without creating a runtime or scheduling work) -->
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
2. Only the current generation may commit a bounded waiting, completed or failed update. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) -->
3. Waiting work resumes from its durable checkpoint under a new generation. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) -->
4. Terminal, cancelled or unknown-effect work does not restart automatically. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) -->
5. Late generation results are rejected. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-017: durable drive generation and checkpoint) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) -->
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
2. Generation, expiry, cancellation and installation policy gate every protected effect. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-047: private Native generation refuses %s before provider I/O) --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-047/048: native zstd inspection denies malformed bodies and forwards original compressed bytes) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (fences warmed and reconstructed reads writes receipts and inference on current %s loss) -->
3. Protected operations recheck freshly verified human identity or valid [Dispatcher delegation](#req-operator-061-authorized-application-triggers-and-coordination), together with pinned installation/release revisions; explicit-email eligibility depends on successful authorization rather than membership presence or prior failed lookups. <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (current local %s loss during an awaited delegated request prevents forwarding) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (original delegation survives external logout without assuming an alternate owner (native=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (intersects sealed routing labels with current configured groups in current order; never adds a new membership) --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-047: a finite identity transport allowance authorizes one decision, never the next) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-047: revocation during protected source I/O withholds the response) --> <!-- @impl: src/lib/access.ts::resolveOperatorGroupIdentity --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-045/047: current Access identity gates Dispatcher GET source receipts) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-047: %s denies the current Dispatcher authorization without poisoning later verified no-group work) --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-047: %s identity denies ordinary Conductor admission despite an explicit email grant) --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-047: claimed Conductor binding rejects %s live identity rather than accepting its email grant) --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-047: Activity reauthentication rejects %s live identity without replacing original authority) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-047: %s live identity cannot register; verified no-group recovery can) --> <!-- @test: src/__tests__/operators/conductor-production-packet.test.ts (REQ-OPERATOR-050: warmed email-granted Conductor denies packet effects for %s identity and recovers only after verification) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (fresh current %s loss fences delegated work after logout, including cached receipts) --> <!-- @impl: src/lib/access.ts::observeOperatorAccessIdentity --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (uses verified routing labels for the default but not as stable-ID invocation grants) -->
4. Identical logical operations reconcile; changed immutable arguments conflict, and uncertain mutations cannot replay. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (REQ-OPERATOR-047) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (returns identical completed bytes after reconstruction and upstream change; changed arguments still conflict) -->
5. The parent commits each complete source response and the terminal Pi event before returning success. Partial model events are not receipts. Enforce the admitted inference byte limit on both declared and actual provider bytes. Uncertain sends remain fenced. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-047: actual private provider response respects the admitted byte limit (%s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: verified Native generation, rotation and exact replay (%s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-222: %s failure after the send allows no receipt, auth diagnosis or repeat purchase) --> Committed logical responses remain immutable. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047/048) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant) -->
6. Independent task sessions receive finite approved input and resources, share only the admitted inference binding, and receive no principal, storage or publisher credentials. <!-- @impl: src/operators/session-initialization.ts::parseOperatorPiInitialization --> <!-- @impl: host/src/operator-pi-isolated.ts::createIsolatedPiTools --> <!-- @impl: host/src/operator-pi-isolated-runner.ts::runApprovedTasks --> <!-- @test: src/__tests__/operators/session-initialization.test.ts (REQ-OPERATOR-021: finite parent-approved Pi initialization) --> <!-- @test: host/__tests__/operator-pi-review.test.js (REQ-OPERATOR-021: Review composition exposes only fixed sandboxed read and write tools) --> <!-- @test: host/__tests__/operator-pi-isolated.test.js (REQ-OPERATOR-021: each SDK child sees only its declared inputs and can stage one immutable bounded output) --> <!-- @test: host/__tests__/operator-pi-isolated-runner.test.js (REQ-OPERATOR-021: one structured task creates independently isolated SDK sessions and durable identities) -->
7. Closed refusals preserve existing status and distinguish local failure, unavailable authority, exhausted capacity, uncertain effects and required Pi login. Authentication failure survives logging OFF without granting retry, fallback or collection. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @impl: src/operators/activity.ts::admitDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057: missing credentials reach the owner from a real model reservation (logging=%s)) --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (withholds work without misclassifying unavailable evidence as expiry) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: immutable argument conflict is operation-local and cannot replace the original receipt) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-062: missing own receipt is operation-local while stale receipt callers learn no operation state) --> <!-- @impl: src/operators/dispatcher-refusal.ts::dispatcherRefusal --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: malformed $name is operation-local and permits a corrected authorized source) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: configured fetch refusal is policy-local and never grants the refused effect) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: exhausted shared operation capacity remains authority-denied while exact receipts stay readable) --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-047: missing or expired Conductor native auth remains actionable with logging OFF) --> <!-- @test: src/__tests__/operators/conductor-production-inference.test.ts (REQ-OPERATOR-047: Conductor retains safe rejected child auth failure instead of generic 403 with logging OFF) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057: real Pi native %s has only closed owner evidence and never buys a replay) -->

**Notes:** Evidence history and acceptance limitations remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details). Hosted research, judgments, effects, settlement/collection and physical cleanup remain separately unverified; retired workloads provide no passing evidence.

**Constraints:**

- Gateway account credentials stay Root-only, including Flue inference. <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (never retries a provider error or commits reflected account credentials) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant) -->
- Only the parent sees saved authentication, headers, endpoints and provider environment.
- The shared agent’s fixed logical model excludes application provider selection, header injection and profile access. <!-- @impl: src/operators/dispatcher-provider.ts::dispatcherProvider --> <!-- @impl: src/operators/dispatcher-model.ts::generateModel -->
- Stock Pi serializes full transcripts and tools, processes responses and streams reasoning, content, calls and usage. <!-- @impl: src/operators/dispatcher-model.ts::generateModel --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant) --> <!-- @impl: src/operators/dispatcher-model-stream.ts::readModelEvents --> <!-- @test: scripts/ci/dispatcher-recovery.test.mjs (REQ-OPERATOR-047: private Pi bytes grow linearly and live partials follow interleaved deltas) --> <!-- @test: scripts/ci/dispatcher-recovery.test.mjs (REQ-OPERATOR-047: a queued tool start never sends arguments ahead of their deltas) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (preserves Pi tool arguments as they arrive and the exact terminal tool call) -->
- Root routes SDK-prepared HTTP bytes through the original scoped capability. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: private Pi pre-send refusal is terminal and uncharged (%s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (SDK transport rejects unsafe destination %s before egress) -->
- Dispatcher uses supported Flue providers and models without Pi extensions or virtual resolution; Conductor’s restricted resolver stays unchanged.
- SDK authorization binds original Activity, generation, installation, release, source, inference operation and limits. <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-222: %s cannot buy another generation after an accounted reply) -->
- Each send consumes a claim on that operation; only Gateway REST 404 permits the compatibility leg. <!-- @impl: src/operators/activity.ts::dispatcherModelEgressCurrent --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (permits one managed 404 compatibility leg and replays its terminal result without either send) -->
- The public HTTP hook excludes caller fetch/auth/environment overrides.
- The hook provides no WebSocket transport.
- No transport fallback.
- Parent-local discovery distinguishes missing selection, absent credentials, verified authentication rejection and unavailable storage without provider substitution. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057: missing credentials reach the owner from a real model reservation (logging=%s)) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-102](#req-operator-102-native-dispatcher-profile-authority), [REQ-OPERATOR-103](#req-operator-103-dispatcher-operation-accounting)

**Verification:** Automated: [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [generic-profile-admission.test.ts](../../src/__tests__/operators/generic-profile-admission.test.ts), [operator-live-identity.test.ts](../../src/__tests__/operators/operator-live-identity.test.ts), [operator-pi-isolated-runner.test.js](../../host/__tests__/operator-pi-isolated-runner.test.js)

**Status:** Implemented

---

### REQ-OPERATOR-102: Native Dispatcher profile authority

**Intent:** Native Dispatcher profile reads preserve the execution owner and credential boundaries without starting a Pi runtime.

**Applies To:** User

**Acceptance Criteria:**

1. Dispatcher uses only the shared private provider. A Pi-native default requires the owner’s validated built-in Pi model; a managed default uses the configured Gateway target or dynamic route without Pi setup. Onboarding uses the same Pi-native profile under the verified session without loading Enterprise routes. <!-- @impl: src/lib/operator-identity.ts::loadDispatcherRoutes --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-102: onboarding pins native inference and rejects managed substitution or revoked ownership) --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::dispatcherNativeModel --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (managed default needs no Pi R2 access (personal Pi permitted: %s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: private profile refuses %s before login, remote admission or model I/O) -->
2. The parent derives the owner, bucket and fixed settings paths. Neither an application nor a user-session Host can select another owner. <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (pins the saved built-in logical profile with zero Host catalog and no source-session descriptor) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (denies the installed SDK callback protocol before opening a profile or sending a request) -->
3. Governance and current-authority checks surround bounded cancellable profile reads. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-048/090/091: configuration $category at $boundary retains closed private provenance with logging=$loggingEnabled before the same safe refusal) -->
4. An authenticated user-session Host cannot execute Dispatcher inference or return a profile. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/request-router.test.js (REQ-OPERATOR-047: an authenticated workspace cannot run Dispatcher inference or profile discovery) -->

**Notes:** Native transport and codec evidence requires current-head CI; live research, judgments, effects, settlement, collection and physical cleanup remain unverified. The boundary is documented at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Dispatcher with a Pi-native default uses only the execution owner’s saved R2 provider, default model and SDK-resolved authentication with normal Flue inference, without a Pi runtime or live user Host context.
- Existing non-Dispatcher Pi custom/virtual models and credential commands retain their existing boundaries; Dispatcher does not load them or accept caller-supplied credentials.
- Selected model and reasoning remain pinned across reconstruction.
- Credentials and credential fingerprints never persist in Activity state, jobs, messages, journals, diagnostics or exported evidence. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-222: %s failure after the send allows no receipt, auth diagnosis or repeat purchase) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (SDK private files/auth never enter journal, jobs or exports; raw failures retain nonsecret detail only) -->
- Dispatcher returns only request authentication resolved from the selected saved credential through the owner-authorized private capability. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (returns only SDK-derived auth to the trusted caller and denies configuration and credential callbacks) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: preserves SDK $provider OAuth request metadata without flattening or credential mutation) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: preserves SDK-resolved API-key request environment without mutation or ambient fallback) -->
- Caller listing, leases, login, refresh and writes remain denied; Root alone maintains owner credentials, returns only SDK-derived request authentication, and retains fixed SDK auth errors rather than raw causes ([boundary](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary)). <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (rejected renewal with secret echoes has closed evidence and preserves saved auth) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (denies abandoned credential %s operations without R2 access or persistence) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection)

**Verification:** Automated: [request-router.test.js](../../host/__tests__/request-router.test.js), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-103: Dispatcher operation accounting

**Intent:** Operation reservations remain finite, durable and charged once across replay and reconciliation.

**Applies To:** User

**Acceptance Criteria:**

1. Original operator policy supplies finite capacity, default 1024. <!-- @impl: src/operators/dispatcher-operation-limits.ts::dispatcherOperationLimit --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: admitted %i-operation budget denies fresh work at its exact boundary) -->
2. Distinct reservations consume entries; completed retries reuse them. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::loadDispatcherJournal --> <!-- @test: src/__tests__/operators/dispatcher-production-capacity.test.ts (REQ-OPERATOR-047: default 1024 journal counts distinct reads and inference while cached operations reuse slots) --> <!-- @test: src/__tests__/operators/dispatcher-production-capacity-sql.test.ts (REQ-OPERATOR-047: SQL-backed default capacity completes 1024 distinct maximum-length source URLs and reuses cached slots after reload) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: full Dispatcher journal preserves receipts cached retries conflicts and unknown-mutation resolution) -->
3. A model turn reserves capacity before a send. Exact replay adds no charge, and an uncertain send cannot purchase a replacement. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @test: src/__tests__/operators/dispatcher-production-capacity.test.ts (REQ-OPERATOR-047: default 1024 journal counts distinct reads and inference while cached operations reuse slots) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (does not repurchase a generation after %s) -->
4. Receipt and resolution calls consume no entries. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (projects actual journal consumption on receipts without charging cached receipt observations) -->

**Notes:** Native transport and codec evidence requires current-head CI; live research, judgments, effects, settlement, collection and physical cleanup remain unverified. The boundary is documented at [verification boundaries](../../documentation/lanes/operators.md#verification-boundaries).

**Constraints:**

- Profile admission only narrows verified human authority.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-101](#req-operator-101-operator-budget-policy)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-capacity.test.ts](../../src/__tests__/operators/dispatcher-production-capacity.test.ts), [dispatcher-production-capacity-sql.test.ts](../../src/__tests__/operators/dispatcher-production-capacity-sql.test.ts), [dispatcher-protected-tools.test.ts](../../src/__tests__/operators/dispatcher-protected-tools.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-229: Private shared Flue assessments

**Intent:** An application can request an isolated assessment without receiving the identity, credentials or runtime of its owner.

**Applies To:** User

**Acceptance Criteria:**

1. A fresh private Worker receives only declared data and a scoped binding on each application or tool step. No caller headers, owner projection, direct network, container or ambient binding is available. <!-- @impl: src/operators/dispatcher-child.ts::invokeDispatcherChild --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (passes only declared data and a fresh scoped binding, never a parent request or sibling authority) -->
2. One platform-owned stock Flue 3 agent serves a separate named SQLite object per assessment. Only data crosses the boundary; a declared read tool runs in a new pinned child, and another child validates the resulting answer against the evidence. <!-- @impl: src/operators/agents/operator.ts::Operator --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect) -->
3. Recover lost acknowledgements using the immutable submission and request ID, rejecting changed inputs under the same key. After restart, read the exact submission by instance-local number on the original verified instance without repeating effects or inheriting sibling conversations. <!-- @impl: src/operators/dispatcher-assessment.ts::dispatchAssessment --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect) -->
4. Check the original named object, admitted request and receipt before reading or aborting. An interrupted read does not stop work. Cancellation fences the operation and requests durable abort only for that instance. An unanswered submission cannot supply a proposal or prove an effect. <!-- @impl: src/operators/dispatcher-assessment.ts::abortAssessment --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (distinguishes an interrupted observation from a revoked and durably aborted assessment) -->
5. Observe a live submission once per check through the private, non-waiting Flue protocol. Only a matching `202` (`queued` or `placed`) means pending; only a matching `200` can establish settlement. <!-- @impl: src/operators/dispatcher-assessment.ts::observeSubmission --> <!-- @impl: src/operators/dispatcher-assessment.ts::readAssessment --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (distinguishes an interrupted observation from a revoked and durably aborted assessment) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect) -->

**Notes:** [Private assessment qualification](../../documentation/lanes/operators.md#private-assessment-qualification-req-operator-229) covers the primitive, not installed application delivery or live authorization.

**Constraints:**

- Bind opaque addresses to the original run, generation, input, artifact and caller without replacement on stale grants, missing artifacts or expired authority.
- Use supported Flue and Agents SDK interfaces and the main Worker’s generated private namespace.
- Preserve shared Worker exports, unrelated routes and migration history.
- No public agent route, SDK patch, customer code in trusted scope or separate host fallback.
- Final data contains only the proposal.
- The parent operation journal, not Flue data or tool memos, owns each original read and scope, including individually verifiable repeated reads by one tool after cold restart. <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect) -->
- The parent owns model selection, request-local credentials and serialization.
- Neither model nor tool instructions can choose destinations, principals or operation grants. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @impl: src/operators/activity.ts::readAssessmentTool --> <!-- @test: src/__tests__/operators/application-execution.test.ts (replays the exact original per task, denies a stale scope and diagnoses the first invalid private tool result without logging) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-015](#req-operator-015-isolated-approved-worker-loading)

**Verification:** Automated: [public client and fresh children](../../src/__tests__/operators/loader-runtime.test.ts), [generated Worker](../../scripts/ci/verify-dispatcher-worker.mjs), [pending-read and generation interruption](../../src/__tests__/operators/fixtures/dispatcher-resume.mjs), [recovery evidence and redaction](../../scripts/ci/dispatcher-recovery.test.mjs).

**Status:** Implemented

---

### REQ-OPERATOR-230: Application-only Dispatcher delivery

**Intent:** The same pinned application works on demand and at a user-selected interval, with an honest report independent of assessment order.

**Applies To:** User

**Acceptance Criteria:**

1. At invocation the isolated Worker supplies the stateless typed client instead of accepting customer-supplied client code. <!-- @impl: src/operators/dispatcher-child.ts::invokeDispatcherChild --> <!-- @impl: scripts/operator-package/dispatcher-runtime.mjs::clientSource --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (links the host client inside a fresh private Worker without shipping it in the package) -->
2. Install disabled. Save, enablement and timer activation are separate. No per-installation deployment, connection secret or public control route is needed. <!-- @test: src/__tests__/operators/github-release-source.test.ts (REQ-OPERATOR-045/046/225: pins the release brief disabled and enables without an installation Worker or timer) --> <!-- @impl: src/operators/registry.ts::verifiedApplication -->
3. Manual and due runs reach the same approved entry. The chosen duration survives deactivation and editing. A new duration governs reactivated delivery; neither repeated delivery nor cold recovery extends the original delegated expiry. <!-- @test: src/__tests__/operators/application-schedule.test.ts (application-only release brief) --> <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules -->
4. Only fresh application steps matching the persisted checkpoint and original delivery advance. They may read before inference and request writes after settlement. Scoped storage uses only `OPERATOR` through the injected client. Writes require answered settlement; stale steps and model tools cannot write. <!-- @impl: scripts/operator-package/dispatcher-runtime.mjs::clientSource --> <!-- @test: host/__tests__/operator-storage-client.test.js (REQ-OPERATOR-220/230: the hosted client reads and writes relative keys through OPERATOR only) --> <!-- @test: host/__tests__/operator-storage-client.test.js (REQ-OPERATOR-230: a read-only model tool cannot acquire the application storage writer) --> <!-- @test: src/__tests__/operators/execution-context.test.ts (REQ-OPERATOR-230: current child step authority) --> <!-- @impl: src/operators/activity.ts::#operationMatches -->
5. A verified empty result requires no model call. An exactly failed assessment anywhere, including last or alone, permits one immutable schema-valid full report with visible owner attention, not clean success. No summary turn or optional counts are required. <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityResult.test.tsx (keeps attention and the failed final assessment visible on a collected report without counts) --> <!-- @impl: src/operators/activity.ts::#applicationDecision -->
6. Account for every admitted assessment and operation before collection. Missing, foreign, contradictory or duplicated proof, unknown effects, cancellation and lost authority block final collection. Owner rereads never perform effects. <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: refuses final collection on %s despite a complete application report) --> <!-- @impl: src/operators/activity.ts::applicationJournalAccounting --> <!-- @test: src/__tests__/operators/application-execution.test.ts (bounds cumulative history bytes and checks the final journal with %s evidence) -->
7. Settled read evidence returns only archived bytes matching the original completed receipt’s operation, generation, URL and digests, including after a fresh load. <!-- @impl: scripts/operator-package/dispatcher-runtime.mjs::evidence --> <!-- @impl: scripts/operator-package/dispatcher-runtime.mjs::retainedSource --> <!-- @test: scripts/ci/dispatcher-client.test.mjs (settled evidence uses only identified archived bytes, even after a fresh load) -->

**Constraints:**

- The shared compiler reproduces application, manifest and provenance assets. <!-- @impl: scripts/operator-package/compiler.mjs::compileOperatorPackage --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (application-only Dispatcher compiler) -->
- Acquisition checks descriptor, schemas, source, workflow, compiler and module bytes, rejecting mixed, substituted or legacy artifacts. <!-- @impl: src/operators/github-release-management.ts::acquireRelease --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (application-only Dispatcher releases) -->
- Only declared reads may accept one nonempty query string, validated as untrusted data and bound to the task without granting additional actions. <!-- @test: src/__tests__/operators/application-workflow.test.ts (only accepts the declared text query shape for parameterized reads) -->
- After a lost write response, only the same answered step may request readback on its existing wake; unresolved operations block new writes and collection. <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) -->

- Preserve the original invocation, configuration, selected release, generation, delegation and expiry.
- Retired installation credentials, callbacks and timers cannot start work even with unchanged installation metadata. <!-- @test: src/__tests__/operators/application-schedule.test.ts (REQ-OPERATOR-230: a due pre-cutover consent cannot start work even while its owner and installation still match) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (denies a retired callback even with a current activity, delivery and prior connection credential) -->
- Enforce each approved limit at its owning boundary and identify the policy on actual overflow, not merely an allowance above the 1 MiB response default.
- The application owns domain claims, evidence validation and uncertain-write reconciliation; the parent owns immutable receipts and generic atomic coordination.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-229](#req-operator-229-private-shared-flue-assessments), [REQ-OPERATOR-220](#req-operator-220-deterministic-operator-package-compilation), [REQ-OPERATOR-216](#req-operator-216-explicit-application-schedule-activation), [REQ-OPERATOR-240](#req-operator-240-personal-schedule-consent)

**Verification:** Automated: [compiler](../../src/__tests__/operators/operator-package-compiler.test.ts), [acquisition](../../src/__tests__/operators/github-release-source.test.ts), [timer](../../src/__tests__/operators/application-schedule.test.ts), [collection](../../src/__tests__/operators/application-execution.test.ts), [result](../../web-ui/src/__tests__/components/OperatorActivityResult.test.tsx), [Client injection](../../src/__tests__/operators/loader-runtime.test.ts), [Archived receipts](../../scripts/ci/dispatcher-client.test.mjs), [Storage client](../../host/__tests__/operator-storage-client.test.js)

**Status:** Implemented

---

<a id="req-operator-048-dispatcher-execution"></a>
### REQ-OPERATOR-048: Dispatcher execution

**Intent:** A private application makes business decisions. The Activity coordinates its work without duplicating Flue conversation state or granting ambient authority.

**Applies To:** User

**Acceptance Criteria:**

1. Each preparation, declared research tool and settlement decision runs in a fresh pinned private Worker. Only the platform may address the shared agent. <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: src/operators/activity.ts::readAssessmentTool --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) -->
2. Before dispatch, persist the exact input, message, original request, named instance, bounded checkpoint and delivery under the admitted owner, release, generation and expiry. Only an uncertain acknowledgement permits an identical resend. <!-- @impl: src/operators/activity.ts::#advanceApplication --> <!-- @impl: src/operators/dispatcher-assessment.ts::verifyAssessmentIntent --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) -->
3. Interrupted reads resume without resubmission. A pending read releases Activity without reporting failure or waiting through model or tool callbacks. One outstanding Activity recheck and the original deadline govern continuation; Flue owns conversation wakeups. Terminal or fenced work cannot restart. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (yields pending assessments to the existing wake and settles only the original receipt) --> <!-- @impl: src/operators/activity.ts::#scheduleDispatcherRecheck --> <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) -->
4. Only the exact request and numeric submission on the original instance can settle. A single structured proposal is data, not proof of an effect. Definite model or agent failure supplies no progress. <!-- @impl: src/operators/dispatcher-result.ts::assessmentOutcome --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (REQ-OPERATOR-048: one exact Flue 3 assessment) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: refuses final collection on %s despite a complete application report) -->
5. Cancellation, expiry, revoked Codeflare permission and stale callers deny protected work. Nondelegated execution also needs current Cloudflare identity. <!-- @impl: src/operators/activity.ts::#currentApplication --> <!-- @impl: src/operators/activity.ts::#operationMatches --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (blocks the next private child after %s while fetching the pinned artifact) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (fences warmed and reconstructed reads writes receipts and inference on current %s loss) -->
6. Preparation may read but not publish. Only an authorized consumer of a confirmed answer may write within the saved grant. Read-only tools cannot inherit it. <!-- @impl: src/operators/activity.ts::#operationMatches --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) -->
7. Complete accounting, not the last model response, permits collection of one bounded, schema-valid report. A verified empty decision needs no submission. <!-- @impl: src/operators/activity.ts::#accountApplication --> <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects an empty initial decision without a model or a final submission) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: refuses final collection on %s despite a complete application report) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (checks the actual %i-byte UTF-8 report independently of transport limits) -->

**Constraints:**

- No application receives credentials, an SDK address, a delivery token or caller-selected execution scope.
- No container or running session is required.
- Preserve the original invocation, configuration, package, grant, checkpoint, operation budget and authority deadline across restarts.
- Each assessment gets an independent conversation even when submission numbers repeat.
- Persist only the pending proposal and compact delivery facts alongside original parent journal outcomes, never a second conversation or copies of read bodies.
- The application interprets evidence; neither proposals nor failed rows resolve uncertain writes, charges or login failures.
- Collection, cancellation and physical cleanup are distinct.
- Conductor and ordinary drive checkpoints retain their own contracts.
- Pi follows [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection).
- Exclude credentials from inputs, model messages, durable SDK records and exported diagnostics.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-015](#req-operator-015-isolated-approved-worker-loading), [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-104](#req-operator-104-dispatcher-cancellation-and-retirement), [REQ-OPERATOR-105](#req-operator-105-dispatcher-inference-context), [REQ-OPERATOR-106](#req-operator-106-dispatcher-observation-recovery)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts), [application-workflow.test.ts](../../src/__tests__/operators/application-workflow.test.ts), [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts), [settlement and recovery](../../scripts/ci/dispatcher-recovery.test.mjs)

**Status:** Implemented

---

<a id="req-operator-211-original-delivery-evidence"></a>
### REQ-OPERATOR-211: Original delivery evidence

**Intent:** Authorized actors can verify minimal original-delivery facts for shared coordination independently of unrelated later work, while private evidence remains owner-bound and execution authority is unchanged.

**Applies To:** User

**Acceptance Criteria:**

1. Retain the original settlement before delivery. A claim stays held until its consumer commits. Attribute its writes to the consumed assessment even if that decision requests another assessment. <!-- @impl: src/operators/activity.ts::#advanceApplication --> <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: src/operators/dispatcher-result.ts::verifiedDeliveries --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) -->
2. A claim’s first trusted delivery origin stays pinned within its owner/installation/Activity/generation. <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/application-state.test.ts (pins the first delivery across later updates but not a new attempt) -->
3. A new attempt uses its own trusted delivery origin, never an inherited historical origin. <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/application-state.test.ts (pins the first delivery across later updates but not a new attempt) -->
4. Authorized original-owner reads and same-scope coordination projections remain independent of unrelated run completion or collection. <!-- @test: src/__tests__/operators/application-execution.test.ts (cross-actor delivery projection preserves no-write=%s without disclosing private facts) --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @impl: src/operators/activity.ts::#readApplicationDelivery --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048: %s delivery evidence cannot authorize a retry or disclose another result) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-211 AC4: $kind retry with $fault cannot certify completed execution) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048: holds a pending consumer and isolates unrelated work (%s)) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-211 AC4: retired %s retry journals cannot certify a new settlement) -->
5. Cross-actor state and execution projections expose only explicitly nonprivate coordination, never private results, checkpoints, identities or submission credentials. <!-- @impl: src/operators/activity.ts::readApplicationCoordinationFacts --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cross-actor delivery projection preserves no-write=%s without disclosing private facts) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048: %s delivery evidence cannot authorize a retry or disclose another result) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s accepts only a key/version and rejects caller-selected history or scope) --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (returns opaque original result/checkpoint only with exact collection and settlement, without retiring or driving) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s cannot certify retirement or alter retained evidence) -->
6. Coordination inspection and release select originals internally from the actual scoped key/version and immutable admission evidence. <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s accepts only a key/version and rejects caller-selected history or scope) -->
7. Caller-supplied historical identity or scope is rejected before selecting coordination history. <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s accepts only a key/version and rejects caller-selected history or scope) -->

**Constraints:**

- Original receipts, current authority and uncertain-effect fences remain mandatory; delivery proof grants no execution or recovery authority.
- Compact proof neither replaces retained original payloads nor certifies whole-run completion, collection or physical cleanup.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [dispatcher-application-ownership.test.ts](../../src/__tests__/operators/dispatcher-application-ownership.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [application-state.test.ts](../../src/__tests__/operators/application-state.test.ts), [write attribution](../../scripts/ci/dispatcher-recovery.test.mjs)

**Status:** Implemented

---

### REQ-OPERATOR-104: Dispatcher cancellation and retirement

**Intent:** Cancellation preserves original fenced work and cannot recreate retired execution.

**Applies To:** User

**Acceptance Criteria:**

1. Fence the original generation before withdrawing queued work or stopping a placed assessment. A late acknowledgement can select only that original for cancellation. <!-- @impl: src/operators/activity.ts::#cancelDrive --> <!-- @impl: src/operators/dispatcher-assessment.ts::abortAssessment --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (distinguishes an interrupted observation from a revoked and durably aborted assessment) -->
2. Only a matching aborted settlement confirms the stop. Failed withdrawal or observation leaves the fence in force and cleanup unconfirmed. <!-- @impl: src/operators/activity.ts::#stopAssessment --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (an abort acknowledgement with %s settlement cannot certify cleanup) -->
3. Cancellation during preparation prevents launch. A never-driven cancellation can be repeated without creating any runtime. <!-- @impl: src/operators/activity.ts::fenceDrive --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (blocks the next private child after %s while fetching the pinned artifact) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (cancels a never-driven admission idempotently without creating a runtime or scheduling work) -->

**Constraints:**

- Neither an abort acknowledgement nor a stop observation is a business result, a resource deletion or a reason to retry an effect.
- Cancellation cannot refresh original permissions, recreate a retired runtime or select another instance.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [Flue cancellation](../../src/__tests__/operators/fixtures/flue-native-cases.ts)

**Status:** Implemented

---

### REQ-OPERATOR-105: Dispatcher inference context

**Intent:** Private Dispatcher inference preserves the approved owner selection and reasoning preference.

**Applies To:** User

**Acceptance Criteria:**

1. The parent uses the saved reasoning preference under [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection) in both supported deployments, never synthetic Medium/Off or widened source/reasoning approval. <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: onboarding inherits the owner Pi profile without Gateway routes or model calls) --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (provider-default owner R2 discovery ignores legacy installation Low without relabelling its receipt) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: normal Native admits saved R2 %s independently of Gateway Low) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: normal Native retains $scope $check authorization) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (caller High cannot replace admitted native reasoning (provider-default: %s)) -->

**Constraints:**

- For personal inference, only the parent uses the execution owner’s saved R2 provider, default model and selected authentication token, without a running user session or container. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (pins the saved built-in logical profile with zero Host catalog and no source-session descriptor) -->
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

1. A lost acknowledgement permits only the original keyed submission within the admitted attempt limit. Rejected or changed inputs cannot replace it. <!-- @impl: src/operators/activity.ts::#advanceApplication --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) -->
2. Recovery uses the existing Activity wake. Neither a cold owner read nor a diagnostics request initiates business work. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) -->
3. A lost read preserves the original named instance, request and numeric submission. Repeated interruption cannot overwrite the receipt or lose the next authorized recheck. <!-- @impl: src/operators/activity.ts::#advanceApplication --> <!-- @impl: src/operators/activity.ts::#scheduleDispatcherRecheck --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) -->
4. Revalidate permission, pins, cancellation and deadline before continuing. Missing or contradictory original evidence fences execution. <!-- @impl: src/operators/activity.ts::#currentApplication --> <!-- @impl: src/operators/activity.ts::#applicationFence --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (blocks the next private child after %s while fetching the pinned artifact) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: refuses final collection on %s despite a complete application report) -->

**Constraints:**

- No installation callbacks, phase steering, history offsets, replacement messages, authority renewal or recovery from historical jobs.
- Observer interruption does not establish assessment failure.
- Uncertainty never authorizes duplicate effects or model sends.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-103](#req-operator-103-dispatcher-operation-accounting)

**Verification:** Automated: [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-operator-098-automatic-owned-dispatcher-result-collection"></a>
### REQ-OPERATOR-098: Automatic owned Dispatcher result collection

**Intent:** Owners receive the entire accounted report at completion even if the only or last assessment failed.

**Applies To:** User

**Acceptance Criteria:**

1. Completion and collection commit together after validation of all deliveries and operations. Empty work needs no bookkeeping inference. <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects an empty initial decision without a model or a final submission) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) -->
2. A definite failure at any position retains owner attention without optional counts. Repeated owner reads return the immutable report without executing work. <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/operators/activity.ts::collectBrowserResult --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->
3. Unknown effects, unavailable or foreign settlement, interrupted generation, cancellation and lost authority deny collection. <!-- @impl: src/operators/activity.ts::applicationJournalAccounting --> <!-- @impl: src/operators/dispatcher-result.ts::assessmentOutcome --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: refuses final collection on %s despite a complete application report) --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (holds %s without a reportable row) -->

**Constraints:**

- Preserve original owner, generation, receipt, submission, input, artifact, deadline and journal fences.
- Collection preserves assessment bytes and execution authority.
- Neither recovery nor collection resubmits effects or fabricates cleanup proof.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads)

**Verification:** Automated: [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts)

**Status:** Implemented

---

<a id="req-operator-092-resumable-dispatcher-observation"></a>
### REQ-OPERATOR-092: Resumable Dispatcher observation

**Intent:** Repeated settlement observations retain original work and a validated continuation point.

**Applies To:** User

**Acceptance Criteria:**

1. A resumed observation validates the original named instance and first admitted request before reading the matching numeric submission. <!-- @impl: src/operators/dispatcher-assessment.ts::readAssessment --> <!-- @test: src/__tests__/operators/fixtures/flue-native-cases.ts (recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect) -->
2. An interrupted wait cannot advance the checkpoint or replace the submission. A foreign or malformed outcome cannot authorize a decision. <!-- @impl: src/operators/activity.ts::#advanceApplication --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: refuses final collection on %s despite a complete application report) -->

**Constraints:**

- The SDK owns conversation recovery without copied history, cursor protocols or receipt-only fallback.
- Retain the original deadline, authorization, generation, cancellation and uncertainty fences.
- Owner and diagnostic reads remain passive under [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [Flue restart](../../src/__tests__/operators/fixtures/flue-native-cases.ts)

**Status:** Implemented

---

<a id="req-operator-062-repository-only-dispatcher-transport"></a>
### REQ-OPERATOR-062: Repository-only Dispatcher transport

**Intent:** Bounded package-selected transport reuses existing parent authority.

**Applies To:** User

**Acceptance Criteria:**

1. Approved repository-only packages select bounded GET/POST/PUT requests with immutable arguments. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (forwards configured-repository POST and PUT bytes at the configured API without domain preflight or caller credentials) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (returns identical completed bytes after reconstruction and upstream change; changed arguments still conflict) -->
2. Unknown mutations retain generation for authorized readbacks; only verified original-request and completed-read receipts may resolve uncertainty without replay. Inference recovery neither repeats nor erases them. Closed uncertainty metadata cannot turn a possibly attempted write into a retryable no-effect failure. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: generic Activity mutation receipts and resolution) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-062: uncertain actual mutation keeps its original ID unknown and forbids blind replay) -->
3. The application receives the original input, configuration and approved settings, with opaque context confined to the current tool delivery. No setting expands authority or discloses credentials. <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: src/operators/activity.ts::readAssessmentTool --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) -->
4. HTTP source mutations use only the configured authenticated GitHub API transport and declared saved repositories; omission of the saved write selector denies mutation authority. <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (requires an explicit saved write-repository selector while retaining authorized research) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-010/035: %s stored artifact cannot authorize a configured GitHub write) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (forwards configured-repository POST and PUT bytes at the configured API without domain preflight or caller credentials) -->

**Constraints:**

- Existing parent authority and original deadlines remain mandatory; no activation or new principal is implied.
- A named portal call is a separate journaled write requiring the exact tool grant, current owner connection and answered step, never a generic fetch exemption. <!-- @impl: src/operators/operator-runtime-capability.ts::prepareDispatcherPortal --> <!-- @impl: src/mcp-portal-interceptor.ts::sendPortalRequest --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (denies an unauthorized portal call before sending: %s) -->
- Portal calls accept no caller URL or session and permit no reflected credential, generic readback resolution or replay after a lost response. <!-- @impl: src/mcp-portal-interceptor.ts::sendPortalRequest --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (denies an unauthorized portal call before sending: %s) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (journals an exact owner portal call across a cold wake: %s) -->
- Model identity and delivery fences follow [REQ-OPERATOR-222](#req-operator-222-dispatcher-model-permit-delivery-fencing).
- Detailed preserved wire and fencing clauses remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details) and the [phase boundary](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Implemented

---

<a id="req-operator-222-dispatcher-model-permit-delivery-fencing"></a>

### REQ-OPERATOR-222: Dispatcher model delivery fencing

**Intent:** A model request and its response stay bound to the original authorized application delivery.

**Applies To:** User

**Acceptance Criteria:**

1. The authenticated Activity binds the original input, artifact, generation, delivery, assessment, admitted profile, turn and full Pi transcript to one operation before sending. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant) -->
2. Reauthorize a matching terminal reply on every replay. Only a committed tool call can precede another turn. Never adopt another delivery, damaged receipt or later credential as a replacement for a claimed generation. <!-- @impl: src/operators/activity.ts::reserveDispatcherOperation --> <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-222: another turn needs the original committed tool request (%s)) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-222: %s cannot buy another generation after an accounted reply) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-222: %s cannot be replayed or replaced on a cold wake) -->
3. The last transport and response commit verify the live reservation. Cancellation, changed scope and interrupted sends prohibit success or repurchase. <!-- @impl: src/operators/dispatcher-model-stream.ts::modelEventResponse --> <!-- @test: scripts/ci/dispatcher-recovery.test.mjs (REQ-OPERATOR-222: a private Pi stream publishes the terminal event only after commit) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (refuses direct Native I/O if strict mode changes while claiming the model send) --> <!-- @impl: src/operators/activity.ts::dispatcherModelEgressCurrent --> <!-- @impl: src/operators/dispatcher-sdk-services.ts::forwardDispatcherSdkHttp --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-222: %s failure after the send allows no receipt, auth diagnosis or repeat purchase) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) -->

**Constraints:**

- A send claim indicates possible I/O, not confirmed vendor billing; uncertainty never authorizes repurchase.
- Existing parent authority and original deadlines remain mandatory; no activation or new principal is implied.
- Only the trusted Flue instance can request generation from its Activity; applications receive no permit, SDK callback or replay endpoint. <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (denies the installed SDK callback protocol before opening a profile or sending a request) -->
- Use the existing [operation journal](../../documentation/lanes/operators.md#dispatcher-oauth-maintenance-and-phase-projection-boundary); never store credential material or a second wire transcript.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport)

**Verification:** Automated: [protected operations](../../src/__tests__/operators/dispatcher-protected-tools.test.ts), [owner services](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [journal recovery](../../src/__tests__/operators/application-execution.test.ts)

**Status:** Implemented

---

<a id="req-operator-093-authenticated-empty-dispatcher-scope"></a>

### REQ-OPERATOR-093: Authenticated empty Dispatcher scope

Relocated to [the Dispatcher application specification](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-093-authenticated-empty-dispatcher-scope) with its original requirement ID. This is a compatibility link, not an active Root policy. Root retains generic identity, grants, transport, original operation/SDK receipts, lifecycle and collection fences under [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution) and [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport).


<a id="req-operator-094-exact-phase-model-permit-retirement"></a>

### REQ-OPERATOR-094: Unsent model reservation retirement

**Intent:** Verified original delivery binding distinguishes unused model reservations from attempted or uncertain sends without weakening collection fences.

**Applies To:** User

**Acceptance Criteria:**

1. An active reservation belongs only to the original admitted delivery and assessment. A crossed or stale identity receives no send authority. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-222: %s cannot buy another generation after an accounted reply) -->
2. Mark a failed reservation `not-sent` only in the absence of a physical send claim and response. Retain its consumed capacity and never synthesize an answer. Missing or contradictory facts cannot release work. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @impl: src/operators/activity.ts::applicationJournalAccounting --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007: private Pi pre-send refusal is terminal and uncharged (%s)) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (never promotes a proven unsent failure to an unknown charge on replay) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-229: checks original model and tool evidence before releasing a fenced activity (%s)) -->
3. No installation callback, including one racing admission, can grant model authority or trigger credential access. <!-- @impl: src/operators/activity.ts::OperatorDispatcherCapability --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (denies the installed SDK callback protocol before opening a profile or sending a request) -->

**Constraints:**

- Original authority, deadlines, exact final assessment and unresolved-operation coverage remain mandatory.
- A crash in flight never authorizes retry.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport)

**Verification:** Automated: [protected operations](../../src/__tests__/operators/dispatcher-protected-tools.test.ts), [owner services](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [journal recovery](../../src/__tests__/operators/application-execution.test.ts)

**Status:** Implemented

---

<a id="req-operator-063-bounded-dispatcher-diagnostics"></a>
### REQ-OPERATOR-063: Bounded Dispatcher diagnostics

**Intent:** Diagnostics explain observed execution and rejection boundaries without becoming authority.

**Applies To:** User

**Acceptance Criteria:**

1. Parent rejections follow the [bounded failure-evidence contract](../../documentation/lanes/operators.md#non-authorizing-dispatcher-diagnostics). Optional receiver checkpoints correlate the original Activity without its name or request. Missing authorized metadata-only receipts indicate operation-local misses, not attempts or authority failures. Stale grants or invalid retained-source proof remain refusals. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::recordActivityRpcCheckpoint --> <!-- @test: src/__tests__/operators/activity-rpc-checkpoints.test.ts (native ordinary plan RPC returns null and emits only four bounded hashed stages across repeat reads) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (keeps an authorized metadata miss local, then charges and sends the original GET only once) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (does not silently downgrade an invalid retained-source proof to an ordinary miss) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (does not turn a committed read refusal into an uncertain effect if the warning sink throws) -->
2. Failed settlement telemetry uses trusted Activity/generation and recognized fixed operation classes; foreign or malformed submission labels remain unknown. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (separates delayed assessment outcomes even when both instances issued submission 1) -->
3. Child logs and submissions cannot supply failure causes, settlement or replay authority. Only the parent correlates evidence from the original assessment and journal. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (separates delayed assessment outcomes even when both instances issued submission 1) -->
4. Private applications cannot import diagnostic records or assert host, SDK or journal classifications. Deny obsolete report paths before any external operation. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (rejects child %s observations without affecting the original activity) -->
5. Recorder failure cannot renew authority, publish results, replace a refusal, repeat an effect or change the original return value. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (recorder refusal cannot grant a retry or replace the original response) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) -->
6. Pre-reservation parsing/capability failures report fixed categories, bounded validation-rule labels and parent-owned Activity/generation without logging credentials, prompts, bodies, arbitrary child values or exception text. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::recordActivityRpcCheckpoint --> <!-- @test: src/__tests__/operators/activity-rpc-checkpoints.test.ts (REQ-OPERATOR-063 AC1/5/6: receiver checkpoints) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal) -->

7. An exact settlement, refusal of journal accounting and final collection are independently observable. No observation authorizes a result, purchase or write. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains the exact failed settlement separately when the journal prevents collection with logging off) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: with logging off, a model_error cannot replace a %s tool handoff) -->

**Notes:** Wire and fencing details are documented in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**

- Original parent authority/deadlines remain mandatory; no activation or new principal.
- Use the exact public receipt without Activity-owned Flue observation offsets, report polls or transcript reconstruction.
- Terminal evidence excludes tool/model/assessment content and opaque identifiers; collection authority is unchanged. <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (exposes a closed failure for %s without provider detail or invented progress) -->
- Schema diagnostics: ≤4 unique closed rule labels plus truncation; no raw validation issues/arbitrary field names.
- Reservation denials distinguish lease-mismatch/operation-limit using transaction-observed lease and parent-owned Activity/generation. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: reservation diagnostic wire reports) -->
- Exhaustion: journal count/configured operation limit; existing receipt/conflict/unknown-effect-resolution admission order preserved. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: full Dispatcher journal preserves receipts cached retries conflicts and unknown-mutation resolution) -->
- Reservation logging outages preserve generic403/lifecycle/original authority, including owner transport. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: owner reservation logging outage preserves) -->
- A child cannot promote a readiness report to evidence of a completed assessment.
- Exclude bodies, assessment values, prompts, tool inputs/outputs, raw errors, credentials and opaque identifiers; never assessment/settlement authority.
- Diagnostic data excluded from existing projected-result accounting; page/record/result/source bounds unchanged; operation capacity follows admitted policy.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [attempt evidence](../../src/__tests__/operators/dispatcher-attempt-evidence.test.ts), [receiver](../../src/__tests__/operators/activity-rpc-checkpoints.test.ts), [public diagnostics](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts), [operations](../../src/__tests__/operators/dispatcher-production.test.ts), [lifecycle](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [settlement](../../src/__tests__/operators/dispatcher-result.test.ts)

**Status:** Planned

---

<a id="req-operator-081-retained-dispatcher-causal-evidence"></a>
### REQ-OPERATOR-081: Retained Dispatcher causal evidence

**Intent:** Owners identify observed failures and unfulfilled handoffs from retained, use-case-independent evidence without replaying work or manufacturing missing history.

**Applies To:** User

**Acceptance Criteria:**

1. The Activity retains its ordered handoffs from admission to collection or fencing. Its existing bounded optional recorder and authoritative operation journal have distinct roles. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: with logging off, a model_error cannot replace a %s tool handoff) -->
2. Expose closed causes and bounded fingerprints, distinguishing originating and catching boundaries. Do not invent unavailable source coordinates. <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (refuses arbitrary getters and inaccessible Proxy metadata without executing error access) --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (preserves the original %s refusal behind a generic wrapper) -->
3. Component verification combines actual public-SDK receipt, application, commit and settlement evidence with serial/nonserial application-consumer and parent-retention checks. This does not claim a single full-stack hosted execution. <!-- @manual: Component diagnostics evidence review -->
4. Logical operation, host attempt, Pi task, diagnostic sequence and Flue instance/request/submission remain distinct. Do not manufacture SDK attempt IDs. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (separates delayed assessment outcomes even when both instances issued submission 1) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant) -->
5. The assessment binding is independent of application or Renovate phase state. <!-- @impl: src/operators/dispatcher-public-diagnostics.ts::receiptCorrelation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (separates delayed assessment outcomes even when both instances issued submission 1) -->
6. Deduplicate failure copies, never independent attempts. Across restarts, even without optional capture, retain the original protected read failure, service, time, duration and opaque operation reference. Cached refusals and child wrappers add no attempt. Application-handled HTTP responses are not transport failures. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (keeps the first failure and preceding success outside the recent window when later work is %s) --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (separates delayed assessment outcomes even when both instances issued submission 1) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::readAssessmentTool --> <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (retains the $fault failure behind the child 403 once, with logging=$loggingEnabled) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (a handled source 404 and exact task replay create no failure or second request, logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (distinguishes a host refusal from a child 403, policy=$policy, logging=$loggingEnabled) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (keeps the operation limit distinct from a login failure, logging=%s) -->
7. Recovered failures never become a successful successor’s terminal cause. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (keeps the first failure and preceding success outside the recent window when later work is %s) -->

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
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) uses public receipt facts only, never private SDK storage or patched code.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback), [REQ-OPERATOR-084](#req-operator-084-activity-causal-diagnosis), [REQ-OPERATOR-108](#req-operator-108-accessible-activity-details-and-export)

**Verification:** Automated: [attempt evidence](../../src/__tests__/operators/dispatcher-attempt-evidence.test.ts), [dispatcher-public-diagnostics.test.ts](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts); Manual: [Component diagnostics evidence review](../../documentation/lanes/operators.md#component-diagnostics-evidence-review)

**Status:** Planned

---

<a id="req-operator-082-diagnostic-fence-noninterference"></a>
### REQ-OPERATOR-082: Diagnostic fence noninterference

**Intent:** Owners retain authoritative original-generation fence reasons without diagnostic capture changing execution outcomes or authority.

**Applies To:** User

**Acceptance Criteria:**

1. Commit the reason on the authoritative original-generation fence before attempting withdrawal or cleanup. <!-- @impl: src/operators/activity.ts::fenceDrive --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC3/4 full synthetic terminal reserve drops the later capsule but preserves authoritative cancellation) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (cancels a never-driven admission idempotently without creating a runtime or scheduling work) -->
2. Logging OFF suppresses optional recordings without hiding functional failures, operation status or fences. <!-- @impl: src/operators/activity.ts::fenceDrive --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: with logging off, a model_error cannot replace a %s tool handoff) -->
3. Diagnostic observation, including optional recorder failure, preserves original results or thrown values, fencing, authority and uncertain-effect no-replay guarantees. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (recorder refusal cannot grant a retry or replace the original response) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) -->
4. Capturing error metadata never invokes arbitrary error or transport getters. <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-082: diagnostic error capture refuses unsafe transport getters without exposing private exception content) --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::captureError -->
5. Validated transport refusals and Root-owned closed SDK classifications remain visible after reconstruction without private exception content. <!-- @impl: src/operators/dispatcher-sdk-services.ts::sdkServiceFailure --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (rejected renewal with secret echoes has closed evidence and preserves saved auth) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-222: %s cannot be replayed or replaced on a cold wake) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-007/047: verified Native generation, rotation and exact replay (%s)) --> <!-- @impl: web-ui/src/api/operator-diagnostics-wire.ts::diagnosticErrorSchema --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (reads a record detail with verified source links, bounded error lineage and uncertain affected effects without offering replay) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (rejects invalid or unknown transport metadata %j without exposing it or changing the Activity) -->   <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic -->
6. Distinguish upstream from wrapper HTTP status. Attribute HTTP 409 to private inference only with matching evidence. Never infer vendor or OAuth failure or guess the conflict condition. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::conflictCause --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (explains a protected tool read conflict without implying an inference request) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (does not attribute a later operation conflict to an earlier model attempt) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: compact OAuth diagnosis distinguishes upstream400 from wrapper403 and links safe retained evidence) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: a private inference conflict shows HTTP409 and safe recovery without claiming a vendor failure) -->
7. Child envelopes cannot assert Root-owned SDK classification. Child SDK envelopes cannot assert Root-owned journal gate metadata or its public classification. <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (child SDK envelopes cannot assert Root journal refusal classification) --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (rejects child %s observations without affecting the original activity) -->

**Constraints:**

- Version1 endpoint, selection/scan semantics, ten-second wait and64KiB response limit follow [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback) unchanged.
- Version2 authorization, selector rejection, no-store responses and sealed binding/high-water/epoch cursors follow the [API contract](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2).
- [Retention bounds](../../documentation/lanes/operators.md#retained-diagnostics-storage-bounds) govern allocation, reserved capacities, independent routine eviction and explicit exhaustion.
- [API paging](../../documentation/lanes/api-reference.md#retained-causal-diagnostics-version2) preserves record/byte/deadline ceilings and progress for every valid retained record.
- Export only private-safe closed metadata and opaque digests under the [privacy/source contract](../../documentation/lanes/operators.md#source-owned-sdk-observations).
- Diagnostic presentation grants no execution or replay controls.
- No new TTL, cleanup scheduler or deletion authority.
- [Noninterference](../../documentation/lanes/operators.md#retained-diagnostics-noninterference) prohibits authorization-boundary diagnostic awaits, reentrant awaits, invented acknowledgements, renewal, resurrection and speculative repair.
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) uses public receipt facts only, never private SDK storage or patched code.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts)

**Status:** Planned

---

<a id="req-operator-083-retained-diagnostic-readback"></a>
### REQ-OPERATOR-083: Retained diagnostic readback

**Intent:** Owners resume passive, bounded access to retained diagnostic evidence without mistaking retention loss or unavailable history for absence.

**Applies To:** User

**Acceptance Criteria:**

1. Finite, explicitly bounded history, reserved failure/terminal evidence and recorder health survive reconstruction, SDK retirement and result collection for the Activity’s retained lifetime. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC4/5 maximal admissible metadata stops on bytes and advances through every retained event) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC3/4 full synthetic terminal reserve drops the later capsule but preserves authoritative cancellation) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->
2. Additive version2 GETs provide resumable retained metadata under authenticated binding/high-water cursors. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (keeps the first failure and preceding success outside the recent window when later work is %s) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC4/5 maximal admissible metadata stops on bytes and advances through every retained event) -->
3. Deterministic overflow reports loss, preserving digests and retention-loss metadata. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC4/5 maximal admissible metadata stops on bytes and advances through every retained event) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC3/4 full synthetic terminal reserve drops the later capsule but preserves authoritative cancellation) -->
4. Version2 reads remain passive: no journal migration, backfill of historical bindings, opening retired SDK work, renewed authority, result consumption or uncertain-effect replay. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->
5. The v1 endpoint preserves its envelope and explicit unavailable states without opening SDK work. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->
6. Missing storage or uncaptured legacy evidence never becomes zero loss or proof of absence. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC4 expected %s index reconstructs as unavailable rather than legacy or zero loss) -->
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
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) uses public receipt facts only, never private SDK storage or patched code.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-231: Passive Dispatcher failure timeline

**Intent:** The owner can explain one run without advancing execution or confusing missing telemetry with a failed operation.

**Applies To:** User

**Acceptance Criteria:**

1. One accessible action on an owned run opens its chronological v2 diagnosis. Reopen, page and export without entering any recovery-capable route, renewing authority or mutating state. <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (opens the selected run in one action and pages, exports and reopens via passive v2 only) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->
2. Bind trigger, permission, artifact, step, tool, model, protected operation, settlement and cleanup to run, generation, assessment and attempt. Show the last success before the first confirmed failure or missing handoff, current blocker, affected writes and next check. <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (REQ-OPERATOR-081/083/084: passive diagnosis of a new run) --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (separates delayed assessment outcomes even when both instances issued submission 1) --> <!-- @impl: src/operators/dispatcher-diagnosis.ts::explainHandoffs --> <!-- @impl: src/operators/dispatcher-diagnosis.ts::piToolHandoff --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: a replayed read and Pi rejection=%s precede the same model_error (logging %s)) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: preserves %s without inventing a failed row) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: with logging off, a model_error cannot replace a %s tool handoff) --> <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics -->
3. Distinguish wrapper failures, stage timings and observation gaps from exact outcomes. Attribute CPU or memory loss only with matching authoritative service, revision and request or trace evidence. Identify missing or ambiguous links instead of guessing the failing isolate. <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (REQ-OPERATOR-084: resource attribution and November failure patterns) --> <!-- @impl: src/operators/dispatcher-diagnosis.ts::matchPlatformEvidence --> <!-- @impl: src/operators/dispatcher-diagnosis.ts::measuredStep --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: preserves a masked child refusal under the original policy, logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (separates a successful settings read and parse from the final guard timeout and aggregate elapsed time) -->
4. Distinguish functional facts from disabled, dropped, missing, truncated or unavailable metadata and pending, unacknowledged or verified protected capture. A missing archive is not an execution outcome. <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (rolls back interrupted staging and counts missing observations without replacing later results) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-091: missing archive capability cannot replace a managed reply or its original failure) --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (keeps a missing handoff and a truncated metadata gap independent of protected delivery) --> <!-- @impl: src/operators/dispatcher-capture.ts::captureCounts --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (an unacknowledged archive stays visible after successful capture and a cold owner read) -->
5. Under growing load, a stalled or failing sink cannot change authorization, decisions, operations, settlement or cancellation. <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: logging %s preserves the complete streamed assessment and its cold replay) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: logging %s cannot settle or repurchase a partially failed provider stream) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) --> OFF skips optional suppliers. ON uses one sequential uploader and protected durable staging without a proportional in-memory backlog. Account separately for the largest individual record. <!-- @impl: src/operators/dispatcher-capture.ts::createDispatcherCapture --> <!-- @impl: src/operators/dispatcher-model.ts::generateModel --> <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (compares ON and OFF through growing bursts, a stalled acknowledgement and same-run recovery) --> <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (does not open a second upload behind a timed-out recipient or count a late reply) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091/223: logging %s leaves decisions and fenced writes independent of a stalled parent sink) --> <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture -->
6. Later progress never proves recovery. Only the original journal resolution closes an uncertain write. A blocked sibling is not an attempt; a new uncertain write remains a blocker. <!-- @impl: src/operators/dispatcher-diagnosis.ts::explainHandoffs --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (a redirected write stays uncertain without following or replaying it) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (distinguishes a blocked sibling, exact resolution and a new open write, logging=%s) -->
7. An interrupted assessment status read indicates a missing handoff until the same receipt is observed, not a failed assessment or permission to resubmit. <!-- @impl: src/operators/dispatcher-diagnosis.ts::explainHandoffs --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (closes a lost status read only on the same receipt, logging=%s) -->

**Constraints:**

- Preserve owner isolation, access controls, essential security facts, metadata bounds and secret exclusion.
- Summaries exclude raw payloads and private identities.
- Even without optional logging, distinguish a journaled read from subsequent RPC tool JSON rejection and model failure. <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (REQ-OPERATOR-231: distinguishes an RPC tool JSON rejection from a paid model failure with capture off) -->
- Compare equivalent synthetic workloads with logging on and off, including interruption and recovery, without historical replay.
- Qualification requires the exact reviewed host and application; success alone cannot establish diagnostic coverage.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback), [REQ-OPERATOR-084](#req-operator-084-activity-causal-diagnosis)

**Verification:** Automated: [attempt evidence](../../src/__tests__/operators/dispatcher-attempt-evidence.test.ts), [owner reads](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts), [assessment binding](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts), [capture](../../src/__tests__/operators/raw-capture-storage.test.ts), [entry](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx)

**Status:** Planned

---

<a id="req-operator-254-dispatcher-failure-and-collection-evidence"></a>
### REQ-OPERATOR-254: Dispatcher failure and collection evidence

**Intent:** Owners can tell why an attempt failed without mistaking an Operator response for a provider refusal or an unsuccessful run.

**Applies To:** User

**Acceptance Criteria:**

1. Distinguish application-reported handler errors from result encoding failures. Preserve the observed response status and duration, even when the response carries no recognized classification. <!-- @impl: src/operators/dispatcher-child.ts::invokeDispatcherChild --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::childResponseFailure --> <!-- @test: src/__tests__/operators/loader-runtime.test.ts (REQ-OPERATOR-081: reports only a closed child handler or serialization failure without changing the response body) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (does not borrow an earlier invocation or trust an incompatible child report) -->
2. Retain the original tool or planning failure across restart and optional logging choices. A matching parent refusal takes precedence over its application wrapper. <!-- @impl: src/operators/activity.ts::readAssessmentTool --> <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (retains the child report separately from a completed read across restart, logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (retains an application-plan refusal through its outer fence, logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (keeps an exact parent operation conflict ahead of the child transport wrapper, logging=%s) -->
3. Link only reads from the same tool invocation. Distinguish complete, omitted and uncertain operation evidence independently of archive verification. A preceding read does not establish cause. <!-- @impl: src/operators/activity.ts::observeToolRead --> <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (keeps bounded same-call reads with explicit omissions, never a made-up failing read) --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (distinguishes known, incomplete and uncertain affected operations independently of archive verification) -->
4. Display only compatible failure classifications at the matching boundary. Explain what an older status-only response establishes without inventing the original exception. <!-- @impl: web-ui/src/api/operator-diagnostics-wire.ts::diagnosticRecordSchema --> <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::childFailureText --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-084: accepts closed child failures only on matching host wrappers and preserves legacy status-only records) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (distinguishes the tool response from archive and operation coverage, classified=%s) -->
5. Measure successful and failed report collection separately from planning. Distinguish zero duration from an older untimed observation. <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: times $outcome collection ($durationMs ms) independently of the application plan) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityDiagnostics.test.tsx (explains a reported tool failure separately from the completed run and distinguishes measured from untimed collection) -->

**Constraints:** Never expose arbitrary child messages, response bodies or credentials. Diagnostics cannot authorize replay or alter completion.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-230](#req-operator-230-application-only-dispatcher-delivery)

**Verification:** Automated: [Runtime](../../src/__tests__/operators/loader-runtime.test.ts), [Attempts](../../src/__tests__/operators/dispatcher-attempt-evidence.test.ts), [Retention](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts), [Collection](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [Wire](../../web-ui/src/__tests__/api/operator-activities.test.ts), [Activity](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [Diagnostics](../../web-ui/src/__tests__/components/OperatorActivityDiagnostics.test.tsx)

**Status:** Implemented

---

<a id="req-operator-084-activity-causal-diagnosis"></a>
### REQ-OPERATOR-084: Activity causal diagnosis

**Intent:** Owners distinguish observed causes from evidence gaps through accessible Activity diagnostics without inventing originating failures.

**Applies To:** User

**Acceptance Criteria:**

1. The existing Activity surface presents the observed cause or precise evidence gap in plain language, last confirmed success, retained failed/unfulfilled transition, source/attempt distinctions, uncertainty without asserting earliest cause, affected effects and a safe next evidence action. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (requires correlated platform evidence for platform-only termination instead of inventing a JavaScript cause) -->
2. Without later productive work, a generic settlement wrapper cannot hide a concrete service refusal or reported Operator failure. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (keeps a reported child failure ahead of its settlement wrapper, but not a later independent incident) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: an earlier citation failure followed by later work is continued, not recovered or a new fatal cause) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) -->
3. Default diagnostics explain the observed cause or specific limitation, next action and evidence control. Separate an earlier tool error from the final run outcome. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::diagnosisOverview --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityDiagnostics.test.tsx (explains the limits of an older tool status without attributing it to a provider) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: compact OAuth diagnosis distinguishes upstream400 from wrapper403 and links safe retained evidence) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: a private inference conflict shows HTTP409 and safe recovery without claiming a vendor failure) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (reads a record detail with verified source links, bounded error lineage and uncertain affected effects without offering replay) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084 AC3: opens retained operation evidence inside the selected operation without replay or execution) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (announces record-detail loading without replacing the retained timeline or Activity result) -->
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
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) uses public receipt facts only, never private SDK storage or patched code.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-017](#req-operator-017-durable-drive-generations), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-079](#req-operator-079-shared-execution-diagnostic-control), [REQ-OPERATOR-080](#req-operator-080-owned-dispatcher-lifecycle-readback)

**Verification:** Automated: [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts), [Run diagnostics](../../web-ui/src/__tests__/components/OperatorActivityDiagnostics.test.tsx)

**Status:** Implemented

---

<a id="req-operator-108-accessible-activity-details-and-export"></a>
### REQ-OPERATOR-108: Accessible Activity details and export

**Intent:** Owners can inspect accessible retained diagnostic detail and export provenance, loss and capabilities without granting execution controls or inventing missing evidence.

**Applies To:** User

**Acceptance Criteria:**

1. Accessible timeline and detail views expose provenance, loss and capabilities. In Runs, Technical details names the evidence region and keeps keyboard focus when toggled. <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: compact OAuth diagnosis distinguishes upstream400 from wrapper403 and links safe retained evidence) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: a private inference conflict shows HTTP409 and safe recovery without claiming a vendor failure) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (reads a record detail with verified source links, bounded error lineage and uncertain affected effects without offering replay) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084 AC3: opens retained operation evidence inside the selected operation without replay or execution) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (announces record-detail loading without replacing the retained timeline or Activity result) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::evidenceId --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityDiagnostics.test.tsx (keeps keyboard focus on the disclosure and labels technical evidence for the current run) -->
2. Runs first shows current outcome, reported impact, the cause of an exception or recovery, and a single safe next check when needed. Bulk timeline, identifiers, correlation, SDK-import/retention and source versions stay in collapsed technical details; empty correlation and missing source versions are omitted. <!-- @test: web-ui/src/__tests__/components/OperatorActivityDiagnostics.test.tsx (prioritizes uncertain writes over an earlier attempt and gives one non-replay instruction) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (Task127: empty correlation and missing source versions stay omitted when technical details are opened) --> <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (labels all eighteen capture capabilities and Codeflare-derived SDK provenance without claiming historical qualification) -->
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
- [SDK provenance](../../documentation/lanes/operators.md#source-owned-sdk-observations) uses public receipt facts only, never private SDK storage or patched code.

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

1. A parent accounting refusal retains `journal-unaccounted` and its original binding, available unresolved counts and closed gate. A verified settlement is not a collected report. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains the exact failed settlement separately when the journal prevents collection with logging off) -->
2. History, detail and export project the validated operation class from retained parent metadata independently of phase association. <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (projects only validated class from retained metadata %j) --> <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::projectDispatcherOperationEvidence --> <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (a redirected write stays uncertain without following or replaying it) -->
3. Report the validated parent model operation independently of SDK attribution; distinguish a zero-send disposition from an uncertain send. <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::projectDispatcherOperationEvidence --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (reports the original model disposition without disclosing its locator, profile or history) -->
4. A model send claim is not delivery proof. <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084: current Root journal refusal and unassociated model permit remain useful without SDK provenance) -->
5. A retained `not-sent` terminal outcome is not a vendor response or receipt. <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::projectDispatcherOperationEvidence --> <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (reports the original model disposition without disclosing its locator, profile or history) -->
6. Current Root accounting explanations and unassociated model permits are labelled as parent evidence, not SDK-origin or legacy SDK observations. <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084: current Root journal refusal and unassociated model permit remain useful without SDK provenance) -->
7. Technical details retain the closed Root accounting gate and affected-operation correlation. <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::DiagnosticRecordMetadata --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084: current Root journal refusal and unassociated model permit remain useful without SDK provenance) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-084 AC3: opens retained operation evidence inside the selected operation without replay or execution) -->

**Constraints:**

- Existing diagnostic privacy, logging and noninterference fences remain unchanged.
- Absent parent metadata fields stay unknown; version2 reads do not backfill historical bindings.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-081](#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback), [REQ-OPERATOR-084](#req-operator-084-activity-causal-diagnosis), [REQ-OPERATOR-108](#req-operator-108-accessible-activity-details-and-export)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [dispatcher-diagnostics-read.test.ts](../../src/__tests__/operators/dispatcher-diagnostics-read.test.ts)

**Status:** Planned

---

<a id="req-operator-080-owned-dispatcher-lifecycle-readback"></a>
### REQ-OPERATOR-080: Owned Dispatcher lifecycle readback

**Intent:** Owners inspect durable Dispatcher lifecycle metadata without changing execution or mistaking incomplete evidence for a diagnosis.

**Applies To:** User

**Acceptance Criteria:**

1. Authenticated owner reads return the versioned parent lease, bindings, journal counts and bounded request/response correlations. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->
2. Expose matching submission and settlement digests from the parent, explicitly marking unavailable SDK storage. No private SQL or attempts inferred from phases. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (separates delayed assessment outcomes even when both instances issued submission 1) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->
3. Exported snapshots exclude private content and expose only closed metadata and opaque correlations. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->
4. Unavailable, incomplete and changed-binding evidence remains explicit, without proving absent history or completion; charged retries do not determine logical-entry scan completeness. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC4 expected %s index reconstructs as unavailable rather than legacy or zero loss) --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->
5. Caller SQL and selection parameters are rejected. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation) -->
6. Diagnostics reads do not consume execution results. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation) --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->
7. A diagnostics-only cold wake neither recovers admission nor initializes, resumes or retires SDK work. <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->

**Constraints:**

- Reads preserve authority, policy and deadlines; no admission/retry/effect grants.
- Only retained public receipt and settlement facts belong to the exact original run, input and artifact.
- Private SDK SQL, attachments and replacement reader classes are not readback interfaces.
- Unsupported/unavailable history remains explicit, never emptiness proof.
- No retired run, facet or observation stream is opened, migrated or recreated.
- Parent scans: ≤1,024 metadata entries/eight highest logical ordinals; no response bodies/legacy migration or phase-derived SDK attempt IDs.
- Exports: 64 KiB, ten-second response-wait budget, no SDK access.
- Exclude private bodies, raw errors, state/tool/output values; SHA-256 identifier correlations.
- Check owner and original execution binding before and after enumeration; do not infer cross-object atomicity.
- Unavailable or omitted records remain explicit gaps, not evidence of absence.
- No readback execution logs, reservations or lifecycle mutations.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics)

**Verification:** Automated: [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-public-diagnostics.test.ts](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts)

**Status:** Planned

---

<a id="req-operator-079-shared-execution-diagnostic-control"></a>
### REQ-OPERATOR-079: Bounded execution diagnostic observations

**Intent:** Users receive private, bounded execution diagnostics that grant no additional authority.

**Applies To:** User

**Acceptance Criteria:**

1. Application code cannot submit trusted diagnostic events. Bound private failures at the parent; expose only closed classifications and safe fingerprints. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (rejects child %s observations without affecting the original activity) --> <!-- @test: src/__tests__/operators/dispatcher-diagnostics-read.test.ts (refuses arbitrary getters and inaccessible Proxy metadata without executing error access) -->
2. Distinguish a journaled read, a Pi tool JSON refusal and an unconfirmed tool handoff without retaining tool bodies. <!-- @impl: src/operators/activity.ts::readAssessmentTool --> <!-- @impl: src/operators/dispatcher-diagnosis.ts::piToolHandoff --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: with logging off, a model_error cannot replace a %s tool handoff) -->
3. Retain closed reasons for verified failed settlements without private text, replay permission or inferred progress. <!-- @impl: src/operators/dispatcher-result.ts::assessmentOutcome --> <!-- @test: src/__tests__/operators/dispatcher-result.test.ts (exposes a closed failure for %s without provider detail or invented progress) -->
4. Response-tool observations expose bounded allowlisted argument shape, mark incomplete sampling and exclude private values or unknown names. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceResponseObservation --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (reconstructs fragmented SSE arguments and emits only allowlisted shape metadata) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (classifies malformed or non-object arguments without exposing their content: %s) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (marks call-cap overflow sampled and does not claim complete argument shape) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (marks %s sampling without inventing complete argument observations) -->

**Constraints:**

- Diagnostic privacy, trusted correlation and non-authorizing pipeline boundaries follow [REQ-OPERATOR-078](#req-operator-078-correlated-inference-pipeline-diagnostics).
- No producer-report endpoint or installed-host observation budget is required.
- Match Pi task and protected read inside the verified assessment, not on a provider ID alone.
- A background report or child tail cannot identify which assessment settled.
- A closed tool classification requires validation at the owning boundary.
- Unknown/private suffixes never become bounded diagnostic error text.
- Bounded logging is best-effort, not guaranteed delivery; separate protected raw capture follows [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs).
- [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control) owns logging enablement and original admission.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-078](#req-operator-078-correlated-inference-pipeline-diagnostics), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-result.test.ts](../../src/__tests__/operators/dispatcher-result.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-223: Operator-wide logging control

**Intent:** One saved choice controls execution diagnostics without affecting protected work or security audits.

**Applies To:** User

**Acceptance Criteria:**

1. One admitted operator logging setting suppresses all execution diagnostic channels together, preserving effects, original failures, result fences and independent security audits. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/lib/bedrock-native-diagnostics.test.ts (REQ-OPERATOR-079: disabled native logging preserves successful=%s provider completion) --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (suppresses response-shape logs when the admitted logging setting is disabled) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (collects an empty report once even when the optional logger fails (logging=%s)) -->
2. One Enable logging switch saves the operator-wide boolean independently of installation restrictions. An omitted update preserves the saved choice; existing records with no choice default to enabled. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-223: loads logging=%s through the public client and saves the single execution-diagnostics switch) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (persists %s execution logging independently of installation restrictions and Environment limits) -->

**Constraints:**

- Changed-setting saves disable enabled installations for new runs until explicit re-enablement; effective no-ops preserve enablement.
- Admitted runs retain their original logging configuration; security audits remain independent.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [bedrock-native-diagnostics.test.ts](../../src/__tests__/lib/bedrock-native-diagnostics.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx)

**Status:** Planned

---

<a id="req-operator-078-correlated-inference-pipeline-diagnostics"></a>
### REQ-OPERATOR-078: Correlated inference pipeline diagnostics

**Intent:** Explain observed pipeline outcomes without changing execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. Fresh and cached inference observations retain the same trusted correlation without changing response bytes or reservation accounting. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant) -->
2. Interceptor observations correlate route and gateway outcomes without exposing private content. <!-- @impl: src/llm-interceptor.ts::fetch --> <!-- @test: src/__tests__/llm-interceptor.test.ts (correlates %s while separating bounded privacy from protected original evidence) -->
3. Native-stream failures receive closed diagnostic classifications without changing unsuccessful completion. <!-- @impl: src/lib/bedrock-anthropic-native-adapter.ts::adaptBedrockAnthropicResponse --> <!-- @test: src/__tests__/lib/bedrock-native-diagnostics.test.ts (identifies %s while preserving failed completion and private content) -->
4. Settlement observations report the SDK outcome and assessment availability without authorizing completion. <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (retains the exact failed settlement separately when the journal prevents collection with logging off) -->
5. Collection observations report the actual collection outcome without changing result availability. <!-- @impl: src/operators/activity.ts::collectBrowserResult --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (collects an empty report once even when the optional logger fails (logging=%s)) -->
6. A verified abort is distinct from a cancellation request and from physical cessation. <!-- @impl: src/operators/activity.ts::stopAssessment --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-230: private application lifecycle) -->
7. Authorized diagnostic inspection performs no child I/O, replay, renewal or lifecycle mutation. Ordinary owner detail is a different entry point. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->

**Constraints:**

- Existing diagnostic privacy and non-authorizing boundaries follow [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics).
- Correlation uses parent-owned Activity/generation, durable operation ordinal and validated request/response digests; metadata is closed categories, counts, bytes, durations and flags.
- Inference-attempt observations include admitted attempt limit, attempt index, charged count/ordinal and closed classification, never prompts or raw errors. <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @test: src/__tests__/lib/inference-diagnostics.test.ts (REQ-OPERATOR-078: the attempt diagnostic wire accepts only safe counters and closed outcomes) -->
- Logging failures preserve response bytes, cached charges, original read errors, cancellation, authority, deadlines and lifecycle outcomes.
- Response commitment classifies the bounded reader's overflow as `body-limit`; other read failures remain `body-read`, without raw errors or body content.
- Owner inspection reads metadata, never cached responses, in pages of 32 up to 1,024 entries per request.
- No acknowledgement or successful collection alone establishes physical cleanup.
- Producer/SDK observations follow [REQ-OPERATOR-079](#req-operator-079-bounded-execution-diagnostic-observations); shared logging control follows [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts), [bedrock-native-diagnostics.test.ts](../../src/__tests__/lib/bedrock-native-diagnostics.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-077: Bounded producer readiness diagnostics

**Intent:** Retire installed-host readiness observations without giving the application result authority.

**Applies To:** User

**Acceptance Criteria:**

1. No readiness report can advance a shared assessment, reserve an operation or grant collection. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (rejects child %s observations without affecting the original activity) -->

**Constraints:**

- Application policy stays outside the shared runtime, with no SDK observer, phase cursor or replacement telemetry channel.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-079](#req-operator-079-bounded-execution-diagnostic-observations)

**Verification:** Automated: [parent-only observations](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-076: Bounded seal preflight diagnostics

**Intent:** Retire installed-host seal preflight observations without giving the application result authority.

**Applies To:** User

**Acceptance Criteria:**

1. No seal preflight report can advance a shared assessment, reserve an operation or grant collection. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (rejects child %s observations without affecting the original activity) -->

**Constraints:**

- Application policy stays outside the shared runtime, with no SDK observer, phase cursor or replacement telemetry channel.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-079](#req-operator-079-bounded-execution-diagnostic-observations)

**Verification:** Automated: [parent-only observations](../../src/__tests__/operators/dispatcher-public-diagnostics.test.ts)

**Status:** Planned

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
5. In Enterprise and onboarding, only the parent signs bounded Dispatcher UTF-8 reads and writes in the execution owner’s bucket. Isolate by deployment, principal, package pin and installation. Reject path escapes, other operations and caller scope. Never expose credentials, Pi files or Conductor prefixes. <!-- @impl: src/operators/dispatcher-storage.ts::prepareDispatcherStorage --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-scoped-storage.test.ts (REQ-OPERATOR-004/020/048/230: parent-mediated Dispatcher storage) -->
6. Recheck authority before sending and returning, including journal hits. Replay only exact operations within the original budget. An uncertain PUT blocks further writes without retry or a success acknowledgement. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-scoped-storage.test.ts (rechecks the live installation before releasing bytes, including previously completed reads) --> <!-- @test: src/__tests__/operators/dispatcher-scoped-storage.test.ts (does not silently retry or acknowledge an uncertain PUT, including after a cold wake (%s)) -->
7. Dispatcher storage requires declared `storage`, live and pinned permissions, a current step and ready encryption state. <!-- @impl: src/operators/dispatcher-storage.ts::prepareDispatcherStorage --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-scoped-storage.test.ts (REQ-OPERATOR-004/020/048/230: parent-mediated Dispatcher storage) -->

**Constraints:** Storage access cannot escape the admitted owner or activity scope. Dispatcher grants do not change Conductor’s existing session, resource or Sync requirements.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-004](#req-operator-004-shared-restrictive-interception)

**Verification:** Automated: [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [interception-policy.test.ts](../../src/__tests__/operators/interception-policy.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [Dispatcher storage](../../src/__tests__/operators/dispatcher-scoped-storage.test.ts)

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

1. The Enterprise and onboarding Administration Operators link opens the authorized Operator catalog; <!-- @test: web-ui/src/__tests__/components/App.test.tsx (opens the authorized onboarding management page without changing deployment mode) --> legacy Administration Operators bookmarks reach that same catalog instead of the old Endpoint URL editor. <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @impl: web-ui/src/App.tsx::App --> <!-- @test: web-ui/src/__tests__/components/AdministrationLayout.test.tsx (renders the %s navigation) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (opens the installed release catalog) -->
2. The catalog presents release registration, installation configuration, promotion and enablement as separate controls, with server-side grants rather than navigation as authority. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (REQ-OPERATOR-049) -->
3. Newly registered managed operators cannot start until separately approved and enabled. <!-- @impl: src/operators/registry.ts::registerManagement --> <!-- @test: src/__tests__/operators/operator-promotion.test.ts (REQ-OPERATOR-046) -->
4. Conflicts require explicit reconciliation, and management mutations are never replayed automatically. <!-- @impl: web-ui/src/api/operator-management.ts::request --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (REQ-OPERATOR-049) -->
5. Enterprise admins reach the catalog through Administration, with mobile navigation below the header. <!-- @impl: web-ui/src/App.tsx::App --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (uses Enterprise Administration navigation for admins while preserving manager access) -->
6. Display names preserve verified package identity; an unavailable pin cannot borrow another release’s purpose. <!-- @impl: src/operators/registry.ts::getManagementReleases --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (projects the uniquely enabled pinned version rather than an arbitrary other release for multiple installations) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents first-party display names without replacing verified package identity or collapsing release details into status) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (does not rewrite package names according to repository identity) --> <!-- @manual: Verify an unavailable pin does not borrow another release's purpose. -->
7. Environment → Access & Identity links to Administration → Operators → Access & Permissions for global eligibility and limits; installation permission presentation remains separately governed by REQ-OPERATOR-075. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (links from Access and Identity to the administrator-only Operator permissions editor) -->

**Constraints:**

- The catalog and its APIs are restricted to eligible Enterprise or onboarding users.
- SaaS and default mode have no Operator APIs.
- Secret readback is prohibited.
- The retired Gate 1 editor is not reinstated.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-013](#req-operator-013-enterprise-operator-administration-authorization), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface), [REQ-OPERATOR-032](#req-operator-032-secret-safe-administration-readback)

**Verification:** Automated: [Administrator Catalog](../../web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx), [AdministrationLayout.test.tsx](../../web-ui/src/__tests__/components/AdministrationLayout.test.tsx), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [operator-promotion.test.ts](../../src/__tests__/operators/operator-promotion.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

**Status:** Implemented

---

<a id="req-operator-049-operators-management-interface"></a>
### REQ-OPERATOR-049: Operators management interface

**Intent:** Authorized people manage and invoke operators from a separate responsive product area.

**Applies To:** User

**Acceptance Criteria:**

1. Authorize management independently of navigation; only administrators see Access & Permissions and saved audiences, read-only until identity choices arrive. For each permission offer Nobody, Everyone eligible or selected identities; Cancel restores the audience and Apply selection stages it until explicit save. <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (shows the saved policy while choices are slow and keeps failed choices locked until refresh) --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (returns access choices without a routing or inference preview) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::ManagementAccessPanel --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-049: administrators edit four independent audiences in Operators; managers cannot see the editor) --> <!-- @impl: src/routes/operator-management.ts::managementContext --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-049 AC1: management route denies self-nominated users outside global eligibility) -->
2. Catalog, registration, promotion, installation, grants and activity states expose no stored secrets. <!-- @impl: src/routes/operator-management.ts::presentInstallation --> <!-- @impl: src/operators/registry.ts::managementProjection --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-049 AC2: management registration, detail and catalog never return the stored GitHub credential) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-049 AC2: installed release and grant projections do not reveal stored credentials) -->
3. Detail leads with the uniquely enabled installed pin; ambiguous or unavailable pins remain distinguishable rather than borrowing another release. <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (REQ-OPERATOR-049: labels catalog enablement concisely for enabled and disabled operators) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (refreshes verified metadata for an older installed pin without changing its enablement) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (makes the installed version primary and updates the existing installation without creating another) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (reconciles a created but unpinned installation when %s without a duplicate or automatic enable) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (requires an explicit configuration choice when more than one is enabled) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (distinguishes an installed pin with unavailable release details from no installation) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (shows verified tag and publication time on installed and selectable versions while labelling legacy records honestly) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (projects the uniquely enabled pinned version rather than an arbitrary other release for multiple installations) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents the authored name, category and verified installed version in the catalog instead of an opaque release number) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (does not pretend an unverified installed version is a release number) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (offers each alternative version once with its description and publication date beside the choice) -->
4. Search filters as the person types without submission; stale responses cannot replace newer results. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/api/operator-management.ts::listManagedOperators --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (presents first-party display names without replacing verified package identity or collapsing release details into status) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (ignores late search responses when a newer search has already resolved) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (keeps the latest operator detail after reopening a row) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (reveals Search beside Register, filters as the person types, and clears on close without a submit) -->  <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) -->
5. Separate environment, source-specific and advanced limits from staged permissions; Back retains drafts with a combined save and cancelling limits restores only saved limits. Keep Operator ceilings separate from installation restrictions; changes disable installations without discarding saved policies. <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains limit ownership and resets inference to its default without changing other fields) --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: source default resets update only the selected ceiling or installation draft) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (edits the operator capability ceiling after registration without silently editing an installation or keeping it enabled) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (keeps saved missing grants, distinguishes unverified choices and shows local save feedback) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (explains global action limits and scope labels without raw capability keys or suggesting that an ID provisions resources) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::ManagementAccessPanel --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (stages a single audience, restores focus and cancels limits without losing permission edits) -->
6. Support focus and scrolling for long names and errors, with arrows, Home and End moving focus without navigation. Protect unsaved access edits and review feedback across section and history changes: Keep editing restores the draft and location; only Discard edits proceeds. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (retains the registration control and visible long error on a narrow viewport) --> <!-- @manual: Verify keyboard focus and scrolling on narrow and wide browser viewports. --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::navigateSections --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (moves keyboard focus across available destinations without navigating or discarding edits) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (traverses installed sections by keyboard without selecting a version or leaving the active pane) --> <!-- @impl: web-ui/src/components/OperatorSubmissions.tsx::OperatorSubmissions --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps staged access changes across cancelled section navigation and discards only on confirmation) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (protects feedback on Back and discards only on confirmation, link prompt already open: %s) --> <!-- @impl: web-ui/src/components/OperatorDiscard.tsx::createOperatorDiscard -->
7. Retain horizontal mobile navigation, one current link, scaled Administration typography, accents and guidance. Center only list states; preserve inline feedback without enabling installations. <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-008/049/237: all four administrator destinations have one current link, a section heading and restorable history) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (REQ-OPERATOR-008/049: uses Administration section typography and centered navigation across all four admin views) --> <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (keeps unavailable activity and retry inside the list panel and restores its empty state) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (confirms a restriction save beside its action without silently enabling the installation) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (announces the empty activity list after refresh without showing a stale result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (announces the pending access save beside the locked form before confirming success) -->

**Notes:** Guided-launcher acceptance remains separately qualified under [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation); component tests do not establish deployed [responsive/visual acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance).

**Constraints:**

- Access choices need no routing or inference preview. Groups require verified Enterprise issuer-bound IDs.
- Server ceilings apply.
- Automatic collection: [REQ-OPERATOR-098](#req-operator-098-automatic-owned-dispatcher-result-collection).
- Dispatcher setup and Advanced drafts: [REQ-OPERATOR-075](#req-operator-075-installation-permission-choices-and-explanation) AC2–5.
- Operator-wide execution logging: [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control).
- Separate response ceilings/allowances from model-input limits. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains limit ownership and resets inference to its default without changing other fields) -->
- Capacity help and right-edge MDI autorenew reset only the approved default draft, respecting ceilings without saving. <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: $label exposes accessible help/default/reset and persists across reopening) -->
- Numeric columns: phone/medium/wide 1/2/3. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @manual: Verify input/reset alignment and column count at narrow, medium and wide browser viewports. --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: source default resets update only the selected ceiling or installation draft) -->
- Operation default/reset:1024; explain journal/headroom without completion guarantees. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains and persists operation budget independently then resets to 1024) --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-049: reset defaults remain subject to a lower inherited source ceiling) -->
- Submission default/reset:1024; preserve inference, operation settings and admission pins. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: submission attempts %i persist independently and reset to 1024) -->
- Acknowledgment recovery is not paid model retry.
- Hide inactive SDK observation, model retry and domain limits. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-049: offers submission recovery but no legacy model retry, SDK observer or domain settings) -->
- Concise Activate/Deactivate; standard spacing above logging. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @manual: Verify the repeat action and logging spacing on narrow and wide viewports after delivery. -->
- Administration typography for descriptions/support. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail -->
- Next-manual inference: installed-version card, white heading, muted model, right-aligned accent saved-status pill, no em dash. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (labels saved Native provider/model/reasoning as selection, not OAuth success, without a second picker or login) --> <!-- @manual: Verify rendered hierarchy, status contrast, keyboard disclosure and narrow/wide layout after delivery. -->
- Accent links/disclosures; distinct warning/error/success semantics. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail -->
- Accent Catalog profile pills; preserve detail pills and muted metadata colors. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @manual: Run scripts/browser/check-operator-pill-colors.js in a real browser on the catalog and each profile's detail view under two selected accent themes; every returned color comparison must match. -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-046](#req-operator-046-explicit-release-promotion), [REQ-OPERATOR-107](#req-operator-107-exact-normal-dispatcher-activation)

**Verification:** Automated: [Administrator Catalog](../../web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-source-response-suite.tsx](../../web-ui/src/__tests__/operators/operator-source-response-suite.tsx), [operator-management-inference.test.tsx](../../web-ui/src/__tests__/operators/operator-management-inference.test.tsx), [Management activity](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

**Status:** Implemented

---

<a id="req-operator-058-guided-dispatcher-invocation"></a>
### REQ-OPERATOR-058: Guided Dispatcher invocation

**Intent:** Authorized owners enter the installed application's declared input and explicitly start its approved workflow; Root does not recognize application-specific fields or policy.

**Applies To:** User

**Acceptance Criteria:**

1. Guided preparation requires an invocation-eligible pinned Dispatcher installation, but no source Host selection or running user session/container; an empty session catalog does not prevent an authorized assessment. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (sends declared input unchanged even when it differs from legacy configuredRepository and never renders its start capability) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-058: AC1/3/6 empty catalog permits explicit %s input with no source or principal in preparation) --> <!-- @test: src/__tests__/operators/generic-profile-admission.test.ts (REQ-OPERATOR-058: AC1 native-enabled=%s preparation returns a bounded explicit-start capability without any source session) --> <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity -->
2. Input fields and validation come from the approved application schema, without Root-owned domain defaults or an Activity start on opening. <!-- @impl: web-ui/src/components/OperatorApplicationFields.tsx::OperatorApplicationFields --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-209: application-declared input is required and preserved, without a Renovate-specific form) -->
3. The launcher submits the entered input unchanged; application policy interprets it alongside the immutable saved configuration. <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (keeps reads independent of the write repository and does not treat input as a repository grant) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-209: application-declared input is required and preserved, without a Renovate-specific form) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->
4. An uncertain start blocks another start until the exact prepared activity has a known same-ID execution outcome reconciled by its owner; HTTP success with `unknown` or a list refresh does not clear uncertainty. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (does not allow another start after an uncertain response until the prepared activity is reconciled) -->
5. Failed preparation cannot be reconciled against a previous activity. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (does not reconcile failed preparation against an earlier accepted activity) -->

6. An application requiring no per-run fields can explicitly start with an empty input object while scheduling is OFF and no workspace is running. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-061: submits the ordinary configured invocation without requiring automatic runs or a workspace) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) -->
7. An unsupported installed application-control version exposes no launcher. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: web-ui/src/__tests__/operators/operator-application-intake.test.tsx (REQ-OPERATOR-014: an unsupported installed control contract cannot start work) -->

**Constraints:**

- The guided launcher cannot widen server-side invocation authority; opening or previewing it never starts work.
- Dispatcher preparation and child input require no source-session identity, generation or Host metadata.
- The configured default selects the owner’s saved Pi settings and login or an eligible Gateway target; the launcher cannot select a session or change source. <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (pins the saved built-in logical profile with zero Host catalog and no source-session descriptor) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (managed SDK metadata uses platform token limits without caller overrides (route window: %s)) -->
- Neither Dispatcher mode loads Pi extensions or starts a Pi session.
- Discovery and inference require no user-session creation, start, restart, warmup, live Pi process or additional persisted conversation.
- Missing owner, installation, policy, R2 or route authority fails closed without source/credential substitution; an empty user-session catalog is not an authority failure.
- Original owner and admission proofs remain immutable, with their existing authority fences; no current workspace or another session substitutes for them.
- Restricted Conductor authority cannot grant Dispatcher access; legitimate Conductor native authority remains unchanged. <!-- @test: src/__tests__/personal-pi-interception.test.ts (REQ-OPERATOR-058/047: actual Conductor parent grant refuses %s without broadening or retiring original authority) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-007](#req-operator-007-operator-aware-inference-selection), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission)

**Verification:** Automated: [operator-management-activity.test.tsx](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx), [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx), [operator-application-intake.test.tsx](../../web-ui/src/__tests__/operators/operator-application-intake.test.tsx), [generic-profile-admission.test.ts](../../src/__tests__/operators/generic-profile-admission.test.ts), [dispatcher-r2-services.test.ts](../../src/__tests__/operators/dispatcher-r2-services.test.ts), [personal-pi-interception.test.ts](../../src/__tests__/personal-pi-interception.test.ts), [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [Installed review](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Owner controls](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [Personal lifecycle](../../src/__tests__/operators/personal-installation-lifecycle.test.ts)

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
5. The owner explicitly reviews and selects an available upgrade or rollback with the expected installation revision. Show material permission changes and require acknowledgment. Keep the same owner and installation, preserve its own settings, disable it for review and invalidate previous execution authority. No automatic changes. <!-- @impl: src/operators/registry.ts::createPersonalInstallation --> <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: src/__tests__/operators/operator-access.test.ts (filters Catalog links and pages before counts and binds explicit version changes to the owner) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (requires permission change review and reconciles stale upgrades without retrying) -->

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
### REQ-OPERATOR-075: Dispatcher inference setup and permissions

**Intent:** Enablement verifies the invoking owner’s configured default without spending inference tokens or granting new permissions.

**Applies To:** Admin

**Acceptance Criteria:**

1. Reject the retired Gateway selection on configuration. Explicit operator and installation restrictions are saved independently, under current authority and revision fences. Refusal preserves prior configuration, approvals and enablement. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-075/045/068/070: Dispatcher defaults are not configuration grants) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (saves an explicit Gateway restriction without choosing a model or editing the operator) -->
2. Show the effective default without an installation route/model picker, reasoning override or separate login. Reading the selection cannot change a grant. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (reports the configured Gateway default without a Dispatcher model form) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (labels saved Native provider/model/reasoning as selection, not OAuth success, without a second picker or login) -->
3. Advanced retains independent permission and capacity controls, help and resets. Toggling or delayed profile readback cannot change drafts or save them. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-075 AC3: a late profile response preserves Advanced drafts) -->
4. Only inference releases check the exact owner default before enablement, without vendor probes, Pi refresh, model calls, running workspaces or R2 writes; Pi-native checks saved supported model, reasoning and credential locally, while managed native targets and dynamic routes need no Pi files. <!-- @impl: src/routes/operator-management.ts::requireDispatcherSetup --> <!-- @impl: src/operators/inference-selection.ts::resolveDispatcherDefault --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: onboarding denies %s instead of switching to the Gateway) --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: enablement checks the invoking owner without inference or a live session) -->
5. Missing model or login directs the owner to the corresponding session step and sync. Report unavailable verification and blocked defaults separately. Fail closed without fallback, private text, automatic retry or a settings change. <!-- @impl: src/routes/operator-management.ts::requireDispatcherSetup --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: enablement checks the invoking owner without inference or a live session) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (reports %s after one Activate without retry or private text) -->
6. Declared GitHub write targets require a current owner connection and read-only verification of the exact repository and write permission before enablement, independently of inference needs or GitHub sign-in. <!-- @impl: src/operators/operator-runtime-capability.ts::dispatcherGithubSetup --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: onboarding separately verifies the configured repository grant: %s) --> <!-- @impl: src/operators/dispatcher-setup.ts::checkDispatcherSetup -->

**Constraints:**

- Restrictive-policy and original/current admission boundaries remain under [REQ-OPERATOR-014](#req-operator-014-restrictive-operator-policy) and [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission).
- Current verified catalog, Environment/manager authority, controls revision and operator/installation revision fences apply under [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation).
- Unrelated approvals, configuration and grants remain retained under [REQ-OPERATOR-068](#req-operator-068-scoped-restriction-controls) and [REQ-OPERATOR-070](#req-operator-070-installation-configuration-retention).
- Saves disable the selected installation; operator approval changes also disable and revision-bump other enabled installations, with separate revision-current re-enablement under [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation).
- Secret-safe readback and scheduling retain [REQ-OPERATOR-032](#req-operator-032-secret-safe-administration-readback) and [REQ-OPERATOR-061](#req-operator-061-authorized-application-triggers-and-coordination).
- Opening the preview or editing restrictions never writes or enables; save errors follow the no-automatic-retry boundary in [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface) AC4.
- Dispatcher draft separation preserves Conductor's current restriction draft. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (preserves a Conductor restriction draft when changing Gateway reasoning and saving both edits) -->
- Global management eligibility and limits remain with Operators → Access & Permissions under [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface) AC7, never widened by installation choices.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-management-inference.test.ts](../../src/__tests__/routes/operator-management-inference.test.ts), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-management-flow.test.tsx](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-management-inference.test.tsx](../../web-ui/src/__tests__/operators/operator-management-inference.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-224: Installation permission choices and explanation

**Intent:** Permission controls select existing authority without implying identity creation or resource provisioning.

**Applies To:** Admin

**Acceptance Criteria:**

1. Select only server-provided users and verified, issuer-bound group IDs. Reject free-text identities and unresolved display names. Keep saved, unlisted assignments distinct until explicitly removed. <!-- @impl: web-ui/src/components/OperatorGrantPicker.tsx::OperatorGrantPicker --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (filters verified identities, adds by keyboard and touch, keeps issuer-bound unavailable grants and removes only the chosen chip) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps onboarding user-only and saves the selected manager without creating a group or free-text grant) --> <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: src/__tests__/operators/operator-access.test.ts (projects only verified configured identity options and authorized limits to eligible managers, not Access credentials) --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (assigns only configured users, stable groups and supported limits without free-text identities) -->
2. Administration → Operators → Capability Limits distinguishes private and curated inference, GitHub reads and writes, HTTPS hosts, exact MCP Portal tools, supported R2 access and automatic runs. Explain actions and resource limits without implying provisioning. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::CapabilityLimits --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-224: keeps private capability limits independent from curated limits without granting direct storage) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @manual -->
3. Global permissions, registration, manager and runner grants and publication share a searchable keyboard and touch picker. Show the permission label once, a count and individually removable selections. <!-- @impl: web-ui/src/components/OperatorGrantPicker.tsx::OperatorGrantPicker --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (filters verified identities, adds by keyboard and touch, keeps issuer-bound unavailable grants and removes only the chosen chip) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps onboarding user-only and saves the selected manager without creating a group or free-text grant) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management.test.tsx (assigns only configured users, stable groups and supported limits without free-text identities) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (describes the current selection count on each permission search as grants change) -->
4. Use labeled switches for independent choices, explain missing prerequisites inline and apply changes only on Save. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::CapabilityLimits --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps dependent GitHub switches scoped to the edited source without changing compiler trust) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-224: keeps private capability limits independent from curated limits without granting direct storage) --> <!-- @test: web-ui/src/__tests__/operators/operator-storage-limits.test.tsx (explains the missing ceiling and saves independent private and curated storage limits in %s) -->
5. In both deployments, Scoped storage allows either source to opt in to R2 or revoke it. Dispatcher receives no direct storage grant. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::CapabilityLimits --> <!-- @test: web-ui/src/__tests__/operators/operator-storage-limits.test.tsx (explains the missing ceiling and saves independent private and curated storage limits in %s) --> <!-- @test: web-ui/src/__tests__/operators/operator-storage-limits.test.tsx (uses the newly saved maximum when returning to Catalog without granting storage on registration) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (REQ-OPERATOR-224: keeps private capability limits independent from curated limits without granting direct storage) -->
6. Only a boolean opt-in can enable managed local builds, never a client-supplied compiler pin. Omission or reasserting an enabled policy preserves the existing pin. <!-- @impl: src/routes/operator-management.ts::controlsBody --> <!-- @impl: src/routes/operator-management.ts::app.post('/access', --> <!-- @test: src/__tests__/routes/operator-management-local-builds.test.ts (REQ-OPERATOR-013/044: only an explicit admin boolean can enable local imports, never a client pin) --> <!-- @test: src/__tests__/routes/operator-management-local-builds.test.ts (REQ-OPERATOR-013/044: an unrelated access save preserves an existing explicit compiler policy without exposing or silently rotating it) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-013/044: Enterprise administrators can opt in and revoke local builds without changing audiences or limits) -->

**Constraints:**

- Existing restrictive, delegation and management revision guards remain in force. Onboarding offers `storage` for both source limits, but never session, Pi or Conductor resource profiles. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @test: src/__tests__/operators/operator-storage-access.test.ts (REQ-OPERATOR-013/224: onboarding offers storage without Conductor authority and saves either source independently) -->
- Global management eligibility and limits remain with Operators → Access & Permissions under [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface) AC7, never widened by installation choices.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-008](#req-operator-008-enterprise-operator-administration-surface), [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [Storage choices](../../src/__tests__/operators/operator-storage-access.test.ts), [Storage controls](../../web-ui/src/__tests__/operators/operator-storage-limits.test.tsx), [Administration controls](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx), [Compiler policy](../../src/__tests__/routes/operator-management-local-builds.test.ts); Manual: [Operator management interface acceptance](../../documentation/lanes/operators.md#operator-management-interface-acceptance)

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
5. Native shows the saved provider and model and explains that Gateway is not a fallback. No local reasoning override or duplicate sign-in. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-096 AC4/5/6/7: effective inference for your next manual run) -->
6. Managed status reports the caller’s Codeflare Gateway default and effective reasoning, never an installation preference. Provider-default remains distinct from Off. <!-- @impl: src/routes/operator-management.ts::manualInference --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-096 AC1/2/3/6: current caller next-manual-run inference options) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-inference.test.tsx (REQ-OPERATOR-096 AC4/5/6/7: effective inference for your next manual run) -->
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
3. Search is revealed beside Register and clears on close without submission. Escape cancels pending search and restores trigger focus. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (reveals Search beside Register, filters as the person types, and clears on close without a submit) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (Escape closes a pending search, clears filters and returns focus to Search) -->
4. Category presentation does not replace verified package identity. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (separates verified package identity from the category and keeps source replacement out of restrictions) -->
5. Administration → Operators → Catalog shows approved versions with digest and audience separately from shared execution status. Administrators explicitly choose Everyone with Operator access or selected identities, can remove assignments or disable availability and must refresh after a stale change. <!-- @impl: web-ui/src/components/OperatorPublication.tsx::OperatorPublication --> <!-- @impl: web-ui/src/api/operator-management.ts::setCatalogPublication --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps publication out of delegated management) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (publishes the selected version to explicit identities, changes audience and disables without changing a shared pin) --> <!-- @test: web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx (focuses the saved audience and returns to the editor trigger on cancel without publishing) -->
6. Filter approved Catalog publications by current Use, audience and policy before search, counts, five-release pages, cursor validation and direct release lookup. Never disclose denied releases, audiences, author credentials or personal state. <!-- @impl: src/operators/registry.ts::listPublishedReleases --> <!-- @test: src/__tests__/operators/private-package.test.ts (REQ-OPERATOR-043/045/046: reviews only the submitted local package, then separately publishes an isolated copy) --> <!-- @impl: src/operators/registry.ts::publicationAudience --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: src/__tests__/operators/operator-access.test.ts (filters Catalog links and pages before counts and binds explicit version changes to the owner) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (onboarding Catalog discovery and activation require the current eligible owner and CSRF) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (an unavailable release link never substitutes another Catalog item) --> <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (distinguishes an unavailable Catalog from an empty list without disclosing access details) -->
7. Changes invalidate stale listings. A cursor must identify a release in the current filtered result. <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (retries the same Catalog search page and recovers from an expired cursor) --> <!-- @impl: src/operators/registry.ts::listPublishedReleases --> <!-- @test: src/__tests__/operators/operator-access.test.ts (filters Catalog links and pages before counts and binds explicit version changes to the owner) -->

**Constraints:**

- Presentation cannot grant execution or management authority.
- Catalog read failures allow retrying the same view; unavailable releases and invalidated pages offer a return to the list or first page without activating anything. <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (retries a failed release read without changing the selection or activating it) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (an unavailable release link never substitutes another Catalog item) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (retries the same Catalog search page and recovers from an expired cursor) -->

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-049](#req-operator-049-operators-management-interface)

**Verification:** Automated: [Administrator Catalog interface](../../web-ui/src/__tests__/operators/operator-admin-catalog.test.tsx), [Administrator Catalog API](../../src/__tests__/operators/operator-admin-catalog.test.ts), [operator-management-redesign.test.tsx](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx)

**Status:** Implemented

---

<a id="req-operator-068-scoped-restriction-controls"></a>
### REQ-OPERATOR-068: Scoped restriction controls

**Intent:** Scoped restriction controls preserves verified identity and caller authority.

**Applies To:** User

**Acceptance Criteria:**

1. Capability ceiling edits preserve installation policies and disable existing enablement. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (edits the operator capability ceiling after registration without silently editing an installation or keeping it enabled) -->
2. Saved missing grants remain distinguishable from unverified choices, with local save feedback. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/components/OperatorGrantPicker.tsx::OperatorGrantPicker --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (keeps one permission label and reopens only the saved selection from a long directory) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (keeps saved missing grants, distinguishes unverified choices and shows local save feedback) -->
3. Global limits use human scope labels; choosing an ID does not provision resources. Enforce revision-bound administrator edits, reject unsupported grants and leave established shared restrictions unchanged until explicit configuration. <!-- @impl: src/operators/policy.ts::limitsWithinEnvironment --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-068: source limits reject unsupported capabilities, authority escalation and malformed hosts) --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::ManagementAccessPanel --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (explains global action limits and scope labels without raw capability keys or suggesting that an ID provisions resources) -->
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
2. The agent may configure only its request’s exact private revision. Saving validated settings disables execution. Never arm automatic runs, including via package defaults. <!-- @impl: src/operators/registry.ts::configurePersonalInstallation --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) -->

**Constraints:** Restriction edits cannot enable an installation or expand caller authority.

**Priority:** P1

**Dependencies:** [REQ-OPERATOR-068](#req-operator-068-scoped-restriction-controls)

**Verification:** Automated: [delegated lifecycle](../../src/__tests__/operators/agent-lifecycle.test.ts), [operator-management.test.tsx](../../web-ui/src/__tests__/operators/operator-management.test.tsx)

**Status:** Implemented

---

## Owner-scoped observation and control

<a id="req-operator-027-owned-activity-user-surface"></a>
### REQ-OPERATOR-027: Owned activity user surface

**Intent:** Users observe and control owned activities without conflating execution, storage and collection outcomes.

**Applies To:** User

**Acceptance Criteria:**

1. The operator control remains accessible with zero activity. Eligible users can reach both My Operators and their private Runs. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-040: presents concise Operators navigation with explicit refresh and dismissal) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) -->
2. Show one deduplicated notification total, distinguishing unread admissions from working or attention reasons when acknowledging them. Opening the overview clears only acknowledged unread reasons. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-059: shows new summaries since last open and opening acknowledges only observed admissions) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (counts shared update destinations once and routes admin reviews without changing the open activity list) --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (counts only eligible published updates for the owner and deduplicates working, unread and failed runs) --> <!-- @impl: src/operators/registry.ts::runNotifications -->
3. The overview exposes only trusted pinned names and allowlisted admitted task coordinates. <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/operators/activity.ts::getBrowserSummary --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: projects only trusted pinned name and allowlisted admitted task coordinates) -->
4. Unknown activity values are never displayed as zero or offered replay. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: readable owned activity and bounded history) -->
5. The overview pages five owner-scoped entries at a time across at most 20 browsable summaries per operator, and navigates retained history without skips on updates. <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: retains at most 20 browsable summaries per operator without discarding owned results) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: retains only 20 per operator and pages by last seen ID across a new arrival and status update) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: readable owned activity and bounded history) -->
6. An expired or foreign cursor is rejected rather than silently omitting history. <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: exposes five owner-scoped entries and all-working count using a validated stable cursor) -->
7. The paged response counts persisted working owner activities, including those beyond the retained display index; pending boundary preparations without summaries contribute only when in the displayed projection. <!-- @impl: src/operators/registry.ts::upsertOwnedActivity --> <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: counts still-working activities after their historical rows leave the 100-entry index) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-027: recovers persisted working count beyond 1,000 historical summaries) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: exposes five owner-scoped entries and all-working count using a validated stable cursor) -->

**Notes:** Deployed 20-per-operator, second-account and other admission/isolation edge acceptance remains unverified. [Owned activity presentation](../../documentation/lanes/operators.md#owned-activity-presentation) distinguishes presentation and receipt evidence from settlement.

**Constraints:**

- Data routes require verified Enterprise or onboarding authority.
- Data routes are owner-scoped.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup)

**Verification:** Automated: [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [Notification counts](../../src/__tests__/operators/operator-admin-catalog.test.ts)

**Status:** Implemented

---

<a id="req-operator-085-evidence-qualified-sdk-release-observation"></a>
### REQ-OPERATOR-085: Evidence-qualified SDK release observation

**Intent:** Owners can distinguish cancellation, settlement and cleanup without treating collection as proof of resource release.

**Applies To:** User

**Acceptance Criteria:**

1. Collection never implies SDK release. Without proof, cleanup stays unconfirmed. A Conductor stop requires the parent’s matching owned session. <!-- @impl: src/operators/activity.ts::#browserCleanup --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-085: only the matching parent Conductor stop confirms cleanup across cold owner reads) --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-085: owner detail refreshes the report without inventing release or another admission) -->
2. An attempted abort without an exact aborted settlement retains stopping status. Cancellation before a drive begins needs no SDK stop. <!-- @impl: src/operators/activity.ts::#stopAssessment --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (an abort acknowledgement with %s settlement cannot certify cleanup) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (cancels a never-driven admission idempotently without creating a runtime or scheduling work) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) -->
3. Reject contradictory cleanup explanations in both owner views. Released detail requires `sdkCleanupReleased: true`; server-confirmed summaries need no private SDK fields. <!-- @impl: web-ui/src/api/operator-activities.ts::validCleanupRelease --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: preserves %s cleanup with %s evidence on both owner detail paths) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: rejects %s cleanup with unsupported or contradictory %s evidence) --> <!-- @impl: web-ui/src/api/operator-activities.ts::getOperatorActivity --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: accepts confirmed SDK release without claiming physical cessation) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: rejects %s SDK release confirmation) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-085: accepts a server-confirmed released owner summary) -->
4. Explain cleanup independently of execution and collection in Runs and My activity. Distinguish **SDK release confirmed** from an owned stop, prestart cancellation, assessment abort, shared runtime without a per-run acknowledgment or missing historical confirmation. <!-- @impl: web-ui/src/lib/operator-outcome.ts::cleanupLabel --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-085: explains $cleanupEvidence without inferring SDK release from a result) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (REQ-OPERATOR-085: explains $source cleanup in management history and detail without fetching diagnostics) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: exposes full bounded multiline assessments and safe PR links without treating SDK release as physical cessation) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-085: renders confirmed SDK release without an unknown or stopped cleanup label) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-085: pending cleanup is not rendered as confirmed release) -->
5. Ordinary owner-detail cleanup refresh preserves newer execution/collection state, result bytes and unread-admission identity. <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @impl: src/operators/registry.ts::upsertOwnedActivity --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-085: delayed %s cannot regress concurrent %s) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-085: owner detail refreshes the report without inventing release or another admission) -->

**Constraints:**

- Business completion is independent of physical resource deletion.
- Shared Flue provides no per-installation release acknowledgement.
- A summary refresh cannot admit work, retry cleanup, extend authority, migrate a journal or consume a result.
- Verified owner authorization and safe summary fields remain mandatory in both supported modes.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [activity client](../../web-ui/src/__tests__/api/operator-activities.test.ts), [dropdown](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Run detail](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [Management activity](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx)

**Status:** Implemented

---

<a id="req-operator-059-new-activity-observation"></a>
### REQ-OPERATOR-059: New activity observation

**Intent:** Owners notice new runs and can clear the notification count without hiding ongoing work or failures.

**Applies To:** User

**Acceptance Criteria:**

1. Each new owned admission increases the unread count; status updates do not. <!-- @impl: src/operators/registry.ts::upsertOwnedActivity --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-059: counts only new admissions, resets through the observed revision and preserves later arrivals) -->
2. Opening the overview acknowledges only observed admissions for the authenticated owner, under CSRF protection; later admissions remain unread. <!-- @impl: src/operators/registry.ts::listOwnedActivityPage --> <!-- @impl: src/operators/registry.ts::acknowledgeOwnedActivities --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-059: counts only new admissions, resets through the observed revision and preserves later arrivals) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-059: does not acknowledge an admission arriving during page construction) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-059: opening acknowledges only the authenticated owner through the observed sequence and requires CSRF) -->
3. Show square accent counts above zero on Operators and applicable segments. Count each unacknowledged working, retained unread or attention run once, each eligible personal update once across segments, each returned creator review once and each pending administrator review once. <!-- @impl: src/operators/registry.ts::operatorNotifications --> <!-- @test: src/__tests__/operators/operator-admin-catalog.test.ts (counts first submissions and updates only for admins and returns feedback only to the creator) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (counts shared update destinations once and routes admin reviews without changing the open activity list) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-059: shows new summaries since last open and opening acknowledges only observed admissions) -->
4. Opening the overview automatically clears acknowledged unread admissions without collecting results or replaying work. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-059: shows new summaries since last open and opening acknowledges only observed admissions) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-059: acknowledges the observed summary revision with authenticated CSRF POST) -->
5. Count each unacknowledged pending boundary preparation without an owned summary as needing attention, including before the first admission. Once a summary exists, count that activity only by its recorded reasons. <!-- @impl: src/operators/registry.ts::runNotifications --> <!-- @impl: src/operators/registry.ts::pendingOwnedPreparations --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (counts an interrupted preparation only for its owner and only once across summary publication) --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (keeps an interrupted run visible and counted behind 100 claimed reservations) -->
6. In Runs and My activity, **Mark all as read** clears the owner’s current run notifications across pages, including ongoing work and failures. New runs, newly blocked runs and later failures notify once, even outside browsing history. Unrelated badges stay intact. <!-- @impl: src/operators/registry.ts::upsertOwnedActivity --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (rejects stale notices and counts new attention once while a run remains working) --> <!-- @impl: web-ui/src/components/OperatorNotifications.tsx::MarkRunsRead --> <!-- @impl: src/operators/registry.ts::markRunNotificationsRead --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (marks all run notices read without clearing other badges, filtering history or stopping work) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-flow.test.tsx (marks My activity read without dismissing pending submissions) --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (marks the observed run notices across pages and restarts without suppressing new activity or a later failure) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) -->
7. Reject stale, foreign or unauthorized acknowledgments without clearing notifications. Explain conflicts and let the owner retry with the refreshed count. <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (rejects stale notices and counts new attention once while a run remains working) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/registry.ts::markRunNotificationsRead --> <!-- @impl: web-ui/src/components/OperatorNotifications.tsx::MarkRunsRead --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (requires CSRF and a current owner receipt to mark run notifications read) --> <!-- @test: src/__tests__/operators/review-boundary-reservation.test.ts (marks the observed run notices across pages and restarts without suppressing new activity or a later failure) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (marks all run notices read without clearing other badges, filtering history or stopping work) -->

**Constraints:**

- Activity state and the separate working count remain unchanged by acknowledgment.
- Only authorized administrators see the review shortcut and counts for new, updated or flagged submissions.
- Refresh counts separately without polling details, results or package bodies. Only an explicit action clears working and attention notifications.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-227](#req-operator-227-owned-activity-detail-and-result-reads)

**Verification:** Automated: [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts), [Boundary notifications](../../src/__tests__/operators/review-boundary-reservation.test.ts), [Administration](../../web-ui/src/__tests__/operators/operator-management-flow.test.tsx), [Chromium Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

<a id="req-operator-057-readable-owned-activity-results"></a>
### REQ-OPERATOR-057: Readable owned activity results

**Intent:** Owners can inspect complete Review and Dispatcher outcomes as selected readable fields in dropdown activity detail without exposing opaque result fields there.

**Applies To:** User

**Acceptance Criteria:**

1. Owned dropdown detail presents published Review reports as bounded readable fields, without raw API JSON or arbitrary result fields. Only the verified owner can open or export run diagnostics. <!-- @impl: src/routes/operator-activities.ts::handleDiagnosticsV2 --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-057: another owner cannot read private run detail, results or diagnostic exports by ID) --> <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: browser GET preserves original Review reports and settled Dispatcher assessment without collection) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: presents original Review lane findings and incomplete reports as readable evidence, not raw JSON) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: summarizes the actual Dispatcher assessment and rejects opaque result bytes) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: reads the cited Dispatcher compatibility assessment without equating safe with merge readiness) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: distinguishes unsafe assessment and refuses malformed or unreadable evidence) -->
2. Every published Review report, omission and finding remains represented beyond the former preview limits; fields outside the safe readable limit are explicitly marked unavailable. <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: presents every Review report, omission and finding without hiding later evidence) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: keeps early and late Review findings and omissions readable together) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: marks unreadable Review evidence explicitly without exposing unsafe text) -->
3. Detail distinguishes execution, cleanup, collection and explicit attention without turning stale observations into alerts. It retains safe progress and distinguishes pending, failed, unknown, unavailable, incomplete and already-collected outcomes without consuming result authority. <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: readable owned activity and bounded history) --> <!-- @impl: src/operators/activity.ts::browserSummary --> <!-- @impl: src/operators/activity.ts::reconcileDispatcherLease --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (opens an in-app owner-scoped readable result, with diagnostics and a way back, without collecting or restarting) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: labels an old working observation as stale but reserves attention for an explicit signal) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->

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

1. Validated native authentication evidence survives reconstruction independently of optional logging. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057: real Pi native %s has only closed owner evidence and never buys a replay) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-222: %s failure after the send allows no receipt, auth diagnosis or repeat purchase) --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @impl: src/operators/dispatcher-sdk-services.ts::dispatcherSdkCredentials --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057: missing credentials reach the owner from a real model reservation (logging=%s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057 AC6: an unavailable auth-file read is not diagnosed as missing native credentials) -->
2. Owner authentication evidence alone cannot settle an assessment. Only an exact failed outcome under the original authority with no unresolved operations can be collected as a definite failure. <!-- @impl: src/operators/activity.ts::applicationJournalAccounting --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-229: checks original model and tool evidence before releasing a fenced activity (%s)) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-222: %s failure after the send allows no receipt, auth diagnosis or repeat purchase) -->

**Constraints:**

- Native authentication failure details contain only PI_LOGIN_REQUIRED, missing/expired/rejected and provider ID.
- Authentication updates require successful R2 synchronization before explicit authorized retry; automatic restart and inference fallback remain prohibited.
- Foreign receipts, unresolved effects and unavailable observations retain uncertainty.
- Quota, managed-transport and private-refusal failures never establish personal authentication failure.
- Definite provider-authentication failure creates neither an assessment nor an automatic phase successor. <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-057: real Pi native %s has only closed owner evidence and never buys a replay) -->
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

1. Owned dropdown Dispatcher detail puts actionable exceptions before routine results and distinguishes absent decisions from unreadable supplied decision content. Show one plain-language outcome per item with optional supporting assessment. <!-- @test: web-ui/src/__tests__/components/OperatorActivityResult.test.tsx (moves late exceptions ahead of routine outcomes, keeping each reason, link and optional assessment on its own PR) --> <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: distinguishes absent decisions from unreadable content and shows the reported deferral reason) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: supplied unreadable decision and reason remain unavailable rather than absent) -->
2. Show bounded application-reported outcome reasons. Mark unreadable reasons unavailable without exposing their content. For an unfamiliar code, explain the limitation and direct the owner to Diagnostics. <!-- @test: web-ui/src/__tests__/components/OperatorActivityResult.test.tsx (uses a bounded fallback for an unfamiliar code, not a guessed cause or an opaque link) --> <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: distinguishes absent decisions from unreadable content and shows the reported deferral reason) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: supplied unreadable decision and reason remain unavailable rather than absent) -->

**Constraints:**

- Detail remains authenticated, owner-scoped, bounded and secret-free; text is inert and arbitrary result fields and private source identity stay excluded.
- Reported reasons and absent decisions imply no generated assessment, execution authority, recovery authority or merge readiness.
- Existing native authentication, uncertain-effect and explicit-retry safeguards remain unchanged.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results)

**Verification:** Automated: [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [Result details](../../web-ui/src/__tests__/components/OperatorActivityResult.test.tsx)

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
4. Persistent Catalog, My Operators and Runs segments distinguish approved releases, installations and owned execution history; contextual help explains one-time invocation and separately configured automatic runs. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-040: presents concise Operators navigation with explicit refresh and dismissal) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC1/8: keeps segments and nested navigation in the existing dialog without preparing work on opening) -->
5. Desktop and tablet render the activity control as an anchored popover. <!-- @impl: web-ui/src/styles/header.css::.operator-activity-panel --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (renders the panel outside the control so no filtered ancestor can contain it, anchored to the trigger) --> <!-- @manual: Owner verifies the opened overview remains anchored at desktop and tablet widths. -->
6. Mobile renders the activity control as a bottom sheet. <!-- @impl: web-ui/src/styles/header.css::.operator-activity-panel --> <!-- @manual: Owner verifies the opened overview is bottom-fixed at mobile width. -->
7. An ordinary unlocked overview closes on width change. Reposition a pending view or unsaved form without losing edits, focus or uncertain invocation state, including during rotation and keyboard resizing. <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (REQ-OPERATOR-040 AC7 / 238: preserves a pending Create draft across breakpoints and keyboard resizes after failure) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC6: pending %s retains review and prevents another launch or dismissal) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (closes on a width change so a measured layout cannot outlive the width it was measured at, but survives height-only resizes) -->

**Constraints:**

- Profile shows Operators only on overflow. Eligible workspace utilities overflow in the order VS Code, Operators, Vault and return in reverse. <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (moves VS Code, Operators, then Vault into Profile and restores them in reverse order) --> <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-OPERATOR-040: keeps Operators in the header but not in the Enterprise account menu) -->
- In Profile, the Operators icon and label align with the Usage row. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::renderTrigger --> <!-- @manual: documentation/lanes/terminal-and-ide.md#workspace-header-acceptance -->
- The control requires a verified Operator profile in Enterprise or onboarding. <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (REQ-OPERATOR-040: shows the operator control for eligible onboarding users without Enterprise mode) --> Route authorization remains under [REQ-OPERATOR-049 AC1](#req-operator-049-operators-management-interface).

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
2. Populated, creation, configuration and detail views use available width and height within the visible viewport, leaving room for dismissal. The creation editor retains at least five lines with wrapped access feedback. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown.operator-activity-panel--active --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/styles/header.css::.operator-activity-panel--active --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: overview changes only on manual refresh, not timer, focus or reconnect) --> <!-- @manual: Verify available space, text scaling and reachable controls with keyboard open on desktop, tablet and mobile. -->
3. The bounded multi-entry overview scrolls its activity list while preserving accessible history and keyboard navigation. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown-body --> <!-- @impl: web-ui/src/styles/header.css::.operator-activity-list --> <!-- @manual: Owner verifies list scrolling at desktop, tablet, and mobile viewports. -->
4. Catalog, My Operators and Runs center loading, empty, no-match and unavailable messages with any retry action in the list space left by notices, paging and guidance. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown-body --> <!-- @impl: web-ui/src/styles/header.css::.operator-activity-list --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @manual: Compare message placement across the three tabs on short and tall screens. -->
5. Configure expands to show identity beside settings when space permits and stacks settings below identity on phones. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-copy-editor --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @manual: Compare Configure positioning and reachable actions on desktop, tablet and phone with text scaling and an open keyboard. -->

**Constraints:**

- Scrolling must keep all list controls reachable on short screens.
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

1. Keep nested segments, keyboard dismissal, outside taps/clicks, help-first dismissal, pending locks and authorized trigger/Profile focus return. When dismissal, collapse or review risks drafts, focus Keep editing. Escape restores draft and focus; only Discard edits proceeds. After discard, preview Run once only if still ready. <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (dismisses only the topmost help and protects unsaved settings on outside click and rotation) --> <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (dismisses on a phone backdrop tap without a compatibility mousedown and returns to Profile after its menu closes) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC1/8: keeps segments and nested navigation in the existing dialog without preparing work on opening) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-086: follows a bounded release result and returns focus to the same run without replay) --> <!-- @manual: Operator dropdown visual acceptance --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (protects configuration before Run once, including a different target: %s) --> <!-- @impl: web-ui/src/components/OperatorDiscard.tsx::createOperatorDiscard --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (does not preview or execute a target disabled during Run once confirmation) -->
2. Runs and My Operators present up to five entries per page through identical `LOAD 5 MORE` and `NEWER 5` navigation, including pages with no search matches. <!-- @impl: web-ui/src/components/OperatorActivityPages.tsx::OperatorActivityPages --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: %s uses identical five-entry navigation through every row and back) -->
3. Prioritize actionable runs per page, pairing names and context with result or diagnosis actions, safe pinned versions and outcome counts without per-row fetches. Distinguish missing metadata from zero and completion from merge outcomes consistently across summaries, detail and diagnosis. <!-- @impl: web-ui/src/lib/operator-outcome.ts::runOutcome --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (at %i px prioritizes actionable runs on this page and carries impact into detail and back) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-086 AC3: paging summary rows permits only summaries, acknowledgments and separate notification counts) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (projects pinned version and complete outcome quantities without exposing result bodies) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (does not manufacture outcome counts for missing, foreign or malformed result data) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (projects only completed application metadata through cold reconstruction and registry retention: %j) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (omits $name application metadata without fallback or lifecycle/result changes) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (omits metadata for nonobject application result %j) --> <!-- @test: src/__tests__/operators/activity-state.test.ts (does not treat valid metadata as completion or authorization for %s application work) --> <!-- @impl: src/operators/browser-activity.ts::parseOperatorResultSummary --> <!-- @impl: src/operators/activity.ts::getBrowserSummary --> <!-- @impl: web-ui/src/api/operator-activities.ts::operatorActivitySummarySchema --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton -->
4. Detail links only validated repositories, pull requests, comments and releases, rejecting untrusted paths and opaque URLs; a release link requires a safe repository, single tag segment and matching GitHub latest-release API source. <!-- @impl: web-ui/src/components/OperatorActivityResult.tsx::OperatorActivityResult --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-086: an unverified release source for %s %s cannot create links) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: exposes full bounded multiline assessments and safe PR links without treating SDK release as physical cessation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: never creates external assessment links from an untrusted repository path or opaque URL) -->
5. List every authorized configuration after invocation or management filtering in five-entry pages, restricting personal copies to verified owners regardless of administrative roles. Focus named settings beside identity where possible; Cancel beside Save confirms draft loss before collapsing and refocusing Configure. <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (focuses the named copy settings and lets the owner keep or discard only that editor) --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @impl: web-ui/src/api/operator-management.ts::listOperatorInstallations --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-086: private installation visibility depends on the owner, never the administrator role) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (enumerates every authorized installation in five-entry pages across operators without empty operator pages or skipped configurations) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (filters issuer-bound group visibility before the five-entry page: $issuer, groups=$groups) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (rejects a six-installation response rather than silently showing a different page size) -->
6. Run overview, detail and last-refresh timestamps use browser-preferred regional formatting and the saved IANA timezone, preserving native hour-cycle preferences and original instants; absent timezone uses browser defaults. <!-- @impl: web-ui/src/lib/operator-time.ts::formatOperatorTimestamp --> <!-- @impl: web-ui/src/lib/operator-time.ts::formatOperatorTime --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: regional run timestamps) -->
7. Catalog, My Operators and Runs share an anchored desktop dialog and mobile bottom sheet with keyboard navigation, scrolling, configured body typography, scaling and accent, translucency, visible pending, stale and retry states, and per-view refresh and timestamp. <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (announces loading, failure and an empty retry result without treating an offline page as empty) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (retries a failed release read without changing the selection or activating it) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-086: at %i px the visible footer refreshes only the current inventory and preserves its search) --> <!-- @manual: Inspect desktop and mobile layouts for each segment, access, setup, results, creation, imports, private tests, submission, review and audience choice. --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (identifies same-name runs by context and describes page-local filters and outcomes) -->

**Notes:** Component tests do not establish deployed responsive layout or rendered focus visibility; those remain separate acceptance boundaries in [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance).

**Constraints:**

- Preserve owner isolation, Enterprise gating, authenticated grants, CSRF, revisions, approved pins and input validation.
- Runs and My Operators searches are page-local with explicit scope disclosure and uppercase Runs-only operator-filter labels. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: Installed search filters only the current page and survives empty matches, pagination and manual-review back navigation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: filters the visible page by operator independently of execution state) -->
- Page, query and filter context survive pagination, empty matches, segment switches, retries, details and manual-review returns. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: preserves current-page search and pagination when details return or no rows match) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2/10: retries an unavailable Installed page without losing its five-entry cursor or search) -->
- Separate invocation and management; ineligible managers cannot enumerate, and administrator visibility never grants invocation.
- Opaque pagination cursors identify the last returned installation, never its operator.
- Unknown, foreign and newly revoked installation cursors fail closed. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (rejects unknown, foreign and newly revoked installation cursors without leaking hidden records) -->
- Insertions do not skip original remaining installation identities. <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps original remaining installation identities reachable when another installation arrives between pages) -->
- No new scheduler, invocation schema, installation permission, default repository, global theme, imported font, dashboard shell or coordinate-based positioning.
- Status/diagnostics reads do not start, restart, renew, replay or collect work.
- SDK release does not prove physical cessation.
- Existing catalog/management and full activity surfaces remain available; unsupported manual invocation is explained rather than invented.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-033](#req-operator-033-activity-surface-resilience), [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation), [REQ-OPERATOR-042](#req-operator-042-activity-overview-sizing-follows-working-state), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results), [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation)

**Verification:** Automated: [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts), [activity-state.test.ts](../../src/__tests__/operators/activity-state.test.ts), [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-installations.test.ts](../../src/__tests__/routes/operator-installations.test.ts), [Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Operator focus](../../web-ui/src/__tests__/components/OperatorOverlay.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-099: Installed review, invocation and presentation

**Intent:** People review and start eligible installations explicitly while retaining invocation authority, uncertainty handling and accessible presentation.

**Applies To:** User

**Acceptance Criteria:**

1. Each installation preserves its own identity, pin and readiness. Disabled, unapproved, stale, unsupported or permission-limited installations cannot launch; sample inventory and Ready state are never fabricated. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC6: does not offer a usable launcher for installation state %j) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8: a stale or denied preview removes the launcher without preparing work) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (requires explicit operator and installation approval, persists restrictions and fences protected admission until re-enabled) -->
2. Top-right Dispatcher and Conductor badges explain the generic operator type, not the installed application’s tasks, without starting work. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC1/2: verified $profile defeats spoofed name $name and preserves real identity) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2/5: help closes on Escape before the dropdown, returns focus, and closes on outside tap without work) -->
3. Manual review reads the selected installation's current preview and displays its approved description, real version, package-declared input fields, effect disclosure and unchanged scheduling. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> Opening, switching segments and cancelling review do not prepare work. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC3: current preview version survives segment switching and cancellation without preparing work) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8: renders repository and numeric inputs only when the package declares them and sends them unchanged) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8/9: uses declared input and package disclosure without injecting the configured repository or touching scheduling) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099: %s restores keyboard focus to the selected installation without preparing a run) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (distinguishes Run once targets and announces effects and scheduling before start) -->
4. Explicit Start one run uses prepare/start once for the selected installation. Browser reviews require the current revision for shared and personal installations, including packages without a repository selector. Bind preparation to that revision and reject stale or foreign selections. <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (REQ-OPERATOR-099: a private manual run cannot use a different owner or changed configuration after review) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099: a changed personal revision stops review before preparation) --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8/9: uses declared input and package disclosure without injecting the configured repository or touching scheduling) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: pending launch disables duplicate submission and navigation that would lose uncertain work) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (acquisition-normalized release exposes authenticated preview and saved scheduling without starting work) --> <!-- @test: src/__tests__/operators/orchestrator.test.ts (a shared installation changed after review cannot prepare a manual run) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (a shared preview without a revision cannot authorize a manual run) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099: empty declared input starts a shared run at the reviewed revision without a repository selector) --> <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (a shared installation needs a versioned preview before Administration can start a run) -->
5. Compact themed cards pair versions with titles and group actions outside collapsed settings, preserving responsive layout and focus. Central availability and automatic activation stay in Administration. Only approved, enabled, unrestricted copies use the success color. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-enable-switch --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown.operator-activity-panel --> <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-run-search:focus-within --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC5: Configure is collapsed and independent of Run once; opening either disclosure starts no work) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2/5 /209 AC4: installed cards expose configuration and manual invocation, never availability or workspace plumbing) --> <!-- @manual: Inspect Runs, detail, Installed and manual review on desktop, tablet, narrow and short viewports, including loading, empty, denied, stale, long-content and error states, search alignment, 20%-taller search fields with an inward focus outline and neither side clipped, general focus visibility, diagnostic section separation, adjacent record details, scrolling and unchanged surrounding UI. -->
6. Pending submission prevents duplicate work. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC6: pending %s retains review and prevents another launch or dismissal) -->
7. Before another launch, an uncertain start requires reconciliation with its exact prepared Activity, never an earlier Activity. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: a successful but unknown inspection cannot discard an uncertain start or authorize another launch) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: an uncertain start stays blocked until its exact prepared Activity can be inspected) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC9: failed preparation cannot borrow an earlier activity to authorize retry) -->

**Constraints:**

- Presentation retains compact monospace hierarchy, active accent and spacing tokens, desktop/tablet trigger anchoring, mobile safe-area padding, unchanged dashboard styling/structure, and unclipped search focus.
- Start capability bytes are never rendered or retained in UI state.
- No mutation is blindly replayed.
- All Constraints of [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace) apply unchanged here. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: Installed search filters only the current page and survives empty matches, pagination and manual-review back navigation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: filters the visible page by operator independently of execution state) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: preserves current-page search and pagination when details return or no rows match) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2/10: retries an unavailable Installed page without losing its five-entry cursor or search) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps management visibility and invocation independent for %s) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (does not turn platform-admin management visibility into an invocation grant) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (rejects unknown, foreign and newly revoked installation cursors without leaking hidden records) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps original remaining installation identities reachable when another installation arrives between pages) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards), [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace), [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-033](#req-operator-033-activity-surface-resilience), [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation), [REQ-OPERATOR-042](#req-operator-042-activity-overview-sizing-follows-working-state), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results), [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation)

**Verification:** Automated: [Chromium Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Manual admission](../../src/__tests__/operators/orchestrator.test.ts), [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-installations.test.ts](../../src/__tests__/routes/operator-installations.test.ts), [Owner controls](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [Administration review](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-244: Saved repository review

**Intent:** People can verify the saved work repository before a manual run without entering the same target twice.

**Applies To:** User

**Acceptance Criteria:**

1. Read the single work repository only from the verified manifest selector and current saved configuration. Never disclose unrelated settings or infer the target from package source, URL or drafts. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/application-configuration.ts::applicationWriteRepositories --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (preview exposes only the current manifest-selected target) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (a missing saved target cannot fall back to a package default or another setting) -->
2. Bind review to the installation revision. An unavailable target cannot become a one-run override. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (a missing saved target cannot fall back to a package default or another setting) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (Administration uses the invocation preview for the saved target, not a blank optional duplicate or URL override) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (a missing preview target cannot fall back to a list value or a one-time override) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (stale shared repository reviews cannot prepare a run) -->
3. In Run once and Administration review, display the saved repository once instead of a duplicate optional string input matching the declared selector. Omit that duplicate from preparation; retain required and unrelated declared inputs unchanged. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::ManualRun --> <!-- @impl: web-ui/src/components/OperatorInvocationFields.tsx::OperatorInvocationFields --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (%s review shows the fresh selected target once, retaining unrelated input and omitting the optional duplicate from preparation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC8: renders repository and numeric inputs only when the package declares them and sends them unchanged) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (Administration uses the invocation preview for the saved target, not a blank optional duplicate or URL override) -->

**Constraints:** A displayed repository is not an additional invocation grant.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation), [REQ-OPERATOR-099](#req-operator-099-installed-review-invocation-and-presentation)

**Verification:** Automated: [personal-installation-lifecycle.test.ts](../../src/__tests__/operators/personal-installation-lifecycle.test.ts), [operator-configured-runs.test.tsx](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx)

**Status:** Implemented

---

<a id="req-operator-210-owner-authorized-application-state-recovery"></a>

### REQ-OPERATOR-210: Authorized application coordination recovery

**Intent:** An authorized manager can recover failed shared application coordination without deleting original execution evidence or granting new execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. Approved packages may declare bounded recovery labels, descriptions and an application key prefix; packages without that declaration gain no recovery control. <!-- @impl: scripts/operator-package/compiler.mjs::applicationMetadata --> <!-- @impl: src/operators/distribution.ts::parseOperatorManifest --> <!-- @test: src/__tests__/operators/operator-package-compiler.test.ts (REQ-OPERATOR-210: preserves optional package-owned recovery metadata through compilation and acquisition) -->
2. Recovery preview requires current management authority and matching application/work-repository scope, classifies functional proof gaps independently of the previous actor, and exposes nonprivate coordination without prior private payloads. <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @test: src/__tests__/operators/application-recovery.test.ts (%s overlay is classified without foreign bytes) --> <!-- @test: src/__tests__/routes/operator-management-recovery.test.ts (denies %s before recovery) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (uses package labels for opaque conflicts without disclosing foreign payloads) -->
3. Scoped recovery requires matching original admission, unchanged versions, closed original authority and complete accounted no-write evidence, from the current application namespace. The caller need not be the original actor; absent optional SDK receipts or diagnostic bindings cannot invalidate qualifying proof. <!-- @test: src/__tests__/operators/application-execution.test.ts (management recovery uses the selected delivery while unrelated parent work is running, noWrites=%s) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (different requester obtains %s proof without access to private execution or archives) --> <!-- @impl: src/operators/activity.ts::readRecoveryFacts --> <!-- @test: src/__tests__/operators/application-execution.test.ts (classifies %s without SDK receipt, mutation or new execution) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-210 AC3: logging=%s diagnostic binding=%s recovers the retained 42-operation failure without terminal SDK receipt or history mutation) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s cannot reset) -->
4. Recovery releases only selected safe claims as versioned vacancies for authorized fresh claimants, regardless of the previous actor. It preserves original execution/effect evidence and distinct requester/original provenance, never representing abandonment as SDK success or settlement. <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (shared null reset exposes vacancy to a fresh same-human Activity) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (an authorized different manager releases shared coordination without A login and records both provenances) --> <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (resets a disabled approved installation, preserves origin/settings/ledger and replays without rewriting) --> <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (exposes only a non-null versioned vacancy to B, then supports B claim assertion and result CAS without changing retained history) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (does not treat an ordinary package-written reset marker as a Root-authorized vacancy) -->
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
2. Scheduling changes use the existing authorized, revision-checked management flow and preserve unrelated policy/configuration; unsupported or non-managed scheduling is explanatory, not a fake toggle. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::Scheduling --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: explicitly saves supported scheduling with the current revision and unrelated configuration/policy preserved) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: lets a manager edit supported scheduling while the installation remains disabled) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: treats a stale scheduling save as unconfirmed and does not silently enable or replay it) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2: a changed revision at management read preserves configuration and never submits a scheduling save) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (rejects the retired Gateway selection without changing either policy, configuration, revision or enablement) -->
3. Saving configuration never silently enables a disabled installation. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-209 AC2/3: explicit quantity and unit Save preserves policy and unrelated configuration and disables) --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::Scheduling --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: explicitly saves supported scheduling with the current revision and unrelated configuration/policy preserved) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: lets a manager edit supported scheduling while the installation remains disabled) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC7: treats a stale scheduling save as unconfirmed and does not silently enable or replay it) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099 AC2: a changed revision at management read preserves configuration and never submits a scheduling save) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (rejects the retired Gateway selection without changing either policy, configuration, revision or enablement) --> Enablement separately checks the caller’s configured default for inference-capable Dispatcher packages under [REQ-OPERATOR-075](#req-operator-075-installation-permission-choices-and-explanation). <!-- @impl: src/routes/operator-management.ts::requireDispatcherSetup --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: enablement checks the invoking owner without inference or a live session) -->
4. Installed and Administration share duration input in hours, minutes or seconds that saves positive whole seconds and rejects out-of-range values. <!-- @impl: web-ui/src/components/OperatorRunSettings.tsx::createRunInterval --> <!-- @impl: web-ui/src/components/OperatorRunSettings.tsx::RunIntervalField --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-209 AC2: %i saved seconds round-trip as %s %s without rounding or implicit Save) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-209 AC2: invalid seconds quantity %j explains validation and cannot Save or Activate) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (REQ-OPERATOR-061: application-owned run settings switching automatic runs back on restores the saved interval rather than resetting it) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (REQ-OPERATOR-061: application-owned run settings reject invalid enabled interval %j without mutation) -->
5. Configure preserves focus on the active control during nested text edits (with the caret at the edit) and on the schedule toggle when it shows or hides the interval. <!-- @impl: web-ui/src/components/OperatorApplicationFields.tsx::OperatorApplicationFields --> <!-- @test: web-ui/src/__tests__/operators/operator-application-fields.test.tsx (REQ-OPERATOR-209 AC5: nested edits preserve focus and caret with scheduling off and on) -->
6. An eligible owner configures the declared interval on their own copy. Saving, publishing, viewing and enabling manual runs never arm the schedule. Report status separately from saved settings, with explicit reauthorization after expiry and refresh after an uncertain acknowledgment. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @impl: web-ui/src/components/OperatorRunSettings.tsx::formatRunInterval --> <!-- @impl: web-ui/src/api/operator-activities.ts::deactivateApplicationRuns --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (expired personal consent requires reauthorization and an uncertain response needs refresh before stopping) -->
7. Borderless Configure groups stack to the available form width, keeping labels, controls and descriptions together. The switch stays inside its track, the interval follows it, and keyboard focus remains visible. <!-- @impl: web-ui/src/components/OperatorApplicationFields.tsx::OperatorApplicationFields --> <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (REQ-OPERATOR-209 AC5/7: keeps package help with the grouped controls as the interval appears and hides) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @manual: Inspect the switch, field width, wrapping and focus at changed text scales. --> <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (keeps package help with the grouped controls as the interval appears and hides) -->

**Notes:** Installed configuration and its qualification boundaries are documented in [Configuration and activation](../../documentation/lanes/operators.md#configuration-and-activation).

**Constraints:**

- Start capability bytes are never rendered or retained in UI state.
- Metadata-driven fields retain separate Save/Activate/Deactivate, accessible scalar controls, unrelated configuration, and the interval while scheduling is OFF; no form framework, policy evaluator, or new scheduler is introduced.
- Save disables new runs pending explicit enablement and invalidates old callbacks.
- No mutation is blindly replayed.
- All Constraints of [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace) apply unchanged here. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: Installed search filters only the current page and survives empty matches, pagination and manual-review back navigation) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: filters the visible page by operator independently of execution state) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2: preserves current-page search and pagination when details return or no rows match) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC2/10: retries an unavailable Installed page without losing its five-entry cursor or search) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps management visibility and invocation independent for %s) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (does not turn platform-admin management visibility into an invocation grant) --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (rejects unknown, foreign and newly revoked installation cursors without leaking hidden records) --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (keeps original remaining installation identities reachable when another installation arrives between pages) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace), [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface), [REQ-OPERATOR-033](#req-operator-033-activity-surface-resilience), [REQ-OPERATOR-040](#req-operator-040-owned-activity-control-presentation), [REQ-OPERATOR-042](#req-operator-042-activity-overview-sizing-follows-working-state), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-057](#req-operator-057-readable-owned-activity-results), [REQ-OPERATOR-058](#req-operator-058-guided-dispatcher-invocation)

**Verification:** Automated: [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [operator-access.test.ts](../../src/__tests__/operators/operator-access.test.ts), [operator-catalog.test.ts](../../src/__tests__/operators/operator-catalog.test.ts), [operator-installations.test.ts](../../src/__tests__/routes/operator-installations.test.ts), [configured activation](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [configuration fields](../../web-ui/src/__tests__/operators/operator-application-fields.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

<a id="req-operator-041-owned-activity-browser-reads"></a>
### REQ-OPERATOR-226: Installed role and activation projection

**Intent:** Users distinguish authorized activation eligibility, saved configuration and observed schedule state.

**Applies To:** User

**Acceptance Criteria:**

1. Authorized server metadata determines the installed role and prospective schedule eligibility, never names or management permission alone; an approved disabled central installation can remain eligible for explicit Activate without aggregate enablement. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-061 AC1: a disabled approved installation retains advisory eligibility for explicit automatic activation, never implicit scheduling) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (saving the sole enabled configuration permits a fresh explicit enable-and-arm without a workspace) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-209 AC5: projects authorized $profile despite spoofed operator and manifest names) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-209 AC5: automatic activation eligibility is false for %s) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (REQ-OPERATOR-209 AC5/6: rejects %s in the closed Installed wire) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-209 AC5: supported prospective eligibility does not depend on operator or manifest display names) -->
2. My Operators shows the authorized installation’s source, requested permissions, readiness and any capability restriction. <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-086: private installation visibility depends on the owner, never the administrator role) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-226: My Operators shows the private pin and saves only personal settings without running) --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (does not claim disabled or unapproved installations are invocable, and never borrows another release pin) -->
3. Saving validated settings on the owner’s personal copy disables that copy without running it or arming a timer. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @impl: src/operators/registry.ts::configurePersonalInstallation --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-226: My Operators shows the private pin and saves only personal settings without running) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (REQ-OPERATOR-099: My Operators settings are owner-only and mutations never accept identity or grant overrides) -->
4. Configure opens the caller’s exact personal settings even beyond the first inventory page, without activating or enabling work. <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099: Configure reopens the same owner copy with fresh settings and no activation) --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @impl: web-ui/src/api/operator-management.ts::listOperatorInstallations --> <!-- @test: src/__tests__/operators/operator-access.test.ts (filters Catalog links and pages before counts and binds explicit version changes to the owner) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (reviews permissions by keyboard and activates once into the owner’s settings without running) -->
5. Only the owner can switch a personal copy on or off. Enabling checks required connections without launching work. Blocked copies can still be switched off. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-226 AC2/7: an owner can turn off but not enable a blocked copy (%j)) --> <!-- @impl: src/routes/operator-activities.ts::personalSelection --> <!-- @impl: src/routes/operator-activities.ts::verifyPersonalSetup --> <!-- @impl: src/operators/dispatcher-setup.ts::checkDispatcherSetup --> <!-- @impl: src/operators/dispatcher-setup.ts::inspectDispatcherDefault --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (REQ-OPERATOR-099: My Operators settings are owner-only and mutations never accept identity or grant overrides) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-099: explicit owner enable toggle changes only the selected installation from %s) --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings -->
6. My Operators pairs the personal enablement switch with the observed schedule status. Neither saved settings nor enabling a copy confirms a schedule. <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-226 AC5/6: editing a disabled copy cannot enable it or authorize an unconfirmed schedule) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) --> <!-- @impl: src/operators/application-schedule.ts::applicationScheduleStatus --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (expired personal consent requires reauthorization and an uncertain response needs refresh before stopping) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (keeps the earliest surviving owner timer and distinguishes missing alarm from active consent) -->
7. Disabling either personal origin fences future manual and automatic starts without saving drafts or requiring compiler approval. Explain in-flight effects and retain settings. Separate owner re-enablement never restores schedule consent. Block further action on that copy after uncertain replies until readback. <!-- @impl: src/operators/registry.ts::changePersonalInstallation --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (losing compiler approval cannot strand an enabled owner copy or allow re-enabling it) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (disables the selected active %s copy even with Configure open; no save or reactivation) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (requires readback after a %s disable acknowledgement before another action on this copy) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (reports unsaved copy edits to the overlay until reverted or discarded) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (discarding shared settings or an import clears the overlay draft signal) -->

**Constraints:**

- Start capability bytes are never rendered or retained in UI state; no mutation is blindly replayed.
- Activation stays explicit and accessible, distinct from saving configuration; the Installed constraints in [REQ-OPERATOR-086](#req-operator-086-dropdown-runs-and-installed-workspace) continue to apply.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards), [REQ-OPERATOR-216](#req-operator-216-explicit-application-schedule-activation), [REQ-OPERATOR-240](#req-operator-240-personal-schedule-consent), [REQ-OPERATOR-235](#req-operator-235-personal-catalog-activation)

**Verification:** Automated: [Installed roles](../../src/__tests__/routes/operator-installations.test.ts), [Installed responses](../../web-ui/src/__tests__/api/operator-activities.test.ts), [Owner settings](../../src/__tests__/routes/operator-onboarding.test.ts), [Catalog versions](../../src/__tests__/operators/operator-access.test.ts), [My Operators](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Schedule status](../../src/__tests__/operators/application-schedule.test.ts), [Configured activation](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [Personal lifecycle](../../src/__tests__/operators/personal-installation-lifecycle.test.ts), [Chromium Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-OPERATOR-243: Personal copy identity and removal

**Intent:** Owners can distinguish their private and Catalog copies and remove only the intended installation.

**Applies To:** User

**Acceptance Criteria:**

1. GitHub and local imports accept an optional trimmed private copy name of 1–256 characters without control characters. Reject duplicate names. <!-- @impl: src/operators/registry.ts::installPrivatePackage --> <!-- @impl: web-ui/src/components/OperatorImport.tsx::OperatorImport --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (private names are owner-local labels, never a package identity or a duplicate-import bypass) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (invalid upload labels and a conflicting rename leave both private pins untouched) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (names a private %s import in the installation request without a follow-up mutation) -->
2. Owners can rename private copies independently of settings. Reject stale or duplicate names. Search and run review use the label without changing package or build identity, configuration audit, activation, consent or in-flight work. <!-- @impl: src/operators/registry.ts::changePersonalInstallation --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (private names are owner-local labels, never a package identity or a duplicate-import bypass) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (a name-only change preserves the active pin, consent deadline, configuration audit and outstanding work) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (invalid upload labels and a conflicting rename leave both private pins untouched) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (renaming in Configure is independent of unsaved settings and schedule consent) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (name and removal need owner, CSRF, exact revision and label, and explicit removal confirmation) -->
3. While a private name edit is pending, block settings submission and prompt the owner to save or revert the name. Saving the name preserves unsaved configuration even when the new label no longer matches the search. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (renaming in Configure is independent of unsaved settings and schedule consent when filtering by %s) -->
4. Catalog links, activation and version changes identify the Catalog copy, never a private import with a matching name or source. <!-- @impl: src/operators/registry.ts::catalogPin --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorCatalog.tsx::OperatorCatalog --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (requires permission change review and reconciles stale upgrades without retrying) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (a release link opens the Catalog installation, not an identically named private draft) -->
5. Only eligible private drafts and requested changes offer submission. Pending and approved builds show Catalog status instead, including after reimport; Catalog and shared installations never confer creator status or submission rights, even for the same human. <!-- @impl: src/operators/registry.ts::creatorSubmission --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (a creator who also activates the published release gets review status only on the private original) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (a pending review follows the immutable build through removal and cannot be submitted twice) --> <!-- @test: src/__tests__/operators/github-release-source.test.ts (reimporting a named GitHub follow-up keeps its existing review) --> <!-- @impl: web-ui/src/components/OperatorSubmission.tsx::OperatorSubmission --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (only an eligible private draft offers a first submission, never a Catalog copy or an existing review) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (a release link opens the Catalog installation, not an identically named private draft) -->
6. Only the current owner with Use may confirm removal of the exact private or Catalog copy by ID, revision and displayed name. Explain the source, version and effects first. Refuse missing or unresolved admission outcomes. <!-- @impl: src/operators/registry.ts::changePersonalInstallation --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::RemoveInstallation --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (admission without an owner summary prevents removal even while the schedule is active) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (name and removal need owner, CSRF, exact revision and label, and explicit removal confirmation) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (requires confirmation for the named %s copy, supports Cancel, and removes only that copy) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (keeps removal fenced until refresh on %s and never automatically repeats it) --> <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (focuses Cancel and describes the exact scope of each removal before confirmation) -->
7. Retire only that pin, settings access and schedule. Preserve history, immutable reviews, publications and other copies. Reinstall disabled with a fresh ID and empty settings. <!-- @impl: src/operators/registry.ts::changePersonalInstallation --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (confirmed %s removal retires only its timer and pin, preserving publication, the other copies and audit) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (unresolved work blocks removal even after disable; reimport cannot inherit private state) -->

**Constraints:** Neither the package name nor the repository identifies a copy.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-233](#req-operator-233-private-package-installation-and-correction), [REQ-OPERATOR-235](#req-operator-235-personal-catalog-activation), [REQ-OPERATOR-236](#req-operator-236-private-creator-submission)

**Verification:** Automated: [personal-installation-lifecycle.test.ts](../../src/__tests__/operators/personal-installation-lifecycle.test.ts), [operator-configured-runs.test.tsx](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [OperatorDropdown.test.tsx](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [github-release-source.test.ts](../../src/__tests__/operators/github-release-source.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-249: Shared installation dismissal

**Intent:** Viewers can remove shared entries from My Operators without deleting a shared configuration or another person’s copy.

**Applies To:** User

**Acceptance Criteria:**

1. Each My Operators card offers a labeled Remove action beside the available Configure and Run once actions, without opening settings, even when automatically added, disabled or incompatible. An effective Persistent assignment replaces removal with an explanation. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (removes a shared %s entry from My Operators without deleting the shared configuration) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (a required shared assignment explains the restriction without locking a personal copy) -->
2. Before confirmation, explain that removing a shared entry changes only the viewer’s list, leaving shared schedules, access and history intact. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::RemoveInstallation --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (removes a shared %s entry from My Operators without deleting the shared configuration) --> <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (focuses Cancel and describes the exact scope of each removal before confirmation) -->
3. Accept dismissal only from an authorized, authenticated viewer confirming the exact shared installation ID, name and revision. Reject personal targets, unconfirmed requests and stale actions, including attempts to dismiss a now-required assignment. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/registry.ts::dismissSharedInstallation --> <!-- @test: src/__tests__/routes/operator-installations.test.ts (removing shared rows requires CSRF and explicit confirmation even for a manager without Use) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (shared removal persists for one viewer before pagination and never mutates the installation) --> <!-- @test: src/__tests__/operators/operator-access.test.ts (Persistent is administrator-only, follows current runners and fences stale removal) -->
4. A confirmed dismissal hides the shared entry across reloads and pages only for that viewer, never from administration or another viewer’s list. <!-- @impl: src/operators/registry.ts::dismissSharedInstallation --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (shared removal persists for one viewer before pagination and never mutates the installation) -->

**Constraints:** Removing a shared entry is a personal list preference, not an administrative mutation.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-243](#req-operator-243-personal-copy-identity-and-removal), [REQ-OPERATOR-250](#req-operator-250-persistent-shared-assignments)

**Verification:** Automated: [Shared removal](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx), [Viewer isolation](../../src/__tests__/operators/registry-application-recovery.test.ts), [Confirmation](../../src/__tests__/routes/operator-installations.test.ts), [Required assignments](../../src/__tests__/operators/operator-access.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-250: Persistent shared assignments

**Intent:** Administrators can require an active shared configuration to appear in My Operators for its assigned runners.

**Applies To:** Admin

**Acceptance Criteria:**

1. Only a reverified administrator can change **Persistent**, off by default, for one shared configuration and its assigned runners. Reject stale changes. <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::setSharedPersistence --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: src/__tests__/operators/operator-access.test.ts (Persistent is administrator-only, follows current runners and fences stale removal) --> <!-- @test: web-ui/src/__tests__/operators/operator-management-redesign.test.tsx (an administrator can require one assignment without activating or scheduling it) -->
2. While the configuration is enabled, a Persistent assignment overrides prior dismissals and prevents removal only for eligible runners identified by current user or issuer-bound group grants, never for management-only viewers or personal copies. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @impl: src/operators/registry.ts::dismissSharedInstallation --> <!-- @test: src/__tests__/operators/operator-access.test.ts (Persistent is administrator-only, follows current runners and fences stale removal) -->

**Constraints:** Changing Persistent never activates work, changes consent or schedules, or publishes a version.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-043](#req-operator-043-catalog-and-installations), [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation)

**Verification:** Automated: [Assignment authority](../../src/__tests__/operators/operator-access.test.ts), [Persistent control](../../web-ui/src/__tests__/operators/operator-management-redesign.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-238: Owner delegation to a coding session

**Intent:** An eligible owner can delegate private implementation in the current coding conversation without granting general workspace authority.

**Applies To:** User

**Acceptance Criteria:**

1. Show request scope and the read-only active Vibe or Code conversation, including the focused MultiView pane, without selectors. Deliver Create with Codeflare requests there like direct requests, confirming only one matching new saved user entry. <!-- @impl: web-ui/src/components/OperatorCreate.tsx::activeChat --> <!-- @test: web-ui/src/__tests__/components/OperatorCreate.test.tsx (delivers and cancels only in the active conversation) --> <!-- @impl: web-ui/src/components/OperatorCreate.tsx::OperatorCreate --> <!-- @impl: web-ui/src/lib/operator-creation.ts::directOperatorRequest --> <!-- @impl: web-ui/src/api/operator-creation.ts::createPrivateOperator --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-226: Create with Codeflare needs a current Pi session and stays separate from importing) --> <!-- @test: host/__tests__/operator-authoring.test.js (REQ-OPERATOR-226: Code and Vibe agree with the native agent on the submitted request and its ceiling) --> <!-- @test: web-ui/src/__tests__/api/operator-creation.test.ts (REQ-OPERATOR-226: sends only a bound Pi command to the selected %s writer) --> <!-- @impl: src/operators/registry.ts::advanceAgentDelivery --> <!-- @impl: src/operators/registry.ts::agentDelivery --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: preseed/agents/pi/extensions/operator-lifecycle.ts::registerOperatorLifecycle --> <!-- @test: host/__tests__/terminal-agent-events.test.js (a real writer process exiting fences input even while the primary PTY survives) --> <!-- @test: host/__tests__/operator-chat-delivery.test.js (saves the exact request before acknowledgement and replies in that same chat) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (acknowledges only one new saved user entry) --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (reconciles a delegated build, interrupted test and corrected pin) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (only the current owner can read a matching delivery receipt without issuing work) --> <!-- @test: web-ui/src/__tests__/api/operator-creation.test.ts (transport alone never confirms a saved user turn) -->
2. Delegate only a matching first-party user request, never drafts, shell commands, questions or source-only requests. Empty-result reporting differs from ambiguous or conditional lifecycle instructions, which never authorize automatic installation or testing. <!-- @impl: web-ui/src/lib/operator-creation.ts::privateRequestLine --> <!-- @test: web-ui/src/__tests__/operators/operator-creation.test.ts (REQ-OPERATOR-238: neither writer upgrades limiting or ambiguous wording into authority to test) --> <!-- @test: web-ui/src/__tests__/operators/operator-creation.test.ts (REQ-OPERATOR-238: both writers and the panel distinguish an empty data condition from a test restriction) --> <!-- @impl: preseed/agents/pi/extensions/operator-lifecycle.ts::registerOperatorLifecycle --> <!-- @impl: web-ui/src/lib/operator-creation.ts::directOperatorRequest --> <!-- @test: web-ui/src/__tests__/operators/operator-creation.test.ts (limits direct requests to explicit personal creation and exact resources, not arbitrary package text) --> <!-- @test: web-ui/src/__tests__/operators/operator-creation.test.ts (accepts a submitted plain Code request but discards shell commands, edited input, aborted lines and non-request pastes) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (REQ-OPERATOR-226: Code handoff never submits a draft or injects shell text and detaches on shutdown) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (REQ-OPERATOR-226: the browser handoff sends only the matching original business request to the selected Pi conversation) --> <!-- @impl: web-ui/src/lib/operator-creation.ts::bindOperatorSend --> <!-- @test: web-ui/src/__tests__/api/operator-creation.test.ts (REQ-OPERATOR-238: each real send carries its own submission, never an edited draft or a source-only restriction) -->
3. Only the authenticated owner may delegate in a running ordinary Pi session, binding request, permitted steps, destinations, original expiry, owner, session and generation. An explicit GitHub package source authorizes verification, not runtime access, writes or publication. <!-- @impl: web-ui/src/lib/operator-creation.ts::operatorScope --> <!-- @impl: src/operators/agent-request.ts::requestGrant --> <!-- @test: host/__tests__/operator-authoring.test.js (separates the user-selected GitHub package from runtime access) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (GitHub creation needs an explicit source when local builds are disabled) --> <!-- @test: src/__tests__/operators/agent-journey.test.ts (executes and repairs only a confirmed private failure) --> <!-- @impl: src/operators/agent-lifecycle.ts::grantOperatorRequest --> <!-- @test: src/__tests__/operators/review-enrollment-preflight.test.ts (REQ-OPERATOR-045: private lifecycle refuses workspace self-grants, missing request binding and forged authority) --> <!-- @test: src/__tests__/routes/operator-onboarding.test.ts (REQ-OPERATOR-045: a workspace cannot mint an onboarding request, forge identity, delegate administration or bypass CSRF) --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) -->
4. Each delegated private effect requires the current identity, Use, Create private, applicable invocation rights and current policy; each mutation targets the authorized revision and package digests. <!-- @impl: src/operators/agent-lifecycle.ts::current --> <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (REQ-OPERATOR-226: reject changed local bytes, reconcile the exact installed digests and revoke on Escape between calls) -->
5. Confirmed supersession, cancellation, expiry, a changed session or narrower instructions invalidate prior authority. Bind identical prompts separately in submission order, even before issuance or first status; unverified replacements cannot displace pending requests. <!-- @impl: preseed/agents/pi/extensions/operator-lifecycle.ts::registerOperatorLifecycle --> <!-- @impl: src/operators/agent-lifecycle.ts::current --> <!-- @impl: web-ui/src/api/operator-creation.ts::createPrivateOperator --> <!-- @test: web-ui/src/__tests__/api/operator-creation.test.ts (REQ-OPERATOR-226: a changed writer revokes the exact request without submitting or replaying it) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (REQ-OPERATOR-226: reject changed local bytes, reconcile the exact installed digests and revoke on Escape between calls) --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (input scopes one private request and reconciles lost starts) --> <!-- @impl: src/operators/registry.ts::advanceAgentOrder --> <!-- @impl: src/operators/registry.ts::abortAgentSubmission --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (revokes before the first status response, even for repeated text) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (cannot replay a superseded panel lookup or revoke its successor) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (rejects replay during and after a lost panel cancellation but accepts a fresh request) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (preserves pending delivery until verified supersession or stop) -->
6. Delegated enablement checks the same current owner connections, destinations, ceilings and inference defaults as manual enablement. A fetch-only build needs no inference grant; reject packages that require unavailable inference. <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @impl: src/operators/dispatcher-setup.ts::checkDispatcherSetup --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: onboarding separately verifies the configured repository grant: %s) --> <!-- @test: src/__tests__/routes/operator-management-inference.test.ts (REQ-OPERATOR-075: enablement checks the invoking owner without inference or a live session) -->
7. Reconcile uncertain delivery and lost mutations against the original request without rerouting or replay, including after reload. Keep the draft with recovery and cancellation guidance for busy, unavailable or changed chats and unconfirmed sends. <!-- @impl: preseed/agents/pi/extensions/operator-lifecycle.ts::registerOperatorLifecycle --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (REQ-OPERATOR-226: reject changed local bytes, reconcile the exact installed digests and revoke on Escape between calls) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (input scopes one private request and reconciles lost starts) --> <!-- @impl: web-ui/src/components/OperatorCreate.tsx::OperatorCreate --> <!-- @impl: web-ui/src/api/operator-creation.ts::createPrivateOperator --> <!-- @test: web-ui/src/__tests__/components/OperatorCreate.test.tsx (changing focused panes during a send retains the draft and never redirects or replays it) --> <!-- @test: web-ui/src/__tests__/components/OperatorOverlay.test.tsx (preserves a pending Create draft across breakpoints and keyboard resizes after failure) --> <!-- @test: web-ui/src/__tests__/api/operator-creation.test.ts (rejects replacement of the native conversation within one generation) --> <!-- @test: web-ui/src/__tests__/api/operator-creation.test.ts (cancel during acknowledgement revokes the exact request, never sends again) --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (declines only the unready handoff and preserves a pending request) -->

**Constraints:**

- Neither the workspace, model nor package text can grant or expand authority.
- Keep Create with Codeflare separate from imports in My Operators, without a session picker, repeated mode labels or background fallback.
- Preserve the original prompt verbatim in the intended conversation and show the reply there.
- Command and terminal acknowledgements are not delivery; delivery proves no lifecycle progress and activation promises no test.
- Installed settings, history and independently authorized manual and scheduled runs do not require an open chat or a particular mode.
- Browser credentials, shared controls, scheduling and publication remain unavailable to the delegated agent. A proposal conveys no authority. Only the authenticated first-party browser can approve and execute a proposed change, under the same checks as a manual action.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-070](#req-operator-070-installation-configuration-retention), [REQ-OPERATOR-075](#req-operator-075-dispatcher-inference-setup-and-permissions)

**Verification:** Automated: [Active chat](../../web-ui/src/__tests__/components/OperatorCreate.test.tsx), [Saved Pi conversations](../../host/__tests__/operator-chat-delivery.test.js), [Pi request](../../preseed/agents/pi/test/operator-lifecycle.test.mjs), [Direct requests](../../web-ui/src/__tests__/operators/operator-creation.test.ts), [Session handoff](../../web-ui/src/__tests__/api/operator-creation.test.ts), [Creation panel](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Request scope](../../host/__tests__/operator-authoring.test.js), [Workspace boundary](../../src/__tests__/operators/review-enrollment-preflight.test.ts), [Onboarding authority](../../src/__tests__/routes/operator-onboarding.test.ts), [Access and onboarding in both Pi surfaces](../../src/__tests__/operators/agent-journey.test.ts), [Delegated lifecycle](../../src/__tests__/operators/agent-lifecycle.test.ts), [Setup checks](../../src/__tests__/routes/operator-management-inference.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-245: Browser approval of Operator proposals

**Intent:** People can manage existing Operators or administer the Catalog through chat while retaining control of each action.

**Applies To:** User

**Acceptance Criteria:**

1. In Vibe and Code, distinguish requests for existing Operators and Catalog administration from private creation. Bind proposals and answers to that original submission through questionnaire decisions, never to a later conversation. Limit access by owner, session, generation, expiry and cancellation. <!-- @impl: web-ui/src/lib/operator-creation.ts::operatorManagementRequest --> <!-- @impl: preseed/agents/pi/extensions/operator-lifecycle.ts::registerOperatorLifecycle --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (reviewed proposals) --> <!-- @test: web-ui/src/__tests__/api/operator-proposals.test.ts (existing Operators) -->
2. Allow proposal exchange for an authenticated owner with Operator use, shared management or platform administrator access. Managers and administrators need no Use grant to exchange proposals. Transport confers no private creation, management or invocation rights. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/agent-proposals.ts::browserProposal --> <!-- @test: src/__tests__/operators/agent-proposals.test.ts (permits a %s without Use to exchange but grants no other rights) --> <!-- @test: src/__tests__/operators/agent-proposals.test.ts (refuses a browser with no Operator access) --> <!-- @test: src/__tests__/operators/agent-proposals.test.ts (scopes every operation to a verified browser and the exact ordinary workspace) -->
3. Resolve exact eligible releases and copies, guide setup and inspect saved results. Keep import, configuration, activation, recurring operation, manual runs, removal and submission separate. Reconcile uncertain outcomes against the original request or Activity without replay. <!-- @impl: web-ui/src/api/operator-personal-proposals.ts::personalProposal --> <!-- @test: web-ui/src/__tests__/api/operator-proposals.test.ts (personal actions) -->
4. Guide authorized administration with verified sources, versions, access, shared settings, approvals and explicit Catalog audience. Individual setup stages without new access. Describe each audience’s effect before selection, with neither option preselected. <!-- @impl: web-ui/src/api/operator-admin-proposals.ts::adminProposal --> <!-- @test: web-ui/src/__tests__/api/operator-admin-proposals.test.ts (requires an explicit audience choice, leaves existing audiences intact for Individual, and binds publication and withdrawal) --> <!-- @test: web-ui/src/__tests__/api/operator-admin-proposals.test.ts (rejects duplicate or mismatched targets, stale revisions, missing authority and shared edits on submitted definitions) --> <!-- @impl: web-ui/src/components/OperatorProposalReview.tsx::reviewOperatorProposal --> <!-- @test: web-ui/src/__tests__/api/operator-proposals.test.ts (shows both Catalog audiences without preselecting one and never accepts a synthetic confirmation) -->
5. Allow only closed commands. Each material change requires fresh approval in the original browser, current action-specific permissions and the reviewed revision. Never transfer credentials, approve by timeout or broaden permissions on cancellation. <!-- @impl: web-ui/src/components/OperatorProposalReview.tsx::reviewOperatorProposal --> <!-- @test: web-ui/src/__tests__/api/operator-proposals.test.ts (browser review) --> <!-- @impl: web-ui/src/api/operator-personal-proposals.ts::personalProposal --> <!-- @test: web-ui/src/__tests__/api/operator-admin-proposals.test.ts (honors decline, checks abort before reads, between calls and after confirmation, and never retries or exposes errors) --> <!-- @test: web-ui/src/__tests__/api/operator-proposals.test.ts (binds a shared run without a repository selector to the revision approved before a concurrent change) --> <!-- @test: web-ui/src/__tests__/api/operator-proposals.test.ts (rejects a shared run before approval when the preview revision is %s) -->
6. Visually distinguish destructive confirmations from ordinary approvals. <!-- @impl: web-ui/src/components/OperatorProposalReview.tsx::reviewOperatorProposal --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyOperatorLayouts) -->

**Constraints:** Only the authenticated first-party browser executes approved actions, under the same checks as manual actions.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-045](#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-099](#req-operator-099-installed-review-invocation-and-presentation), [REQ-OPERATOR-238](#req-operator-238-owner-delegation-to-a-coding-session)

**Verification:** Automated: [Chromium Operator layouts](../../scripts/ci/smoke-pi-web-system-rows.mjs), [operator-lifecycle.test.mjs](../../preseed/agents/pi/test/operator-lifecycle.test.mjs), [operator-proposals.test.ts](../../web-ui/src/__tests__/api/operator-proposals.test.ts), [agent-proposals.test.ts](../../src/__tests__/operators/agent-proposals.test.ts), [operator-admin-proposals.test.ts](../../web-ui/src/__tests__/api/operator-admin-proposals.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-241: Delegated test reconciliation

**Intent:** Owners can inspect the real test of their private build without duplicating an uncertain run or mistaking a reservation for success.

**Applies To:** User

**Acceptance Criteria:**

1. Each authorized build reserves one Activity before preparation; an interrupted start reconciles against that exact Activity and cannot authorize a second start. <!-- @impl: src/operators/registry.ts::reserveAgentTest --> <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @impl: preseed/agents/pi/extensions/operator-lifecycle.ts::registerOperatorLifecycle --> <!-- @test: preseed/agents/pi/test/operator-lifecycle.test.mjs (input scopes one private request and reconciles lost starts) -->
2. Every protected test operation requires a current request and authorized destination, failing closed on cancellation or revocation. <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-075: delegated tests recheck destination and cancellation at source dispatch (onboarding=%s)) --> <!-- @impl: src/operators/registry.ts::agentTestScope -->
3. Only the matching owned Activity supplies test status, result and safe diagnostics, never an unrelated run, raw records, start capabilities or a reservation alone. <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @test: src/__tests__/operators/agent-journey.test.ts (executes and repairs only a confirmed private failure) --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) -->
4. My Operators offers on-demand test inspection only for the owner’s matching current private copy, revision, accepted build and live request, opening the exact run without starting work. <!-- @test: src/__tests__/routes/operator-installations.test.ts (REQ-OPERATOR-086: private installation visibility depends on the owner, never the administrator role) --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PrivateTest --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-226: inspects the bound private test and opens its exact run without starting work) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (REQ-OPERATOR-226: a different test result cannot attest to the current private copy) -->
5. Unconfirmed execution, unresolved operations or completed external writes block correction and retesting, preserving the original pin and Activity. <!-- @impl: src/operators/activity.ts::agentTestRepairable --> <!-- @impl: src/operators/registry.ts::installPrivatePackage --> <!-- @impl: src/operators/agent-lifecycle.ts::handleAgentLifecycle --> <!-- @test: src/__tests__/operators/agent-lifecycle.test.ts (REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)) --> <!-- @test: src/__tests__/operators/agent-repair.test.ts (REQ-OPERATOR-241 AC5: refuses repair with an unresolved read) --> <!-- @test: src/__tests__/operators/agent-repair.test.ts (REQ-OPERATOR-241 AC5: refuses repair after a completed external write) --> <!-- @test: src/__tests__/operators/agent-repair.test.ts (REQ-OPERATOR-241 AC5: refuses repair when a verified failed assessment requires attention) --> <!-- @test: src/__tests__/operators/agent-repair.test.ts (REQ-OPERATOR-241 AC5: refuses repair for running, unknown and completed tests) -->
6. A terminal output-schema mismatch fails a currently authorized delegated test without exposing invalid data only when all operations are accounted for, with no external writes, outstanding attention or prior functional failure. Otherwise, including interruption, the outcome remains unknown. <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: src/operators/distribution.ts::matchesDispatcherData --> <!-- @test: src/__tests__/operators/agent-journey.test.ts (executes and repairs only a confirmed private failure) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (checks earlier deliveries before classifying a delegated schema failure) -->

**Constraints:** Only a confirmed safe failure permits [correction](#req-operator-233-private-package-installation-and-correction) within the same request.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-238](#req-operator-238-owner-delegation-to-a-coding-session), [REQ-OPERATOR-233](#req-operator-233-private-package-installation-and-correction), [REQ-OPERATOR-099](#req-operator-099-installed-review-invocation-and-presentation)

**Verification:** Automated: [Delegated lifecycle](../../src/__tests__/operators/agent-lifecycle.test.ts), [Executed failure, interruption and retest](../../src/__tests__/operators/agent-journey.test.ts), [Earlier writes](../../src/__tests__/operators/application-execution.test.ts), [Lost starts](../../preseed/agents/pi/test/operator-lifecycle.test.mjs), [Protected effects](../../src/__tests__/operators/dispatcher-source-identity.test.ts), [Test visibility](../../src/__tests__/routes/operator-installations.test.ts), [Test inspection](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Activity repair gate](../../src/__tests__/operators/agent-repair.test.ts)

**Status:** Implemented

---

<a id="req-operator-041-retired-protected-write-receipt-reads"></a>
### REQ-OPERATOR-227: Owned activity detail and result reads

**Intent:** Owners can inspect the original Activity and result without waking work.

**Applies To:** User

**Acceptance Criteria:**

1. Authenticated activity-detail requests expose only account-owned activities. <!-- @impl: src/routes/operator-activities.ts::owned --> <!-- @impl: src/operators/browser-activity.ts::browserDetail --> <!-- @impl: src/operators/registry.ts::listOwnedActivities --> <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation) -->
2. Authenticated result requests expose only account-owned activities, including the in-app result read. <!-- @impl: src/routes/operator-activities.ts::owned --> <!-- @impl: src/operators/browser-activity.ts::browserDetail --> <!-- @impl: web-ui/src/api/operator-activities.ts::getOperatorActivity --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-041: browser result stays owner-scoped even when another account knows the ID) --> <!-- @test: web-ui/src/__tests__/api/operator-activities.test.ts (reads owned result through the authenticated non-consuming GET) -->
3. Activity GETs cannot admit or resume work, renew authority, replay effects or invoke explicit collection. <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @test: src/__tests__/operators/application-execution.test.ts (cold continuation after %s never replaces the intent or reuses the child) --> <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (preserves the original grant and retires the previous step across a lost read (delegated=%s)) -->
4. Cold reads use local result and checkpoint data, never an SDK lookup or retired write reconstruction. <!-- @impl: src/operators/activity.ts::getBrowserDetail --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) -->
5. Refreshing the owner index cannot regress concurrent collection, cancellation or completion. <!-- @impl: src/operators/activity.ts::publishBrowserSummary --> <!-- @test: src/__tests__/operators/activity-state.test.ts (REQ-OPERATOR-085: delayed %s cannot regress concurrent %s) -->

**Notes:** Ordinary read and recovery behavior is documented in [Operator activities](../../documentation/lanes/api-reference.md#operator-activities).

**Constraints:**

- Data routes are owner-scoped in both supported modes.
- Summary repair stays within the original owner scope.
- Neither diagnostics nor result reads contact Flue.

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

- Mutation routes require Enterprise or onboarding authority.
- Mutation routes are owner-scoped.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-006](#req-operator-006-capability-authenticated-webhook-activity), [REQ-OPERATOR-016](#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [operator-activities.test.ts](../../web-ui/src/__tests__/api/operator-activities.test.ts)

**Status:** Implemented

---

<a id="req-operator-033-activity-surface-resilience"></a>
### REQ-OPERATOR-033: Activity surface resilience

**Intent:** The owned-activity surface remains absent without a verified Operator profile and usable across interaction states.

**Applies To:** User

**Acceptance Criteria:**

1. Unsupported modes render no operator UI. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) -->
2. Unsupported modes issue no operator data request. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) -->
3. Keyboard and focus behavior remains usable. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-027: operator activity header control) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-033 AC3: moves focus into the portalled panel and returns it to the trigger on dismissal) -->
4. Stale, loading and error states remain distinguishable and recoverable. On transient refresh failure the visible Runs page, detail or diagnosis retains its last verified snapshot with its time, not the failed read time. Never reuse that snapshot across selections, ownership or permission changes. <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (keeps the verified %s through pending, offline and 503; only a successful explicit refresh replaces it) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityDiagnostics.test.tsx (removes all retained evidence on a %i history read, including the newly fetched summary) --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-033 AC4: failed manual detail refresh is unavailable until explicit retry) -->
5. The activity surface remains usable on mobile. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @manual: Verify the opened activity surface, controls and scrolling at a mobile viewport; inline-style assertions are not visual acceptance. -->
6. In Operators → My activity, including in Administration, group each owned run with its available target, progress, outcome and controls. Opening detail focuses it without driving execution; returning restores focus to the originating run. <!-- @impl: web-ui/src/components/OperatorManagementActivity.tsx::OperatorManagementActivity --> <!-- @test: web-ui/src/__tests__/operators/operator-management-activity.test.tsx (keeps each owned run with its target, progress and actions, and returns focus from the exact detail) -->

**Constraints:** In My activity, opening the list, refreshing it or viewing run details never drives execution; starting or resuming work requires an explicit action. Visual acceptance does not substitute for owner-scoped API enforcement. [REQ-OPERATOR-217](#req-operator-217-owned-activity-browser-lifetimes) owns snapshot and transport lifetimes.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-027](#req-operator-027-owned-activity-user-surface)

**Verification:** Automated: [OperatorActivityButton.test.tsx](../../web-ui/src/__tests__/components/OperatorActivityButton.test.tsx), [My activity](../../web-ui/src/__tests__/operators/operator-management-activity.test.tsx); Manual: [Operator dropdown visual acceptance](../../documentation/lanes/operators.md#operator-dropdown-visual-acceptance)

**Status:** Implemented

---

### REQ-OPERATOR-217: Owned activity browser lifetimes

**Intent:** The browser retains operator snapshots only within the authenticated owner's lifetime and refreshes them on explicitly defined events.

**Applies To:** User

**Acceptance Criteria:**

1. On successful resume as a different owner, retire the old shell and its list/detail/diagnostic lifetimes, stop polling/transports, and request a fresh `/app/` before exposing the new owner. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-027: authenticated owned activity browser surfaces) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC5/7: visibility resume retires A diagnostics before full owner reinitialization) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-OPERATOR-033 AC5: real Layout never renders cached A sessions under B while B reload is pending) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC5: persisted pageshow discards a late A %s response) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC5: late A opening list cannot repopulate B or acknowledge A sequence as B) -->
2. Refresh dropdown lists, details and diagnostics only on initial load, opening, navigation, actions, Refresh or retry, never on time, focus, visibility or reconnect. Preserve same-owner snapshots across resume, discard on owner change under AC1 and refresh visible badges independently using counts only. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-OPERATOR-033 AC7: same-owner resume retains the opened diagnostic snapshot without background refresh) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: keeps the closed trigger snapshot until explicit opening) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-086: overview changes only on manual refresh, not timer, focus or reconnect) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-057: manually refreshes selected detail without leaving the result view) --> <!-- @test: web-ui/src/__tests__/components/OperatorActivityButton.test.tsx (REQ-OPERATOR-033 AC4: failed manual detail refresh is unavailable until explicit retry) --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (AC4: keeps explicitly opened diagnostics visible across elapsed time, focus and reconnect) -->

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

1. A due timer uses the same Activity preparation and immutable application input/configuration as manual delivery. Scheduling OFF prevents timer delivery, not authorized manual invocation. <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (delivers an empty generic invocation through real orchestration with sealed original authority and declared interval) --> <!-- @test: src/__tests__/operators/application-configuration.test.ts (REQ-OPERATOR-061: uses the same saved configuration independently of manual or timer delivery) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (REQ-OPERATOR-047/061: enforces release-brief authority at the installed entry for %s) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (REQ-OPERATOR-061/209/216: changes a 15-minute interval to an hour only after reactivation and stops at original expiry) -->
2. Every intake and protected callback checks current local permissions, original owner/delegation, expiry, generation, release/configuration and package pins. Reauthentication, reconstruction or timers cannot replace or extend authority, captured membership or expiry; identity outages grant no fallback. <!-- @impl: src/operators/application-schedule.ts::observe --> <!-- @impl: src/operators/application-schedule.ts::handoffAuthority --> <!-- @impl: src/operators/activity.ts::#operationMatches --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (rechecks authority after %s and never delivers revoked work) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (never refreshes original authority through live SSO and stops at the original deadline) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s caller cannot read or mutate a retained app value) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (fresh current %s loss fences delegated work after logout, including cached receipts) -->
3. Exact-version application-state compare/exchange elects one claimant atomically within the authorized application/work-repository scope; a different authorized actor does not itself block that election. <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (A publishes processed coordination and a different authorized login sees no private value) --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (%s contenders have one CAS winner after owner-neutral release) --> <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (exposes only a non-null versioned vacancy to B, then supports B claim assertion and result CAS without changing retained history) --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (checks every expected version before committing any member of a multi-key exchange) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (foreign %s receives neither private values nor replacement ownership) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (opaque keys cannot address raw Registry metadata, including an otherwise valid JSON value) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (%s Activities share one app scope and elect one complete winner without changing either admission) -->
4. Lost acknowledgement retains original registration, Activity and dispatch identity. <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (a lost start acknowledgement is never retried, while a later interval gets its own stable identity) -->
5. Pre-drive failure may fence only queued work, never a concurrent drive. <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s between read and retirement cannot consume a stale internal proof) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s cannot certify retirement or alter retained evidence) -->
6. Missing or interrupted evidence and later generation fences never prove non-admission or safe replacement. <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @impl: src/operators/registry.ts::applyApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s between read and retirement cannot consume a stale internal proof) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (%s cannot certify retirement or alter retained evidence) -->
7. Personal timers and protected effects recheck account, original session, Use, Schedule, invocation, applicable publication and automation permission, intersecting live Enterprise membership and routing with original delegation or requiring an active onboarding session, without extending expiry on changes or retries. <!-- @impl: src/lib/operator-identity.ts::observePersonalDelegation --> <!-- @impl: src/operators/application-schedule.ts::observe --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @impl: src/operators/registry.ts::stateDelegationCurrent --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (a personal timer uses the owner without a workspace and fails closed on %s) --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (rechecks a personal delegation before protected effects (%s)) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (revoking the onboarding owner before a due %s delivery prevents admission) -->

**Notes:** [Generic scheduling](../../documentation/lanes/operators.md#application-control-and-generic-scheduling) distinguishes controlled-clock delivery from hosted acceptance.

**Constraints:**

- Destination authentication remains mandatory.
- Retired registrations cannot be upgraded or revived by timers.
- Original owner/pins, receipts and uncertain effects remain immutable.
- Reads, recovery and compare/exchange use only current-namespace application records, rejecting malformed records and ignoring retired aliases. <!-- @impl: src/operators/application-state.ts::statePrefix --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (a private application cannot import or update retired admission keys, even after reconstruction) -->
- Timers require explicit [central activation](#req-operator-216-explicit-application-schedule-activation) or [personal consent](#req-operator-240-personal-schedule-consent); unavailable dependencies allow only bounded observation within original expiry.
- Denial, deactivation or changed pins stop rescheduling.
- Save fences subsequent callbacks under [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards); explicit timer activation is independent of configured values.
- Historical full values are read sequentially without a total-record/history cutoff. <!-- @impl: src/operators/activity.ts::#applicationExecutionSnapshot --> <!-- @test: src/__tests__/operators/application-execution.test.ts (retains complete supported large responses without exceeding the source live-payload allowance) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (persists each large history page before reading the next and reconstructs every original record) -->
- Compact proof never replaces complete encrypted originals, independent readback or capture/authority isolation under [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs) and [REQ-OPERATOR-091](#req-operator-091-protected-raw-logging-transport-and-delivery); logging failure/OFF cannot change execution eligibility. <!-- @impl: src/operators/activity.ts::#applicationExecutionCapture --> <!-- @test: src/__tests__/operators/application-execution.test.ts (original=%s current=%s captures only proven ON history) -->
- Root supplies facts/atomicity, not application interpretation or retry election.
- Write authority follows [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport).
- Storage namespaces remain server-derived; caller keys cannot address raw Registry metadata.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards), [REQ-OPERATOR-211](#req-operator-211-original-delivery-evidence), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport), [REQ-OPERATOR-216](#req-operator-216-explicit-application-schedule-activation), [REQ-OPERATOR-240](#req-operator-240-personal-schedule-consent)

**Verification:** Automated: [application-configuration.test.ts](../../src/__tests__/operators/application-configuration.test.ts), [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [dispatcher-application-ownership.test.ts](../../src/__tests__/operators/dispatcher-application-ownership.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [registry-application-recovery.test.ts](../../src/__tests__/operators/registry-application-recovery.test.ts), [protected effects](../../src/__tests__/operators/dispatcher-source-identity.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-239: Personal installation coordination

**Intent:** Personal installations keep independent private state without allowing another installation to repeat outstanding work.

**Applies To:** User

**Acceptance Criteria:**

1. Across runs and reconstruction, the same opaque key can hold independent values for different installations, readable only by the matching installation and original verified owner. <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @impl: src/operators/application-state.ts::applicationStateLocations --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (isolates personal values but retains the original coordinated write fence across installations) -->
2. An explicit coordinated claim elects one winner across installations in the same application and work repository, revealing at most the declared coordination projection or an opaque conflict to other authorized installations. <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @impl: src/operators/application-state.ts::applicationStateLocations --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (isolates personal values but retains the original coordinated write fence across installations) -->
3. Neither another installation nor a new owner can reclaim an outstanding effect, including after reconstruction. <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @impl: src/operators/application-recovery.ts::inspectRecoveryRecord --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (isolates personal values but retains the original coordinated write fence across installations) -->
4. Removal cannot release coordinated work or transfer private checkpoints to a replacement copy. Original owner admission evidence remains available. <!-- @impl: src/operators/registry.ts::changePersonalInstallation --> <!-- @impl: src/operators/application-state.ts::ApplicationStateStore --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (unresolved work blocks removal even after disable; reimport cannot inherit private state or retake a coordinated claim) -->

**Constraints:** Only explicit coordination within the authorized application and work repository may cross the installation boundary.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-061](#req-operator-061-authorized-application-triggers-and-coordination)

**Verification:** Automated: [Private state and shared work](../../src/__tests__/operators/registry-application-recovery.test.ts), [Personal lifecycle](../../src/__tests__/operators/personal-installation-lifecycle.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-216: Explicit application schedule activation

**Intent:** Only an eligible administrator can consent to automatic delivery for a central installation, independently of saving settings or allowing manual runs.

**Applies To:** Admin

**Acceptance Criteria:**

1. Only a current administrator with Schedule and invocation rights may explicitly activate a central installation, binding the approved release and configuration revisions to verified human delegation and original expiry without creating or waking a workspace. <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (duplicate consent and reconstruction retain the original activation, next due, ciphertext and deadline) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (activates only the declared schedule with revision and verified delegation, without a workspace or GitHub discovery) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (rejects %s activation without registering or discovering work) -->
2. Missing or invalid declared schedule data cannot arm a timer. <!-- @impl: src/operators/application-configuration.ts::applicationSchedule --> <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (configured defaults alone never arm a timer; OFF still permits the same manual prepare/start/run) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (does not register %s scheduling) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (refuses activation with %s and leaves no schedule or alarm) -->
3. Administration’s explicit Activate distinguishes pending, accepted and unconfirmed outcomes without automatic retry or applying a late success to a different installation. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (REQ-OPERATOR-061 AC1/3/5: explicit installation Activate) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (pending activation cannot duplicate consent; a changed installation cannot receive its late success) --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (unknown activation response %j is fenced until explicit refresh, never replayed) -->
4. Central schedule status distinguishes active, expired, inactive and unconfirmed registration independently of saved settings. <!-- @impl: src/operators/application-schedule.ts::applicationScheduleStatus --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @test: web-ui/src/__tests__/operators/operator-configured-runs.test.tsx (an expired installation rearms from the same single Activate without toggling availability or requiring a workspace) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (keeps the earliest surviving owner timer and distinguishes missing alarm from active consent) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (never refreshes original authority through live SSO and stops at the original deadline) -->

**Constraints:**

- Management access alone grants no activation.
- Saving settings, reading them or enabling ordinary availability never arms a timer.
- Unconfirmed activation requires same-identity readback, never duplicate consent.
- Save, Activate and Deactivate remain distinct under [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards)

**Verification:** Automated: [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [Administration activation](../../web-ui/src/__tests__/operators/operator-configured-runs.test.tsx)

**Status:** Implemented

---

### REQ-OPERATOR-240: Personal schedule consent

**Intent:** Eligible owners can start and stop recurring delivery on their own copy without administrator status or changing manual access.

**Applies To:** User

**Acceptance Criteria:**

1. Only the verified owner of an enabled personal pin with current Use, Schedule, invocation rights and automation permission may separately activate or deactivate its declared schedule. <!-- @impl: src/routes/operator-activities.ts::applicationActivationBody --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (personal consent requires the owner, current Schedule and automation rights, not administrator access) --> <!-- @impl: src/routes/operator-activities.ts::app -->
2. Explicit activation binds the owner’s original delegation and expiry to the approved release, installation and configuration revisions without a workspace; missing or invalid schedule data cannot arm delivery. <!-- @impl: src/operators/application-configuration.ts::applicationSchedule --> <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (refuses activation with %s and leaves no schedule or alarm) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (a personal timer uses the owner without a workspace and fails closed on %s) -->
3. Stopping retires only that owner’s consent and fences future deliveries and protected work under the previous revision without disabling manual use, clearing history or releasing pending writes. <!-- @impl: src/operators/registry.ts::deactivatePersonalSchedule --> <!-- @impl: src/operators/application-schedule.ts::retirePersonalSchedule --> <!-- @test: src/__tests__/operators/registry-application-recovery.test.ts (personal deactivation fences the old revision without disabling manual work or changing a different owner) --> <!-- @test: src/__tests__/operators/application-schedule.test.ts (stopping one owner retires only that revision and never revives or stops another consent) -->
4. Review the copy, interval and schedule authority before activation or renewal, focusing Cancel and distinguishing delegated approval and flagging from prohibited publication and installation. Require explicit reauthorization after expiry and refresh the owner’s registration after uncertain responses before further action. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::PersonalSettings --> <!-- @impl: web-ui/src/api/operator-activities.ts::deactivateApplicationRuns --> <!-- @test: web-ui/src/__tests__/components/OperatorDropdown.test.tsx (expired personal consent requires reauthorization and an uncertain response needs refresh before stopping) -->
5. Disabling or removing a personal copy also retires its consent and resets the alarm to the earliest surviving registration, without stopping another owner or installation. <!-- @impl: src/operators/registry.ts::changePersonalInstallation --> <!-- @impl: src/operators/application-schedule.ts::retirePersonalSchedule --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (disabling an active %s pin retires its alarm and fences protected work, preserving the admission) --> <!-- @test: src/__tests__/operators/personal-installation-lifecycle.test.ts (a different copy’s work neither blocks removal nor loses its own alarm or execution authority) -->

**Constraints:**

- Management access, saving settings, reading them or enabling manual work cannot authorize scheduling.
- Save, Activate and Deactivate remain distinct under [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-209](#req-operator-209-installed-schema-and-scheduling-safeguards)

**Verification:** Automated: [application-schedule.test.ts](../../src/__tests__/operators/application-schedule.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [Personal deactivation](../../src/__tests__/operators/registry-application-recovery.test.ts), [Owner consent](../../web-ui/src/__tests__/components/OperatorDropdown.test.tsx), [Personal lifecycle](../../src/__tests__/operators/personal-installation-lifecycle.test.ts)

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
5. Cancellation reaches composed pending transports where supported. <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @impl: src/operators/activity.ts::#boundedDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: AC2 composed source cancellation cannot commit late bytes (ignores abort=%s); REQ-OPERATOR-048 AC5) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: AC2 composed source effective timeout cancels EGRESS without renewing authority) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) -->
6. Late transport results cannot commit or start replacement protected work. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::#boundedDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-047: AC2 composed source cancellation cannot commit late bytes (ignores abort=%s); REQ-OPERATOR-048 AC5) --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)) -->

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

1. Preparation labels use only closed step, failureClass and route values. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal) --> <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @impl: src/operators/operator-runtime-capability.ts::parseDispatcherOperation --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::eventSchema -->
2. Observed originating-reader overflow retains paired positive safe-integer byteLimit and observedBytesLowerBound, with the consumed lower bound exceeding the limit. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::eventSchema --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal) -->
3. Failure transport fields retain the actual parent refusal status, reason and disposition. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) -->
4. Overflow-observer failure preserves the original reader Error and message. <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 overflow observer failure preserves the original body-limit Error and reader cancellation) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) -->
5. Overflow-observer failure preserves reader cancellation. <!-- @impl: src/operators/operator-runtime-capability.ts::readDispatcherBody --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 overflow observer failure preserves the original body-limit Error and reader cancellation) -->
6. Child reports and protected-request fields cannot assert host preparation metadata. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-081: AC2 child %s cannot supply host preparation metadata) -->
7. Retained preparation metadata survives reconstructed owner history, detail, export and linked-capsule readback. <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic --> <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-083: AC2/4/5/7 preparation cause survives reconstruction in passive owner history detail and export) -->

**Notes:** Existing authority and qualification boundaries remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**
- Activity/generation and label selection remain parent-owned; export no raw bodies, prompts, credentials, tokens, URLs, child values or exception text.
- The overflow lower bound measures consumed bytes, not total body size.
- Unverified host source frames remain unavailable; producer status never substitutes for actual parent refusal status.
- No resource or parallel phase-authority fields, store/read authority, endpoint, retention policy or SDK access are added.
- Diagnostics remain optional, bounded and non-authorizing; failure preserves original refusal, accounting, authority and unknown-effect fences.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-081](#req-operator-081-retained-dispatcher-causal-evidence), [REQ-OPERATOR-083](#req-operator-083-retained-diagnostic-readback)

**Verification:** Automated: [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-089: Verified preparation attribution

**Intent:** Associate pre-reservation evidence only with demonstrably current delivery and validated input.

**Applies To:** User

**Acceptance Criteria:**

1. Delivery and submission digests require a verified incoming token bound to the same live generation and admitted receipt/submission. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::#recordDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-078: AC1 validated capability refusal keeps canonical request digest without inventing SDK attempt) -->
2. Missing, spoofed or stale delivery proof supplies no phase/submission association. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::#recordDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (a gated preparation cannot attribute its old parse failure to the successor application delivery) -->
3. A transition during a gated preparation read cannot adopt the successor submission. <!-- @impl: src/operators/activity.ts::#recordDiagnostic --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (a gated preparation cannot attribute its old parse failure to the successor application delivery) -->
4. A verified preparation binding exposes a canonical request digest only after complete body validation. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-078: AC1 validated capability refusal keeps canonical request digest without inventing SDK attempt) -->
5. Unvalidated or incomplete bodies omit the canonical request digest. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) -->

**Notes:** Existing authority and qualification boundaries remain in [Operator Interface](../../documentation/lanes/operators.md#preserved-contract-details).

**Constraints:**
- Retain only existing verified correlation fields; invent no pre-reservation ordinal, SDK attempt or host-attempt identity.
- Binding proof must remain the same current lease across preparation.
- Missing association does not erase trusted parent Activity/generation or grant authority.
- Original/catching provenance, immutable operation identity and passive readback remain owned by the existing diagnostic requirements.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-063](#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-078](#req-operator-078-correlated-inference-pipeline-diagnostics), [REQ-OPERATOR-081](#req-operator-081-retained-dispatcher-causal-evidence)

**Verification:** Automated: [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-090: Protected raw execution logs

**Intent:** Preserve available execution evidence through protected runtime logs and private archives, independently of bounded diagnostic projections.

**Applies To:** User

**Acceptance Criteria:**

1. The parent-validated original logging decision controls raw capture independently of global log level, including runtime preparation before execution. <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @test: src/__tests__/operators/application-schedule.test.ts --> <!-- @impl: src/lib/inference-diagnostics.ts::inferenceDiagnostic --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC1/4/5 admitted raw capture survives global level %s with complete large Unicode and noncredential data) -->
2. OFF skips all work performed solely for raw capture, without changing ordinary execution. <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (OFF never evaluates supplier, storage or scheduler, and policy is pinned for the session) --> <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC2 OFF does not evaluate even a throwing lazy raw supplier and preserves output and original thrown values) -->
3. Later settings changes cannot rewrite the original admitted logging decision. <!-- @impl: src/operators/registry.ts::getManagementAdmission --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @test: src/__tests__/operators/application-execution.test.ts (original=%s current=%s captures only proven ON history) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) -->
4. The parent protects available original errors, admission, profile and operation evidence under the admitted logging setting. Acknowledgements require protected readback and cannot imply an unobserved Flue event was captured. <!-- @impl: src/operators/activity.ts::retainDispatcherInferenceObservation --> <!-- @impl: src/operators/registry.ts::applyApplicationState --> <!-- @impl: src/operators/activity.ts::retireApplicationExecution --> <!-- @test: src/__tests__/operators/application-execution.test.ts (historical ON runtime read failure retains its error but cannot certify snapshot correlation) --> <!-- @impl: host/src/operator-raw-logging.ts::captureRawValue --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC4 retains native DOMException name, message and code instead of losing timeout evidence behind accessors) --> <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (REQ-OPERATOR-090/091/082/003/048: concurrent authorized state read preserves original authority and cold lossless binary capture) -->  <!-- @impl: src/operators/activity.ts::admitDispatcher --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-048/090/091: configuration $category at $boundary retains closed private provenance with logging=$loggingEnabled before the same safe refusal) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (passive diagnosis preserves the original operation and owner after reconstruction, logging=%s) --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (an unacknowledged archive stays visible after successful capture and a cold owner read) --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-048/090/091: configuration $category at $boundary retains closed private provenance with logging=$loggingEnabled before the same safe refusal) -->
5. Application capture adds no string, depth, array, entry, sampling or event-count cutoff. <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (retains and cold-exports all 1200 paced events with bounded encrypted manifest pages and root) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (rebuilds >256 KiB binary and Unicode across arbitrary UTF-8 frame boundaries without console truncation) --> <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC4/5 retains deep objects, every array element and every object entry without inspection cutoffs) --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090: AC4/5 emits all admitted events without sampling or an event-count budget) -->
6. When output is available, inaccessible evidence and capture failures remain explicit. <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-082: AC3/4 raw serialization never executes arbitrary getters or toJSON and marks inaccessible evidence) --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-082: AC3 %s capture failure cannot replace original success or rejection) -->
7. Protected private raw capture preserves full available values without redaction. <!-- @impl: host/src/operator-raw-logging.ts::emitRaw --> <!-- @impl: src/operators/raw-capture-storage.ts::readRawCapture --> <!-- @test: src/__tests__/lib/operator-raw-logging.test.ts (REQ-OPERATOR-090/091: private capture stays unredacted when console failure=%s) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (rebuilds >256 KiB binary and Unicode across arbitrary UTF-8 frame boundaries without console truncation) -->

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
- Ordinary pending observations retain authenticated ciphertext and a compact immutable owner/receipt/artifact pin; historical archival retains full admission and compares the receipt. <!-- @impl: src/operators/activity.ts::#uploadCapture --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (REQ-OPERATOR-090/091/082/003/048: concurrent authorized state read preserves original authority and cold lossless binary capture) -->
- Outside atomic proof transactions, historical archival reads full values sequentially and persists each authorized record before advancing; no whole-page buffer or history cutoff. <!-- @impl: src/operators/activity.ts::#applicationExecutionCapture --> <!-- @impl: src/operators/activity.ts::#applicationExecutionSnapshot --> <!-- @test: src/__tests__/operators/application-execution.test.ts (persists each large history page before reading the next and reconstructs every original record) -->
- Snapshot mismatch leaves capture incomplete without changing independent execution eligibility. <!-- @impl: src/operators/activity.ts::readApplicationExecutionFacts --> <!-- @impl: src/operators/activity.ts::#applicationExecutionSnapshot --> <!-- @test: src/__tests__/operators/application-execution.test.ts (retains complete supported large responses without exceeding the source live-payload allowance) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (persists each large history page before reading the next and reconstructs every original record) --> <!-- @test: src/__tests__/operators/application-execution.test.ts (a concurrent %s invalidates capture correlation without changing independent proof rules) -->

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-223](#req-operator-223-operator-wide-logging-control), [REQ-OPERATOR-079](#req-operator-079-bounded-execution-diagnostic-observations), [REQ-OPERATOR-088](#req-operator-088-host-request-preparation-evidence), [REQ-OPERATOR-089](#req-operator-089-verified-preparation-attribution), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-087](#req-operator-087-protected-transport-cancellation)

**Verification:** Automated: [dispatcher-application-ownership.test.ts](../../src/__tests__/operators/dispatcher-application-ownership.test.ts), [application-execution.test.ts](../../src/__tests__/operators/application-execution.test.ts), [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts), [bounded-stream.test.ts](../../src/__tests__/lib/bounded-stream.test.ts), [raw-capture-storage.test.ts](../../src/__tests__/operators/raw-capture-storage.test.ts), [registry-raw-capture.test.ts](../../src/__tests__/operators/registry-raw-capture.test.ts), [bedrock-native-diagnostics.test.ts](../../src/__tests__/lib/bedrock-native-diagnostics.test.ts), [inference-diagnostics.test.ts](../../src/__tests__/lib/inference-diagnostics.test.ts), [operator-raw-logging.test.ts](../../src/__tests__/lib/operator-raw-logging.test.ts), [dispatcher-production.test.ts](../../src/__tests__/operators/dispatcher-production.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-228: Original-owner protected raw log readback

**Intent:** The original owner can verify retained protected evidence without live execution or broader log access.

**Applies To:** User

**Acceptance Criteria:**

1. Only the currently authenticated original-owner administrator can read retained private raw SDK and parent evidence, including pre-admission observations without live tails or an admitted Activity. <!-- @impl: src/operators/raw-capture-read.ts::requireOwnerRawReader --> <!-- @impl: src/operators/registry.ts::readOwnerRawCaptures --> <!-- @impl: src/operators/activity.ts::readOwnerRawCaptures --> <!-- @test: src/__tests__/operators/registry-raw-capture.test.ts (REQ-OPERATOR-090/091 AC6/7: Registry-native private observation reads) --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-091: private original-owner administrator raw read adapter) --> <!-- @test: src/__tests__/index.test.ts (REQ-OPERATOR-091: mounted private raw read no-store boundary) -->
2. Owner export completes only after authenticated persisted segment/receipt readback and verified byte reconstruction, never console output, HTTP success or successful execution. <!-- @impl: src/operators/raw-capture-storage.ts::exportRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-091 AC6/7: bounded private raw READ export) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (REQ-OPERATOR-091 AC6/7: native owner Response exports every authenticated SDK byte after current OFF and generation advance without renewing execution) -->

**Constraints:**

- Reads retain original owner, generation and capture bindings with no execution, renewal, collection or replay authority.
- Hosted/package qualification remains separate from source tests.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-091](#req-operator-091-protected-raw-logging-transport-and-delivery)

**Verification:** Automated: [registry-raw-capture.test.ts](../../src/__tests__/operators/registry-raw-capture.test.ts), [operator-activities.test.ts](../../src/__tests__/routes/operator-activities.test.ts), [index.test.ts](../../src/__tests__/index.test.ts), [raw-capture-storage.test.ts](../../src/__tests__/operators/raw-capture-storage.test.ts), [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts)

**Status:** Implemented

---

### REQ-OPERATOR-091: Protected raw logging transport and delivery

**Intent:** Carry the original logging policy through trusted boundaries and qualify protected log delivery without granting execution authority.

**Applies To:** User

**Acceptance Criteria:**

1. The trusted parent supplies the Activity, generation and original logging decision for profile acquisition. No caller field can replace owner, tenant, model, authentication or generation authority. <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-048/090/091: configuration $category at $boundary retains closed private provenance with logging=$loggingEnabled before the same safe refusal) -->
2. Stage synchronously under the original admission and generation, then deliver sequentially through the existing parent archive independently of model streaming, tools and the external-operation journal. Business completion proves no upload; no second application uploader or per-installation Worker participates. <!-- @impl: src/operators/dispatcher-capture.ts::createDispatcherCapture --> <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (compares ON and OFF through growing bursts, a stalled acknowledgement and same-run recovery) --> <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (%s cannot disclose or replace a retained observation) --> <!-- @impl: src/operators/activity.ts::retainDispatcherInferenceObservation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (an unacknowledged archive stays visible after successful capture and a cold owner read) -->
3. Report observed archive delivery independently of optional timeline retention. Keep failed acknowledgements after later verified captures. Distinguish known staging losses from unknown coverage: report zero for measured counters without losses and null for unavailable counters. <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (holds a damaged record while acknowledging subsequent intact observations independently) --> <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (rolls back interrupted staging and counts missing observations without replacing later results) --> <!-- @impl: src/operators/dispatcher-capture.ts::captureCounts --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (an unacknowledged archive stays visible after successful capture and a cold owner read) --> <!-- @test: src/__tests__/operators/dispatcher-attempt-evidence.test.ts (distinguishes an absent counter from measured zero and counts only independently verified original archives) -->
4. Only the parent-held owner, Activity, generation and receipt can bind the original logging decision. An application or installation cannot grant capture or renew execution. <!-- @impl: src/operators/activity.ts::retainDispatcherInferenceObservation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (rejects child %s observations without affecting the original activity) --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (REQ-OPERATOR-090/091: interceptor logging denies foreign %s) -->
5. A logging-only interceptor capability can append private evidence, never grant execution, replay or read access. <!-- @impl: src/operators/activity.ts::OperatorDispatcherCapability --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (REQ-OPERATOR-090/091: logging-only interceptor handle durably retains full private evidence without execution authority) -->
6. Protected parent observations, including retained pre-admission observation bytes, persist in existing private owner state. <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (immediate parent finalization retains the refused HTTP body through its delayed EOF) --> <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture --> <!-- @impl: src/operators/application-schedule.ts::runApplicationSchedules --> <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091: encrypted private raw artifact, independent verified readback) --> <!-- @test: src/__tests__/operators/dispatcher-application-ownership.test.ts (original=%s current=%s does not copy historical responses into the current archive) --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::OperatorOwnerInferenceAuthority --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (a workspace cannot reopen the retired Dispatcher %s service) -->
7. Private archive completeness requires authenticated persisted segment/receipt readback and verified byte reconstruction, never console output, HTTP success or successful execution. <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091: authenticated bounded manifest pages) --> <!-- @impl: src/operators/raw-capture-storage.ts::readRawCapture --> <!-- @impl: src/operators/raw-capture-storage.ts::verifyRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (incrementally verifies every large private record without changing collecting readback) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-090/091: encrypted private raw artifact, independent verified readback) -->

**Notes:** See [protected raw runtime logs](../../documentation/lanes/operators.md#protected-raw-runtime-logs) for private persistence and pending package/hosted-delivery qualification; implementation tests do not establish platform delivery completeness.

**Constraints:**

- Unredacted protected capture, separate console redaction and bounded-wire privacy remain governed by [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs).
- Trusted transport and persisted logging do not widen read access, tenant access or execution authority.
- Existing authentication, original outcomes, limits, deadlines, accounting, uncertainty fences and local cancellation remain unchanged.
- Stream available evidence sequentially without letting sink failure replace the operation result or authorize a replacement. <!-- @impl: src/operators/raw-capture-storage.ts::captureRawInteraction --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (OFF never evaluates interaction suppliers and diagnostic failure preserves results and identical throws) -->
- No interactive session, SDK storage/internal modification, new pin or dependency is required.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs), [REQ-OPERATOR-003](#req-operator-003-principal-bound-activity-context), [REQ-OPERATOR-047](#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution), [REQ-OPERATOR-082](#req-operator-082-diagnostic-fence-noninterference), [REQ-OPERATOR-087](#req-operator-087-protected-transport-cancellation)

**Verification:** Automated: [attempt evidence](../../src/__tests__/operators/dispatcher-attempt-evidence.test.ts), [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts), [raw-capture-storage.test.ts](../../src/__tests__/operators/raw-capture-storage.test.ts), [registry-raw-capture.test.ts](../../src/__tests__/operators/registry-raw-capture.test.ts), [dispatcher-production-lifecycle.test.ts](../../src/__tests__/operators/dispatcher-production-lifecycle.test.ts), [loader-runtime.test.ts](../../src/__tests__/operators/loader-runtime.test.ts)

**Status:** Planned

---

### REQ-OPERATOR-213: Original raw capture acknowledgements

**Intent:** Only an authenticated, verified archive can establish protected capture completion. An installed producer has no upload authority.

**Applies To:** User

**Acceptance Criteria:**

1. Archive completeness requires verification of every original record independently of segment framing. <!-- @impl: src/operators/raw-capture-storage.ts::verifyRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (incrementally verifies every large private record without changing collecting readback) -->
2. A retired installation cannot append, overwrite or acknowledge a capture. <!-- @impl: src/operators/activity.ts::OperatorDispatcherCapability --> <!-- @test: src/__tests__/operators/dispatcher-raw-capture.test.ts (an old SDK upload cannot persist a record or change the journal with logging=%s) -->
3. Conflicting ciphertext refuses replacement and preserves original evidence. <!-- @impl: src/operators/raw-capture-storage.ts::createRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (rejects conflicting ciphertext without overwriting the original capture) -->
4. An unfinished or failed transfer cannot establish completeness. The Activity retains the original ciphertext until the owner archive verifies the same capture ID, exact bytes and SHA-256. A lost acknowledgement permits only matching archive recovery, not business replay. <!-- @impl: src/operators/raw-capture-storage.ts::archiveStagedCapture --> <!-- @impl: src/operators/dispatcher-capture.ts::createDispatcherCapture --> <!-- @test: src/__tests__/operators/dispatcher-capture.test.ts (%s preserves exact original identity and bytes until verified once after reopening) --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (REQ-OPERATOR-091: a lost %s acknowledgement resumes only identical staged bytes) --> <!-- @impl: src/operators/raw-capture-storage.ts::readRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (an unfinished capture is incomplete, while a verified zero-record finish is explicitly complete) -->
5. Missing frames or a failed consumer prevent verified delivery. <!-- @impl: src/operators/raw-capture-storage.ts::verifyRawCapture --> <!-- @test: src/__tests__/operators/raw-capture-storage.test.ts (incremental verification refuses a missing tail or rejected record consumer) -->

**Notes:** Wire and qualification limits remain in [protected raw runtime logs](../../documentation/lanes/operators.md#protected-raw-runtime-logs).

**Constraints:**

- Archive recovery requires the original Activity, owner, generation, artifact digest, admission and logging policy plus current protected-I/O checks.
- Diagnostic reconciliation grants no SDK admission, mutation replay, renewal or recovery authority.
- A successful execution, console log or HTTP status cannot replace authenticated readback.
- Capture is independent of [installation retirement](#req-operator-107-exact-normal-dispatcher-activation).

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-090](#req-operator-090-protected-raw-execution-logs), [REQ-OPERATOR-091](#req-operator-091-protected-raw-logging-transport-and-delivery)

**Verification:** Automated: [dispatcher-raw-capture.test.ts](../../src/__tests__/operators/dispatcher-raw-capture.test.ts), [archive verification](../../src/__tests__/operators/raw-capture-storage.test.ts)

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

Dispatcher routes support Enterprise and onboarding and reauthorize server-side. Only Enterprise permits Conductor, group grants and boundary workflow enrollment. Unknown fields fail validation. List results are authorization-filtered and use `{ items, cursor }` with default 50/max 100.

One admin-owned control record lives in the existing OperatorRegistry. The management API projects the compiler policy as a boolean:

```ts
{ revision: number, managers: OperatorGrant, permissions?: OperatorPermissions,
  capabilityLimits?: OperatorCapabilityLimits, allowLocalBuilds: boolean,
  boundaryActions?: Array<Omit<BoundaryActionBinding, 'controlsRevision'>>,
  ceiling: { capabilities: string[], resourceProfileIds: string[], sourceResponseBytes?: number } }
```

Missing controls mean revision 0 and empty grants/ceiling. Only a current verified human platform admin may read/change this record. Other managers need its explicit eligibility grant AND the operator's manager grant; request-body ACLs cannot grant global eligibility. Verified platform-admin management authority is preserved, but ceiling restrictions apply to everyone. A null resource profile requests no profile; other IDs and capabilities must be within the ceiling, and installation policy must only narrow its operator. Recheck controls/current grants after upstream I/O and CAS the controls revision with target mutations; no separate ACL service or hierarchy.

The optional `sourceResponseBytes` field is a positive safe integer in management validation; the configured Environment ceiling remains mandatory. Every omitted value means1048576 (1 MiB), including older saved records; installation allowance ≤ operator allowance ≤ Environment ceiling, without implicit raised inheritance or clamping. Edits preserve pins, scope, grants and saved installation policies, disable enabled installations and require explicit re-enablement. Out-of-ceiling policies cannot be enabled or admitted. The source allowance does not increase request, inference, result or SDK-history bounds.

The three byte fields default to1048576 (1 MiB), not extra model context. Input-adjacent autorenew icons reset drafts to these defaults; saving uses the same authorization, validation and revision fences. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains limit ownership and resets inference to its default without changing other fields) -->

| Method and route | Body / result |
|---|---|
| `GET /api/operator-management/access` | admin-only global management-control record |
| `POST /api/operator-management/access` | admin-only `{ revision, managers, ceiling, permissions?, capabilityLimits?, allowLocalBuilds?, boundaryActions? }` → revision-CAS controls; GET and POST return the local-build boolean, not the internal compiler pin |
| `GET /api/operator-management/operators` | Filtered Catalog. Query `cursor`, `limit`, `query`, `profile`, `realm`, `state`; `removed=1` selects the administrator-only removed inventory. |
| `POST /api/operator-management/operators` | `{ repositoryUrl, githubPat, profile, realm, managers, invokers, policy }` → disabled operator projection; omitted `realm` defaults to `internal` |
| `GET /api/operator-management/operators/:operatorId` | operator, releases, installations and grants, never PAT/ciphertext |
| `POST /api/operator-management/operators/:operatorId/source` | `{ revision, repositoryUrl, githubPat }` → operator projection; source/trust change invalidates approval; PAT remains write-only |
| `POST /api/operator-management/operators/:operatorId/releases/refresh` | `{ revision }` → discovered releases only; reload detail for the new revision |
| `POST /api/operator-management/operators/:operatorId/catalog-update` | Approved GitHub submission, current administrator only. `{ revision, controlsRevision, releaseId, action: "check" }` → `{ candidate }` or `{ candidate: null }`. With the same pin and verified candidate `fingerprint`, `action: "assess"` → a read-only safety report for that exact build, without approval; `action: "approve"` → `{ releaseId, fingerprint }` for a new unpublished approval. |
| `POST /api/operator-management/operators/:operatorId/installations` | `{ name, policy, revision, configuration? }` → disabled installation; omitted configuration is `{}` |
| `POST /api/operator-management/installations/:installationId/configure` | `{ revision, policy, configuration }` → installation; configuration JSON bounded to 64 KiB |
| `POST /api/operator-management/installations/:installationId/promote` | `{ releaseId, revision }` → approved pinned disabled installation |
| `POST /api/operator-management/installations/:installationId/enable` | `{ revision, enabled }` → installation |
| `POST /api/operator-management/operators/:operatorId/grants` | `{ managers, invokers, revision }` → operator projection |
| `POST /api/operator-management/operators/:operatorId/capabilities` | `{ revision, capabilities, sourceResponseBytes?, inferenceRequestBytes?, operationLimit?, loggingEnabled?, submissionAttemptLimit?, ...capacityFields? }` → scoped operator projection; Dispatcher-only inference bytes, submission attempts and operation capacity, preserved installation policies, changed limits disable enablement |
| `POST /api/operator-management/operators/:operatorId/listing` | Administrator-only listing snapshot `{ action, revision, controlsRevision, count, fingerprint }` → `{ removed, withdrawn }`. `remove` withdraws every live version; `restore` does not publish. |
| `POST /api/operator-management/operators/:operatorId/withdraw` | Administrator-only `{ revision, controlsRevision, count, fingerprint }` from the Catalog inventory → `{ withdrawn }` for exactly that published set. |
| `GET /api/operator-activities/notifications/counts` | No-store counts of owned runs, eligible Catalog updates and creator changes; only current platform administrators receive the number of pending submissions. `X-Operator-Run-Receipt: 1` requests an opaque `runReceipt` for a nonzero run count. No release, identity, configuration or run details. |
| `POST /api/operator-activities/notifications/read` | CSRF-protected `{ receipt }` marks the current owner’s matching run notifications read → `{ marked: true }`. A changed snapshot returns 409. |
| `GET /api/operator-management/options` | authorized configured users, verified issuer-bound groups and limits; non-admin managers do not receive the full directory. Administrator-only `?scope=permissions` excludes routing and inference and cannot be combined with installation context. |

Outcomes use existing error envelopes: validation 400, unauthenticated 401, denied/non-enumerating 404, conflict 409, unavailable/upstream failure 503. CSRF-protected mutation failure may return the existing 403; the old outcome summary is not an exhaustive status-code allowlist. A public invocation cannot select human identity, resource authority, source credentials, publisher authority or arbitrary artifact URLs. Management's explicitly authorized source input and bounded policy resource IDs are not prohibited by that invocation restriction. Realm remains compatibility metadata: the UI does not make it a security choice, even though the API retains the field/query for compatibility.

Installed invocation uses existing `POST /api/operator-activities` with `{ installationId, invocation }`, returning the existing prepared activity/start-capability envelope. The parent resolves installation/release/profile/configuration and verifies independent invocation rights before admission. Legacy `{ operatorId, invocation }` remains a compatibility shape for retained registrations; alternatives are exclusive, and retired Gate 1 is denied before I/O. Neither path accepts execution identity, profile or resource authority from the caller.

Protected Review enrollment/discovery/claim and publication remain separately governed by REQ-OPERATOR-053–056/064/072, not release provenance. No management shape can forge an activated protected binding.

<a id="parent-capability-operations"></a>
### Parent capability operations

The platform derives identity, input digest, release, installation and resource scope before loading a package. A private application receives only a scoped fetcher. Its checkpoints, context, proposals and final report are bounded JSON. The shared agent calls trusted parent services separately. Conductor retains REQ-OPERATOR-050's owned-session boundary.

Dispatcher production requests use `https://operator.internal` and JSON bodies. Both inference request and response bodies use the admitted operator's `inferenceRequestBytes`, default1MiB, configurable through `Number.MAX_SAFE_INTEGER`; the stored field/API name remains unchanged. Platform limits still apply. Other request and non-source primitive response envelopes use admitted dispatcherRequestBytes (default1MiB). Source settings do not configure inference bytes; repository-only source responses retain their independent hierarchical allowance. An Activity admits at most its original `operationLimit` charged reservations (default1024), including inference successors; metadata and response bodies are separate bounded values. Oversized/invalid output and unresolved logical completion fence the lease. Only future-marked inference uses the bounded successor contract below; unknown mutations retain REQ-OPERATOR-062's authorized readback resolution without replay. A non-null Dispatcher resource profile is rejected until an existing parent resource resolver supports it; this slice adds no resolver or setting for one.

- [The private application contract](../../documentation/lanes/api-reference.md#application-workflow-control) defines `/step`, state compare/exchange, execution facts and verified recovery.
- `OPERATOR` exposes only the scoped source, storage, Portal, publisher verification, receipt, resolution, state and execution operations. Tools may read but not publish. Recovery has no binding.
- Inference, lifecycle and diagnostics are private parent responsibilities, not application routes. A credential from a retired installation cannot supply authority.

The parent rejects unknown routes, mismatched activity/generation, expired/cancelled authority, changed operation digest and capability/resource requests outside installed policy. Dispatcher routes never create or expose a session/container. Outcomes are bounded and structured; upstream credentials remain parent-owned. Parsing a route never grants an effect.

<a id="dispatcher-capacity-defaults"></a>
#### Admitted capacity defaults

These optional operator policy fields also belong to the revision-fenced capabilities mutation. Omission preserves stored values; effective no-ops retain revisions/enablement. A changed capacity disables installations without changing their pins or restrictions. Each UI field describes its units and resets its own draft through the right-edge icon; saving remains explicit. The original receipt supplies every protected operation's capacity, never current edited policy or child input. Provider/platform limits, protocol shapes, original authority deadlines and uncertain-write fences remain independent.

| Field(s) | Default | Meaning |
| --- | --- | --- |
| inferenceMessageLimit / inferenceToolLimit | 256 / 128 | Complete inference messages / declared tools |
| inferenceTokenLimit / inferenceDefaultTokens | 32768 / 8192 | Maximum / omitted output-token request; default ≤ maximum |
| dispatcherRequestBytes | 1048576 | Non-inference request and non-source response envelope bytes |
| sourceRequestChars / sourceUrlChars | 262144 / 16384 | Source body / URL UTF-16 length units |
| resolutionReadbackLimit | 128 | Matching receipts per uncertainty resolution |
| assessmentBytes | 1048576 | Complete serialized assessment bytes |
| sourceTimeoutMs | 30000 | Source operation milliseconds |
| driveTimeoutMs / driveResponseBytes | 120000 / 1048576 | Separate drive milliseconds / response-update bytes |

Positive safe integers are required. All research/drive waits remain bounded by original authority. Source responses retain installation ≤ operator ≤ Environment and default1MiB; no additional fixed1MiB platform ceiling blocks an authorized higher Environment allowance. These controls do not alter SDK persistence, package/compiler bytes, source mappings, identifier formats, model context or result authority.

The parent checks actual UTF-8 byte lengths independently of the size of the configured allowance. <!-- @impl: src/operators/dispatcher-capacity-limits.ts::dispatcherCapacities --> <!-- @impl: src/operators/operator-runtime-capability.ts::parseDispatcherOperation --> <!-- @impl: src/operators/dispatcher-result.ts::assessmentOutcome --> <!-- @test: src/__tests__/operators/application-execution.test.ts (checks the actual %i-byte UTF-8 report independently of transport limits) --> <!-- @test: src/__tests__/operators/dispatcher-r2-services.test.ts (REQ-OPERATOR-047: actual private provider response respects the admitted byte limit (%s)) -->

### Inference recovery

Recover an existing confirmed terminal event for the exact turn under current authority. No physical send claim can be retried on the strength of a timeout, stream interruption or diagnostic. An acknowledgement retry targets the identical dispatch, not another model generation.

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

Each immutable GitHub release supplies exactly `operator-manifest.json`, `operator-bundle.json` and `operator-provenance.json`. Manifest extends existing v1 metadata with profile, declared input/output schemas and requested capability names. Parent verifies repository identity, approved workflow/ref, source commit and asset/bundle digests before approval. Package requests never grant capability. Compiler deterministically emits existing approved schemas, exact resource digests/sizes and matching discovery manifest; it rejects unsafe paths and package-supplied policy, bindings, credentials, environment or outbound authority. The release pins the exact compiler. Dispatcher requires application bundle v3; Conductor retains its existing schema.

<a id="dispatcher-durable-host"></a>
### Dispatcher durable host

REQ-OPERATOR-047/048 extend the existing Activity. The platform owns the shared Flue 3 definition, original lease and expiry, grants, journal, exact receipt checks, cancellation and collection. The package supplies private application decisions, read-only tools, business state and validation. Each assessment has its own identity and conversation.

Only a confirmed answer or an exact failed outcome can advance a pending assessment. Neither a read timeout nor an unresolved operation permits a replacement. Preserve the [original checkpoint and settlement](../../documentation/lanes/api-reference.md#application-workflow-control). An empty run or an accounted report after a failed assessment needs no final model turn. Cancellation fences precede abort. A fenced Activity is not proof of physical cessation.

<a id="task127-actionable-bounded-diagnostics-amendment"></a>

### REQ-OPERATOR-097: Retained Dispatcher source evidence reads

**Intent:** Packages recover archived original evidence without retaining duplicate bodies in their working state or causing another upstream operation.

**Applies To:** System

**Acceptance Criteria:**

1. An authenticated receipt read returns retained source bytes only for an original completed GET matching generation, URL and request/response digests. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (recovers the original envelope after reconstruction without new source effects or budget consumption) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (recovers $name without changing the original URL proof or envelope digest) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (rejects proof URLs beyond the admitted capacity before reading archived bytes) -->
2. Missing or corrupt retained bytes refuse without upstream fallback or altering the original operation. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (refuses %s retained bytes without falling through to an upstream GET) -->
3. Mismatched evidence identity refuses without reserving or executing another operation. <!-- @impl: src/operators/operator-runtime-capability.ts::parseDispatcherOperation --> <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (refuses a mismatched %s without issuing another source operation) -->
4. Release retained bytes only under current destination policy, owner or delegated authority, lease, generation and deadline. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (retains the existing %s authority fence before releasing source bytes) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (refuses retained bytes when the admitted deadline expires during digest verification) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (denies retained GET bytes under changed %s destination policy without another send) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (refuses retained bytes when the %s is revoked during destination lookup) -->
5. Reads preserve original uncertainty, operation consumption and settlement; they never turn a mutation into readable GET evidence. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (cannot release or replay an uncertain mutation as retained GET evidence) --> <!-- @test: src/__tests__/operators/dispatcher-retained-source.test.ts (recovers the original envelope after reconstruction without new source effects or budget consumption) -->

**Constraints:**

- Optional source proof extends the existing receipt wire; metadata-only receipts remain unchanged.
- Check the pinned fetch grant and session or delegated administrator role before the receipt transaction and again after checking the original URL, before the final local fence.
- Existing source-envelope byte/header restrictions remain mandatory.
- No new storage service, execution authority, retry, SDK modification or credential exposure.

**Priority:** P0

**Dependencies:** [REQ-OPERATOR-062](#req-operator-062-repository-only-dispatcher-transport), [REQ-OPERATOR-048](#req-operator-048-dispatcher-execution)

**Verification:** Automated: [dispatcher-retained-source.test.ts](../../src/__tests__/operators/dispatcher-retained-source.test.ts)

**Status:** Implemented

---
