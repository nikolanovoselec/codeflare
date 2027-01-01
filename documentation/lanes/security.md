# Security

**Audience:** Operators, Security reviewers, Developers

**Owns:** threats, trust boundaries, technical controls, fail-closed/degraded behavior, exceptions, residual risk, encryption, credential containment, and supply-chain acceptance.

**Does not own:** authentication user flow, runtime composition, endpoint catalogues, workflow procedure, private secret placement, or immutable penetration-test observations.

For vulnerability reporting and supported versions, see [SECURITY.md](../../SECURITY.md).

## Contents

- [Security Posture](#security-posture)
- [Threat Model](#threat-model)
- [Identity and Authorization Controls](#identity-and-authorization-controls)
- [Credential Controls](#credential-controls)
- [Network and Egress Controls](#network-and-egress-controls)
- [Data Controls](#data-controls)
- [Browser and Proxy Boundaries](#browser-and-proxy-boundaries)
- [Abuse and Resource Controls](#abuse-and-resource-controls)
- [Supply-chain Controls](#supply-chain-controls)
- [Accepted Exceptions and Residual Risks](#accepted-exceptions-and-residual-risks)
- [Verification and Source Map](#verification-and-source-map)
- [Immutable Managed Resources](#immutable-managed-resources-req-enterprise-028)
- [Related Documentation](#related-documentation)

## Security Posture

Codeflare constrains trusted engineering agents at identity, tenancy, routing, credential, persistence, network, browser-proxy, and delivery boundaries. Agents, terminals, and trusted IDE extensions retain broad command and filesystem power inside their session container. Controls reduce standing and cross-session exposure; they do not make arbitrary commands harmless, undo external side effects, or constitute independent certification.

Security records below state the protected asset, threat/failure, control, failure posture, exceptions, residual risk, and source owner. Current contracts remain separate from probe methodology in [CI/CD — Security probes](ci-cd.md#security-probes) and its immutable historical evidence.

## Threat Model

| Asset / boundary | Threat or failure | Control and failure posture | Residual risk / owner |
|---|---|---|---|
| User identity and session | Forged, expired, unverified, or cross-user request | Verify configured issuer/session, normalize principal, bind durable lookup to verified identity, reject uncertainty | Provider availability; [Authentication](authentication.md) owns flow |
| Worker-to-container authority | Guessed session, direct host reachability, cross-session forwarding | Worker/DO ownership checks plus lifecycle-scoped bearer on private hop | Shared runtime defect; Container owns supervision |
| Provider/deployment credentials | Prompt injection or compromised container reads/exfiltrates token | Withhold master credentials, scope what enters, boundary-inject where interception exists | Legitimately scoped operation may still be destructive |
| Durable user data | Cross-bucket selection, stale encryption regime, partial shutdown, overwrite race | Server-derived claim, encryption where configured, mixed-regime reconciliation, audited final drain | Eventual consistency, key rotation, concurrent same-path writes |
| Public/authenticated APIs | Flooding, oversized/malformed input, CSRF, privileged bypass | Validation, body bounds, origin/request marker, route-specific auth/limits | General resource limiters may degrade open |
| Network egress | Credential use on wrong host/account, bypass of inspection | Exact host/path/account interception; optional strict Gateway routing | DNS rebinding/allowed-provider abuse; uncertain strict policy retains strict transport |
| Build/release inputs | Mutable artifact, malicious dependency, vulnerable image | Governed pins, source/image scans, exact-tree checks, provenance/SBOM/signing | Scanner/advisory incompleteness and reviewed exceptions |

## Identity and Authorization Controls

<a id="authentication-gate"></a>
### Authenticated-surface gate

All protected application/API/setup surfaces use the configured Access or Worker-session path. Invalid credentials fail that branch and never fall through to a weaker user mechanism. JIT persistence requires verifier provenance. [Authentication](authentication.md#authentication-modes) owns mode selection and sessions. <!-- @impl: src/lib/access.ts::authenticateRequest -->

In SaaS and onboarding modes, Codeflare's production application session is the `codeflare_session` cookie. Login and refresh set `HttpOnly; Secure; SameSite=Lax`; `HttpOnly` prevents page JavaScript from reading the credential ([REQ-AUTH-001](../../sdd/spec/authentication.md#req-auth-001-two-authentication-modes), [REQ-AUTH-008](../../sdd/spec/authentication.md#req-auth-008-session-cookie-auto-refresh)). Cloudflare Access sessions use the provider-managed credential instead. <!-- @impl: src/routes/github-auth.ts::Set-Cookie --> <!-- @impl: src/index.ts::default -->

### Administrative elevation

Durable admin role is authoritative outside request-local Enterprise elevation. The optional Enterprise admin-group lookup executes only for admin-gated routes and fails closed on missing/invalid Access evidence, unsafe Access domain, non-membership, or fetch error. Elevation writes no durable role and is revoked on the next request after group removal. <!-- @impl: src/middleware/auth.ts::requireAdmin -->

### Access service identity evidence

For [REQ-SEC-014](../../sdd/spec/security.md#req-sec-014-saas-service-token-header-not-trusted-in-saas-mode) AC1, the non-SaaS unit fixture asserts a Worker identity result, not Cloudflare Access validation. The Worker fallback relies on upstream Access verification; the fallback itself does not verify that provenance. Confirm coverage from existing authorized route policy and retained Access decision records for the same deployment and entry point. The administrator owns edge coverage and whether alternate hostnames remain enabled; these are deployment configuration choices, not Codeflare implementation requirements or SDD-cleanup blockers. Missing deployment evidence does not certify protection or establish exposure. This check authorizes no live auth test or policy change. <!-- @impl: src/lib/access.ts::getUserFromRequest -->

### Service-auth residual risk

`X-Service-Auth` is compared in constant time and currently returns an admin automation identity before user authentication in every mode when configured. The stress-mode, SaaS-mode, and hostname restrictions accepted by [AD68](../decisions/README.md#ad68-service-token-admin-bypass-must-be-environment-gated-and-hostname-restricted) remain unimplemented (issue #130). Treat this as privileged accepted residual risk, not as deployed environment gating. <!-- @impl: src/lib/access.ts::validateServiceAuthHeader -->

<a id="onboarding-access-request-oauth-gated"></a>
### Onboarding abuse boundary

Onboarding access requests are reachable only after completed provider authentication, so verified provider identity is the abuse gate. The anonymous contact/waitlist path uses Turnstile separately. Email dispatch is best effort and carries no internal system details; delivery does not grant admission.

## Credential Controls

<a id="api-token-containment"></a>
### Master and user provider credentials

The Worker's deployment/account-management token never enters a session container. Non-Enterprise pasted user PATs may enter the user's own container at startup and must be scoped accordingly. <!-- @impl: src/container/container-env.ts::buildEnvVars -->

Non-Enterprise Cloudflare OAuth uses a non-secret placeholder and refreshes/injects the real access token at validated `api.cloudflare.com` and AI Gateway boundaries only for absent Cloudflare credentials or the exact OAuth placeholder. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor -->

Enterprise Cloudflare integrations resolve API credentials from the owning session’s Worker-held grant. Administrator Browser Run retains its separate account-scoped namespace; missing owner grants cannot borrow that token. Strict owner API requests require Gateway egress, while Enterprise AI Gateway routing stays LLM-owned. Configuring an OAuth client does not authorize an account, and an existing owner grant is not a deployment credential. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor -->

Explicit API Bearer/key-email and Gateway credentials remain caller-owned across modes, without managed lookup, refresh or fallback after upstream `401`/`403`. Gateway provider `Authorization` is independent. Caller credentials bypass neither native/Operator authorization nor strict inspection, and never borrow administrator Browser scope or backend exemptions. <!-- @impl: src/lib/cloudflare-credentials.ts::classifyCloudflareCredentials --> <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @impl: src/lib/personal-pi-forwarding.ts::forwardPersonalPi -->

Enterprise interception withholds Worker-managed/platform credentials and injects them only at the configured Cloudflare account boundary ([REQ-BROWSER-008](../../sdd/spec/browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)), the session-bound GitHub host and identity boundary ([REQ-GITHUB-003](../../sdd/spec/github.md#req-github-003-enterprise-egress-injected-github-credentials)), or the model-routing boundary ([REQ-ENTERPRISE-004](../../sdd/spec/models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway)). <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @impl: src/llm-interceptor.ts::LlmInterceptor -->

The default-off [personal Pi provider permission](configuration.md#container-environment) is a separate human-session exception under [REQ-ENTERPRISE-090](../../sdd/spec/models-and-routing.md#req-enterprise-090-native-pi-forwarding-under-current-administration-permission). Current Administration permission uses the bound session's trusted configured groups or enabled fallback. The credential-free `getPersonalPiSession` Container DO RPC returns only `{generation, groups}` after owner/session, active D1 lifecycle, durable-generation, memory/durable shutdown and Operator checks; interception props pin that generation. Native device/token/inference forwarding and reused WebSocket effects reauthorize permission and session context, denying revocation or stale generations before provider effects. <!-- @impl: src/container/container-interception.ts::getPersonalPiSession --> <!-- @impl: src/container/index.ts::getPersonalPiSession --> <!-- @impl: src/lib/personal-pi-forwarding.ts::forwardPersonalPi -->

Native forwarding under [REQ-ENTERPRISE-090](../../sdd/spec/models-and-routing.md#req-enterprise-090-native-pi-forwarding-under-current-administration-permission) preserves owner API/OAuth credentials and wire bodies without requiring a browser-derived human-authority lease, sealed Review credential or Access identity fetch. Review's sealed authority, immutable-principal `same()` check and browser renewal remain unchanged but do not authorize native provider effects. Strict network policy and cross-origin redirect isolation remain enforced. This exception neither exposes platform credentials nor authorizes Operators or stale sanctioned selectors ([REQ-ENTERPRISE-091](../../sdd/spec/models-and-routing.md#req-enterprise-091-operator-personal-provider-isolation)); Dynamic and managed Native Routes retain their existing AI Gateway path. This describes the current authorization boundary, not a new release acceptance claim; requirement-specific historical verification qualifiers remain in the specification. <!-- @impl: src/lib/personal-pi-forwarding.ts::forwardPersonalPi --> <!-- @impl: src/container/review-session-human.ts::bindReviewSessionHuman --> <!-- @impl: src/container/review-session-human.ts::openReviewSessionHuman --> <!-- @impl: src/llm-interceptor.ts::LlmInterceptor -->

For [personal Pi](../../sdd/spec/models-and-routing.md#req-enterprise-090-native-pi-forwarding-under-current-administration-permission) requests to `chatgpt.com/backend-api/codex/responses`, Codeflare removes inherited `cf-*` headers before sending HTTPS streams or WebSocket upgrades through the strict Gateway binding. Cloudflare can still add headers in transit. <!-- @impl: src/lib/personal-pi-forwarding.ts::forwardPersonalPi -->

A compromised container can still exercise any legitimate capability represented by a credential or boundary interceptor. Prompt isolation is not authorization; provider scope and branch/deployment policy remain necessary.

<a id="non-enterprise-cloudflare-oauth-token"></a>
### Session-bound resolution

For mediated platform routes, boundary interceptors resolve credentials from the session-bound bucket/configuration, never a caller-selected bucket header. Missing, expired, unrefreshable, wrong-account, or wrong-host requests fail before an upstream credential is attached. OAuth placeholders are distinct from Enterprise placeholders so modes cannot collide.

<a id="github-token-handling"></a>
### GitHub credentials

Manual deploy-credential management is non-Enterprise only. In Enterprise, the backend rejects authenticated GET, PUT and DELETE requests to `/api/deploy-keys` with `403 FORBIDDEN`, including administrators, before route-specific parsing, credential reads, provider validation or mutation. It discloses no credential fields and cannot replace or clear managed GitHub App/OAuth App connections or Cloudflare credentials, including through mixed payloads. Frontend suppression is not authorization; this router guard enforces the boundary independently ([REQ-ENTERPRISE-306](../../sdd/spec/security.md#req-enterprise-306-enterprise-direct-deploy-credential-boundary) AC1). <!-- @impl: src/routes/deploy-keys.ts::app -->

The denial prevents new substitution through this direct API; it does not enumerate, migrate, revoke or invalidate stored credentials and is not universal data-loss prevention. The administrator-configured GitHub App or OAuth App and its managed Connect, disconnect and refresh flows remain unchanged.

Non-Enterprise GitHub PATs remain direct and user-scoped. Enterprise Git interception selects the bound user’s token for the approved host without exposing it in the container. Ordinary repository access follows that user’s provider grant; restricted Operators also enforce their admitted repository policy. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor -->

Ordinary GitHub App/OAuth disconnect attempts revocation with the currently selected provider and clears the local credential even on failure. The stored connection does not identify the issuing client, so after a provider or client change, clearing the local credential is not proof of provider revocation. <!-- @impl: src/lib/github-token.ts::disconnectGithub -->

Explicit offboarding instead requires confirmed container cleanup and provider revocation while user bytes and scoped access remain, then scoped-token/storage/local cleanup with the user record last; provider failure retains outstanding KV retry credentials (encrypted only when a key is configured) ([REQ-AUTH-026](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding) AC2–AC4). <!-- @impl: src/lib/user-cleanup.ts::runOwnedUserCleanup --> <!-- @impl: src/lib/kv-crypto.ts::encryptAndStore -->

Cloudflare OAuth retains its provider-owned failure and retry-state contract. <!-- @impl: src/lib/cloudflare-token.ts::disconnectCloudflare -->

<a id="container-auth-token-req-sec-012-req-sec-022"></a>
### Worker-to-container bearer

Each lifecycle instance generates an unpredictable bearer credential for private host HTTP and WebSocket forwarding. The credential is lifecycle-scoped and not a public user token. <!-- @impl: src/container/container-config.ts::updateEnvVars -->

Anonymous GET `/health` returns fixed `{ "status": "healthy" }` without metrics, inventory, readiness or session reads so entrypoint startup probing works before token wiring. The legacy helper also exempts headerless non-GET health requests before routing rejects them as unsupported. Rich authenticated health and `/activity` require the lifecycle bearer before reads or heartbeat mutation. A supplied wrong bearer returns 401; missing configured credentials refuse protected access with 503. The router narrows the legacy pure auth helper's exemption set. <!-- @impl: host/src/request-router.ts::createRequestHandler -->

<a id="dual-r2-credential-architecture"></a>
### R2 authority separation

The deployment token creates/manages resources but never enters containers. Direct storage receives a scoped pair only when both credentials are available. Strict-egress and restricted Operator storage receive non-secret placeholders; <!-- @impl: src/container/container-env.ts::buildEnvVars --> the Worker authorizes and re-signs admitted requests. <!-- @impl: src/egress-controller.ts::EgressController --> Bucket selection is derived from verified user ownership. Public permissions remain in [Configuration](configuration.md#cloudflare-api-token-operator); exact creation and rotation procedures belong to private [Shared settings](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/reference/core-settings.md).

<a id="credential-encryption-at-rest"></a>
### Encryption at rest and missing-key posture

When `ENCRYPTION_KEY` is configured, protected KV values use AES-256-GCM with key-specific additional authenticated data. <!-- @impl: src/lib/kv-crypto.ts::encryptForKV -->

When `ENCRYPTION_KEY` is configured, R2 uses SSE-C unless the bucket's governed-mode policy disables it ([REQ-ENTERPRISE-018](../../sdd/spec/storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface)). <!-- @impl: entrypoint.sh::sse_customer_key_base64 -->

Vault derives a bucket-specific browser key through HKDF using the stable verified bucket identity, never a mutable email address or caller-selected bucket. <!-- @impl: src/routes/vault/crypto.ts::getVaultEncryptionKey -->

Transparent reads migrate supported legacy plaintext KV entries. Deploy credentials and GitHub Setup client secrets are exceptions: reads never write them back. Existing plaintext values for these credentials stay plaintext until explicitly rewritten with encryption configured or removed ([REQ-SEC-006 AC3](../../sdd/spec/security.md#req-sec-006-transparent-kv-encryption-migration)). <!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt --> <!-- @impl: src/lib/kv-crypto.ts::readCredentialValue -->

AD32 permits plaintext fallback for covered legacy values when the optional key is absent; current source emits a critical warning. Vault bootstrap requires the key and fails without it. Provider client-secret save paths that require encryption reject plaintext storage rather than silently widening exposure. `ENCRYPTION_KEY` is immutable for a deployment. Changing it requires wiping and redeploying Codeflare; no encryption-key rotation or migration path is supported.

Generate a candidate 32-byte key with `openssl rand -base64 32`; the decoded value must be exactly 32 bytes. Public behavior remains in [Configuration](configuration.md); secret placement and deployment procedures belong to private [Shared settings](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/reference/core-settings.md).

## Network and Egress Controls

<a id="enterprise-mode-credential-containment-and-ca-trust"></a>
### Interception and CA trust

Supported Enterprise model/provider traffic is intercepted at exact Worker-owned boundaries. The container trusts only the platform-mounted interception CA through the configured runtime stores. If the expected CA file is missing, current entrypoint behavior logs a warning and continues startup; intercepted provider calls then fail. It does not silently fall back to sending the real credential directly.

<a id="strict-gateway-egress-enterprise-mode"></a>
### Strict Gateway Egress

When enabled, supported direct-internet HTTP/HTTPS and Browser API REST/CDP traffic uses the customer's Cloudflare Gateway path; raw internet TCP/UDP is denied. Descendants of own-account `/client/v4/accounts/<own>/browser-rendering/` and `/client/v4/accounts/<own>/browser-run/` require `EGRESS` even in the catch-all fallback; the bare namespace roots are not excluded from the direct account exemption, without widening administrator injection beyond the configured `/browser-rendering/*` path. Missing binding returns `503 EGRESS_UNAVAILABLE`; refusals and transport failures never trigger direct or alternate-identity retry. Strict OFF and non-Enterprise behavior, own R2, unrelated own-account APIs and the separate direct LLM interceptor retain their existing boundaries. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @impl: src/lib/controller-egress.ts::isAccountScopedDestination -->

Cloudflare's [Containers outbound-traffic contract](https://developers.cloudflare.com/containers/configuration/outbound-traffic/#non-http-traffic) restricts disabled-internet containers to allowed/handled HTTP/HTTPS on ports 80/443. DNS is platform-controlled: lookups do not reach public resolvers, and configured placeholder answers route requests to the Worker. This is not an independent public DNS/UDP exception.

Application tests observe the strict startup flag and routing configuration, not native packet enforcement. The mandatory port/DNS, raw-socket denial and container non-manipulability boundary needs separately authorized disposable-runtime observations; record exact runtime/configuration identity. Do not treat a mocked base Container or binding presence as that evidence, and do not build a network harness or run protected traffic implicitly.

Gateway routing enables applicable policy/AV/DLP inspection of eligible REST requests and returned artifacts only when the customer's TLS inspection, scanner and blocking policies apply. Wrapped `{success,result}` Markdown/JSON is not guaranteed malware detection or sanitization, and this does not prevent prompt injection, attach remote Chrome's website/subresource networking to Gateway or establish WebSocket-frame DLP. Existing CDP clients retain the fresh-socket bridge, but real Gateway compatibility and applicable inspection outcomes require separate authorized live evidence; CI fixtures and binding presence alone establish neither.

Own-account R2 accepts only the session's exact bound bucket in path-style or virtual-hosted form. `EgressController` re-signs with that user's memory-only bucket-scoped credential; another bucket or missing credentials fail before any send, and deployment-wide R2 credentials are never a fallback. <!-- @impl: src/container/container-interception.ts::resolveStrictEgress --> <!-- @impl: src/egress-controller.ts::EgressController --> See [REQ-ENTERPRISE-026](../../sdd/spec/security.md#req-enterprise-026-strict-r2-interception-preserves-user-bucket-authority) and [REQ-SEC-003](../../sdd/spec/security.md#req-sec-003-per-user-r2-tokens-scoped-to-user-bucket).

The shutdown merge uses the same scoped rclone configuration and R2 interceptor as final save. An opt-in fallback without the customer key permits only non-range HEAD or GET on an exact Hermes Markdown path in the bound bucket. A successful HEAD must report zero length and returns no body; a successful GET must return verified zero bytes. The exception does not apply to writes or other paths. The merge route itself uses the existing private Host bearer; ordinary forwarding refuses it and the final-save opt-in header. [REQ-ENTERPRISE-026](../../sdd/spec/security.md#req-enterprise-026-strict-r2-interception-preserves-user-bucket-authority) <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @impl: src/container/index.ts::forwardExisting -->

Ordinary initial catch-all registration can log and swallow an interception-registration error while direct Internet remains disabled; successful registration is not universally required to complete startup. WebSocket forwarding takes an earlier branch than ordinary HTTP redirect and hop-header normalization. Multi-delete classification also uses a permissive XML declaration parser, not a full XML grammar validator.

With strict egress enabled, a fresh Start or Resume attempts to register hostname-specific handlers before the catch-all ([REQ-ENTERPRISE-016 AC2](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress)). <!-- @impl: src/container/container-interception.ts::wireContainerInterception --> On a live container, validated credential rotation replaces only the strict catch-all before later traffic ([REQ-ENTERPRISE-311](../../sdd/spec/security.md#req-enterprise-311-strict-r2-credential-replacement)). <!-- @impl: src/container/container-interception.ts::refreshStrictEgressInterception -->

Gateway policy remains customer-owned. Codeflare does not create or weaken external allow/deny/DLP rules. Hostname policy cannot eliminate every DNS-rebinding or allowed-provider abuse scenario; account/path interception and provider policy remain defense in depth.

<a id="startup-availability-exception"></a>
### Startup strict-policy resolution

Non-Enterprise startup stays OFF without a KV read. Enterprise startup disables strict transport only for a successfully read absent key or explicit `inactive`. Rejected reads, missing KV binding and malformed values retain strict transport; uncertainty never selects direct fallback. A missing `EGRESS` binding then fails the routed request closed. <!-- @impl: src/lib/controller-egress.ts::hasStrictGatewayEgress --> Exact activation and rollback belong to the private [Strict Gateway Egress runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/operations/strict-gateway-egress.md).

<a id="view-only-storage-enterprise-anti-exfil"></a>
### View-only storage

Enterprise anti-exfil policy can disable downloads while preserving approved viewing. Backend enforcement, not hidden UI alone, is authoritative. Error or missing-policy reads follow the SDD-defined posture and must not fabricate a successful download decision.

## Data Controls

### Bucket and path authority

User bucket authority is resolved server-side. Storage key validation strips literal NUL characters before decoding and validating the cleaned key. It rejects traversal (`..` after one decode), malformed URI encoding, excessive length and a leading slash; protected-prefix checks apply only when `PROTECTED_PATHS` is nonempty. <!-- @impl: src/routes/storage/validation.ts::validateKey --> `PROTECTED_PATHS` is intentionally empty because a user already has unrestricted access to the same bucket-scoped files inside their own container; this is an explicit negative control, not a missing implementation.

### Input and response hardening

<a id="session-id-validation"></a>
Session IDs match `^[a-z0-9]{8,24}$` before routing; this validates format, not authentication. <!-- @impl: src/lib/constants.ts::SESSION_ID_PATTERN --> Request bodies use route schemas and a global 64-KiB API body bound, except **all** `/api/storage/` paths. <!-- @impl: src/index.ts::maxSize = 64 * 1024 --> Downloads sanitize attachment filenames; inline responses use an extension-derived safe content-type allowlist and `nosniff`, not the stored type. <!-- @impl: src/routes/storage/download.ts::buildContentDisposition --> <!-- @impl: src/routes/storage/download.ts::safeInlineContentType -->

<a id="body-limit"></a>
Oversized bounded API bodies fail before handler parsing. Storage declares 100-MiB bounds on `/upload/*` and 10-MiB on `/upload`; these upload-specific bounds do not cover every storage endpoint exempted by the global middleware. <!-- @impl: src/routes/storage/index.ts::maxSize = 100 * 1024 * 1024 --> <!-- @impl: src/routes/storage/index.ts::maxSize = 10 * 1024 * 1024 --> [REQ-SEC-009](../../sdd/spec/security.md#req-sec-009-input-validation-at-system-boundaries) and [Storage upload acceptance](storage-and-sync.md#req-stor-007-upload-and-preview-acceptance) retain their separate validation obligations; the global exception is not proof of a route-specific bound.

### Boundary and storage-policy acceptance

For [SEC-009/018/022](../../sdd/spec/security.md), inspect existing operator-authorized Integration records under private deployment-testing prerequisites. Record revision, route, authentication class, nonsecret case identity, result and observed effect. Missing controls/records are unavailable. These definitions authorize no requests, storage access, credential handling or mutations. Auth/CSRF rejection is not input-validation evidence.

| Contract | Required existing observation |
|---|---|
| SEC-009 validation | Starting from valid authorized Setup/upload cases, compare one invalid domain, email or origin at a time and malformed base64. Require structured validation errors before configuration/object writes, with matching UI rejection where applicable. Unrelated policy/auth guards cannot count as decoding rejection. |
| SEC-009 body limit | Compare authenticated schema-valid preferences bodies padded to 65,536 and 65,537 UTF-8 bytes: the larger returns 413, not parsing success or masked 500. An existing successful upload over 64 KiB with exact downloaded bytes establishes its separate upload limit. |
| SEC-018 representation | Inspect existing nonsecret preference/user/setup/stats records and retained legacy-session records against configured-key policy. Expected JSON/text lacks the encrypted envelope; a synthetic protected-secret record has one. Do not decrypt/export secrets, remove keys or create KV sessions after D1 migration. |
| SEC-022 raw ports | On one existing live lifecycle, correlate raw drain-port headerless and wrong-Bearer requests with 401 before server parsing, then normal DO-authenticated success with route processing. Public user-auth endpoints, another lifecycle or a mocked bearer are not substitutes. |

Raw-port credential use remains private-operator-owned; never copy it into browser requests or reports. A 401 alone does not establish parsing order. Missing reachability, safe access or parser observation leaves SEC-022 unqualified in the deployment. Its Implemented status and bounded host/DO tests do not establish deployed acceptance. Export-list assertions and absent records likewise do not prove SEC-018 storage representation.

### Push notification capabilities

Authenticated notification routes isolate enrollment to the current user, accept only bounded exact-shape subscriptions for reviewed HTTPS Push providers, and never return or log endpoint or encryption-key capability material. User deletion removes that user's enrollments. The public VAPID key is the only sender configuration returned to the browser; the private key remains deployment-only ([REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries)). <!-- @impl: src/routes/notifications.ts::app --> <!-- @impl: src/routes/notifications.ts::parsePushSubscription -->

The DO enriches fixed host events from its trusted Session record, bounds event and subscription fan-out, and sends through a cancellable provider budget. Only processed terminal outcomes are acknowledged; transient and timed-out outcomes remain eligible without exposing provider errors. Browser display accepts fixed payload fields and canonical same-origin session paths only ([REQ-SEC-024](../../sdd/spec/security.md#req-sec-024-agent-notification-delivery-trust-boundaries)). <!-- @impl: src/lib/push-sender.ts::sendAgentEventPushes --> <!-- @impl: src/container/container-metrics.ts::collectMetrics -->

### Notification device and deployment acceptance

For REQ-TERM-023/024/028/025/047/027/026 and REQ-SEC-023/024, combine the automated boundary suites with the native/browser observations below. These are procedures, not execution receipts. Use separately authorized disposable Integration identities, two same-owner sessions and a foreign-owner control. Repeat device cases on desktop, Android-class browsers and an installed iOS PWA; record browser/OS versions and outcome booleans only.

Reuse [Standard deployment](deployment.md#standard-deployment) for deployment acceptance and private [Shared settings](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/reference/core-settings.md) for sender identity management. This procedure authorizes no deployment, credential rotation, enrollment, user deletion, billing action or native agent execution. Missing approved controls leave that observation unexecuted. Never retain subscription endpoints, encryption keys, raw terminal output or credentials. Keep diagnostic logging OFF; automated synthetic log-capture assertions remain the privacy check.

| Contract | Action on separately authorized test state | Observable pass / fail |
|---|---|---|
| TERM-026 native producer | In terminal one, observe Claude's normal permission request in Standard/Pro and Classic/Herdr, then ordinary non-permission activity. Compare reviewed frame classification and focus-in/out across attach/detach using existing private observation controls, without retaining terminal bytes. | Permission produces only the reviewed `input-required` event; other Claude kinds produce none. Classic has no competing producer; Herdr uses fixed ingress. Focus bytes remain unchanged and detach synthesizes no focus-out. Any extra producer, unsupported event or focus mutation fails. |
| [TERM-023 delivery](../../sdd/spec/terminal.md#req-term-023-away-only-agent-notification-delivery); [TERM-024 Pi attention](../../sdd/spec/terminal.md#req-term-024-pi-native-terminal-notification-producer) | In Code and Vibe, trigger a validated questionnaire with a focused view, then with attached-away views. For detached views, use the enrolled push check below with a questionnaire. | Focus suppresses the alert. Attached-away views grant one local **Needs your input** alert; detached views use enrolled push with the same reason. No question content appears. |
| TERM-023 AC7; TERM-024 AC4 Goal blocks | In Code and Vibe, let an approved disposable Goal reach five stalled automatic runs with a focused view. In separate runs, reconnect or send benign input after the block. Verify the action preceded drain or provider pickup before counting those runs. Observe an enrolled device. | One producer event at the fifth stall, none earlier or on repeated settlement. Enrolled push shows **Goal blocked** without Goal content. No local grant. Retries may redeliver the same event. |
| TERM-025 enrollment; SEC-023 device isolation | In Settings, enable one approved device, repeat with an existing matching subscription and an owner-prepared stale-key state. Observe permission, worker readiness and registration completion. Disable separately; compare another device and the foreign-owner control. | Only the explicit switch requests permission. On appears only after authenticated registration; stale state is replaced. Disable removes server registration before local unsubscribe. Other devices/owners stay unchanged. Denied reads denied; granted without subscription reads off. Early on, reordered deletion or cross-owner effects fail. |
| TERM-047 AC4 permission guidance | Compare an already denied enrolled-capable profile with an iOS browser tab that is not installed. Open Settings without prompting for permission. | Denied permission shows site-settings guidance; the non-installed iOS tab shows Home Screen installation guidance. |
| TERM-025 unavailable; SEC-023 sender config | Compare owner-provided sender-absent and configured deployments using the authenticated config response and Settings. Inspect existing deployment metadata without revealing secret values. | Absent sender returns unavailable and omits the switch. Configured response contains only the public key; private key stays deployment-only. Secret/capability exposure or a permission prompt without the switch fails. All-or-none validation and value-free logs remain covered by OPS-013 automation and deployment acceptance. |
| TERM-023 global suppression and local grant | With two views of one session, keep one active and trigger an approved questionnaire. Repeat with both away, then return the granted view to active before display completes. Use existing event/display observations, not notification text inference. | An active view suppresses all devices. All-away grants one view display/confirmation. Late suppression cancels confirmation and undelivered fallback; a local display call may still follow notification-worker lookup. That race cannot prove display suppression. Duplicate grants, other-session effects or post-suppression fallback fail. |
| TERM-023 fallback; SEC-024 trusted display | With all originating views detached, trigger approved attention; separately use an existing unconfirmed local-display case. Observe Push on enrolled owner devices and the foreign control. Compare title/body/path with the trusted session and fixed reason. | Retained eligible events reach owner devices via authenticated drain. Only trusted session identity and fixed reason appear; no terminal prose, paths, tool data or arbitrary links appear. Foreign delivery or display-shaped drain enrichment fails. Parser, drain validation and recipient bounds retain automated coverage. |
| TERM-028 AC1–4 reconnect and classified input | Reconnect an unresolved away-only event first in a hidden view, then an active view. Separately send benign classified user input while events are pending, eligible and drained-unacknowledged, using existing controlled states. | Hidden attachment reconciles without clearing fallback eligibility. Active event-specific suppression cancels globally. Classified input cancels each unresolved away-only state. Attachment alone consuming an event or cancellation affecting another session fails. Already copied/provider-accepted delivery remains bounded pickup residue, not retractable delivery. |
| TERM-028 AC7 Vibe dialog settlement | Use the [packaged Host smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) for receipt and detached request checks. No hosted-device observation is claimed here. | A confirmed close on the original attachment clears only input alerts pending at dispatch. Incomplete replies and replaced attachments leave alerts intact. |
| TERM-027 display/navigation; SEC-024 canonical paths | Observe an approved retained duplicate delivery, then click notifications with two loaded same-owner sessions. Repeat with an existing app window and no app window. Compare the destination with the originating session, not merely the active tab. | Duplicate delivery visibly presents again. Click focuses/navigates only the loaded user-owned originating session at its exact same-origin canonical path. Wrong-session or cross-origin navigation fails. Invalid payload/version/absolute-target rejection remains automated; do not send unsafe live payloads to manufacture this observation. |
| TERM-023/028 lifetime and pickup residue; SEC-024 delivery | Compare existing session activity/deadline and generation observations before/after notification handling without user input. Observe retained expiry and an already-approved stopped-session case. Correlate accepted/cancelled event identity without retaining payloads. | Notifications never wake stopped containers, change generation, extend idle time or create history. Host eligibility expires after 15 minutes; provider pickup TTL is one hour. Only already copied/accepted delivery may survive cancellation as bounded residue. Unbounded retention or notification-driven activity fails. |

### Outbound email boundary

Interpolated email values are HTML-escaped. Provider calls have a ten-second timeout. The generic helper returns boolean failure; only callers that tolerate it keep their primary operation successful (for example, welcome delivery does not fail login). Public contact/waitlist routes await their provider send and surface non-2xx responses as 502 errors before success; authenticated contact-team returns retryable 503 on false delivery or exceptions. Failure logs may identify the recipient and provider error, but never include the email body.

### Governed-mode encryption regime

<a id="governed-mode--r2-sse-c-governance-trade-off"></a>
When operator encryption is configured and enabled for the bucket, eligible R2 objects use SSE-C ([REQ-SEC-005 AC1](../../sdd/spec/security.md#req-sec-005-r2-files-encrypted-at-rest-with-sse-c-when-operator-configures-an-encryption-key)). Migration may preserve independently verified empty objects under R2’s default at-rest encryption; large-object skips are documented separately in [storage migration](storage-and-sync.md#encryption-regime-alias). Governed Mode deliberately disables SSE-C so customer security tooling can inspect corporate-owned bucket data while Vault/KV secret encryption remains active. [AD91](../decisions/README.md#ad91-governed-mode-migration-is-a-verified-gated-chunked-state-machine-replace-copy-not-a-boolean-marker-lazy-reconcile) owns the current gated, chunked, verified migration; AD89 remains superseded history. Mixed-regime reads, writer gates, verification, and recovery are mandatory during transition.

## Browser and Proxy Boundaries

<a id="security-headers"></a>
### Default response headers

The Worker's global Hono middleware applies HSTS, content-type protection, framing, referrer, permissions, and the non-document CSP to routed responses, including validation and security errors. <!-- @impl: src/index.ts::app.use -->

Early responses built outside the Hono pipeline use `withSecurityHeaders`; route-specific callers may select a narrower CSP or same-origin framing policy. Current literal values remain source-owned by the Worker rather than duplicated into policy files. <!-- @impl: src/index.ts::withSecurityHeaders -->

### Framing exceptions

Vault/SilverBullet and Browser IDE require narrowly scoped framing/proxy behavior inside the authenticated Codeflare application. Exceptions are path-specific and do not relax default public document framing. Validation failure still receives the security-header set.

<a id="code-server-supply-chain-and-reverse-proxy-boundary"></a>
### Browser IDE proxy boundary

Public workspace selectors are rejected independently by Worker and host. Only the private loopback root request receives the fixed workspace. This constrains browser navigation, not terminal/trusted-extension filesystem access. The package is pinned and image-verified without patching code-server/Code OSS or Anthropic's official extension.

Unlike normal IDE proxy responses, the [Worker-only standalone recovery document](api-reference.md#browser-ide) denies framing and uses a nonce-restricted script. The recovery request uses the existing IDE authentication, tier and ownership checks and requires a query-free, non-WebSocket GET with `Sec-Fetch-Site: same-origin`. The Worker does not forward it to the container. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> <!-- @impl: src/index.ts::withSecurityHeaders -->

### Pi Chat proxy boundary

The Worker admits the exact same-origin session prefix only for an authenticated owner of an eligible running Classic Pi Terminal session. The DO forwards through the existing private port and bearer without a Start or Terminal keepalive. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: src/container/index.ts::forwardExisting --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (REQ-AGENT-272 AC5: keeps an owned app fetch passive while preserving the exact scoped path, query, and canonical browser origin) -->

The Host rechecks generation and gates stock HTTP and WebSocket requests by current attachment and writer state. A retired attachment cannot acquire a writer even after returning to the same transcript. Passive routing cannot change the selection. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

The stock listener binds only to loopback and the daemon binds to its private runtime socket, as checked by the [packaged services smoke](../../scripts/ci/smoke-pi-web-services.mjs). Browser credentials and untrusted forwarding metadata are not passed to them, and the scoped same-origin frame does not relax public or IDE framing. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> This is a boundary on managed browser requests, not a sandbox for Pi commands or the user's own shell. [REQ-AGENT-272 AC5](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) owns the user-visible fence.

Under [REQ-SEC-025](../../sdd/spec/security.md#req-sec-025-pi-chat-response-restrictions), successful responses retain upstream CSP and add `frame-ancestors 'self'`, or `'none'` if the Host-normalized frame option is `DENY`. Errors with upstream CSP keep it and add `frame-ancestors 'none'`. Errors without upstream CSP, including Worker-generated errors, use the default `default-src 'none'` and `X-Frame-Options: DENY` headers. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @impl: src/index.ts::dispatch --> <!-- @impl: src/index.ts::withSecurityHeaders -->

The [packaged Host smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) injects multiple CSP policies and conflicting frame options into a stock response to check Host forwarding and normalization to `DENY`. It does not establish stock defaults or browser enforcement.

<a id="browser-ide-user-extensions"></a>
### User-installed Browser IDE extensions

A user-installed extension is arbitrary root-capable code inside the session container. Pinned code-server also exposes proposed APIs broadly and disables VSIX signature verification; Open VSX over TLS is the v1 transport boundary. Before an extension identity is first persisted or any unacknowledged restored intent can execute, the workbench requires one durable warning acknowledgement ([REQ-IDE-038](../../sdd/spec/browser-ide.md#req-ide-038-extension-warning-acknowledgement)). Managed `extensions.allowed` deliberately supplies the same wildcard allowance to fresh installation and lazy restoration; it neither replaces nor weakens a stricter code-server operator policy ([REQ-IDE-040](../../sdd/spec/browser-ide.md#req-ide-040-user-extension-allowance-policy)).

Persistence stores only the validated 64 KiB intent manifest: lowercase IDs, exact versions, optional audit metadata, and bounded contributed global settings. It stores no VSIX/extracted bytes, extension/global/workspace storage, SecretStorage, Accounts, enablement, keybindings, snippets, or secondary downloads. Malformed or redirected content fails closed and remains unchanged. Pi, Claude, welcome, and unsupported base inventories remain image-owned; user directories exist only under writable `/run/codeflare/openvscode/data/extensions`. Whole-file R2 convergence remains newest-wins, so simultaneous sessions are not serialized. [REQ-IDE-036](../../sdd/spec/browser-ide.md#req-ide-036-persistent-user-managed-extensions), [REQ-IDE-037](../../sdd/spec/browser-ide.md#req-ide-037-lazy-extension-restoration), and [AD132](../decisions/README.md#ad132-user-extensions-are-a-bounded-manifest-over-an-immutable-base-inventory) own this accepted boundary.

<a id="browser-ide-native-agents"></a>
### Unsandboxed native agents

Terminal Pi, panel Pi, and Claude IDE agents run with owner-approved broad container capability. A native Pi Inline Chat turn is narrower: the same serialized IDE process temporarily exposes only the owned result tool and current Inline turn suffix. The OpenAI Chat Completions and Responses boundaries force that exact tool and disable parallel calls. The host binds the result to its active generation and validates edit outcomes before controller-owned Keep/Close; no-change outcomes invoke no text-edit method.

Settlement restores the exact unrestricted panel tool set, and malformed or duplicate state fails closed. Credentials, IDE configuration projection, and public routing remain constrained, but a compromised trusted panel agent can still act with its legitimate session capabilities. [Browser IDE requirements](../../sdd/spec/browser-ide.md), [AD127](../decisions/README.md#ad127-native-inline-chat-uses-proposal-only-pi-turns-and-host-owned-text-edits), [AD128](../decisions/README.md#ad128-inline-review-lifecycle-belongs-to-the-pinned-controller), and [AD135](../decisions/README.md#ad135-inline-chat-requires-one-host-correlated-result) own the split contract. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::constrainInlineOpenAiPayload --> <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) -->

## Abuse and Resource Controls

<a id="rate-limiting"></a>
### HTTP and WebSocket limits

Rate limiters use authenticated user/session identity where available, bounded in-memory fallback where defined, and route-specific responses/headers. WebSocket connection limits exclude retryable stopped-container outcomes from budget consumption. Exact values belong to the [API Reference](api-reference.md). The terminal-upgrade limiter currently returns an empty `429` with `Retry-After`; the HTTP limiter supplies the common error body and advisory headers. These distinct wire responses are recorded in [REQ-SEC-007](../../sdd/spec/security.md#req-sec-007-rate-limiting-infrastructure).

General resource-protection limiters may degrade open on KV failure to preserve availability; security-sensitive limiters selected under [AD66](../decisions/README.md#ad66-security-sensitive-rate-limiters-fail-closed-on-kv-outage) fail closed. Every new limiter must explicitly choose and test its failure posture rather than inherit one silently.

<a id="websocket-rate-limit-req-sec-007"></a>
### WebSocket boundary

WebSocket upgrades authenticate and validate route/session ownership before forwarding. Non-exempt private host upgrades require the lifecycle bearer. Legacy health/activity upgrade paths remain auth-exempt before being rejected as unsupported; this grants no accepted socket. Malformed/unknown control frames do not become privileged input; payload and connection bounds fail predictably.

### Stress-test bypass

Only exact `STRESS_TEST_MODE=active` activates the integration bypass and warning. SaaS plus stress is invalid; the shared Worker entry returns 503 before API, static-asset or WebSocket dispatch rather than silently disabling production limits. This mode is for prepared integration targets only; [CI/CD — Load testing](ci-cd.md#load-testing) owns execution safety. That operational restriction does not implement the missing AD68 service-auth hostname/environment gate.

### Session limits are not a security boundary

Per-user session admission is best effort: an owner-scoped D1 query counts workload-owning transitional states before later lifecycle admission, without an atomic reservation. Simultaneous starts can exceed the nominal limit. [Session Lifecycle](container.md#session-lifecycle) owns admission semantics, Billing owns the resource/cost consequence, and deployment `max_instances` is the separate platform ceiling. <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits -->

## Supply-chain Controls

### Artifact identity

Governed dependencies/actions/images are pinned through their owning lock/manifest/workflow. Exact-tree checks, dependency review, static analysis, generated-artifact coherence, SBOM/provenance, and keyless release signing make the reviewed source and promoted artifact traceable. The sharp/libvips remediation floors are enforced by the owning root and deployment Wrangler manifests and locks ([REQ-OPS-054](../../sdd/spec/operations.md#req-ops-054-committed-npm-runtime-lock-integrity)). Workflow procedure belongs to [CI/CD](ci-cd.md).

### Managed curation signing and repository credentials

The private curation build job is read-only. Only its publication job receives release-write permission, and only its signing step receives the Ed25519 private PEM, scoped to the dedicated `managed-seed-production` GitHub environment. Approval rules on that environment are deployment configuration, so the workflow does not assume they are present. Production workflow acceptance is defined by [REQ-AGENT-148](../../sdd/spec/agents.md#req-agent-148-protected-managed-release-publication).

The matching raw 64-hex public key is non-secret verification material. Codeflare Setup stores only that public key and an AES-256-GCM-encrypted repository-scoped read PAT. A replacement key is selected only after its signed release verifies without rolling back or conflicting with the active sequence; failure preserves the prior trust boundary. Neither value enters a user bucket or container. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment -->

The Worker strips GitHub authorization before the single allowlisted asset redirect, verifies immutable GitHub asset digests before signature validation, and accepts company-extension metadata in the Browser IDE only when its release digest matches the Worker-applied digest transported to that container. Registry ID/version/platform metadata is not treated as byte identity: each active company requirement is reinstalled from its exact signed size- and SHA-256-verified VSIX, and temporary bytes are deleted. <!-- @impl: src/lib/remote-curation.ts::downloadManagedAsset --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions -->

Under [REQ-IDE-042](../../sdd/spec/browser-ide.md#req-ide-042-additive-company-extension-reconciliation), removed company IDs are uninstalled before personal restoration; failures remain company-protected, are reported, and retry later. Fresh users fail closed when enabled curation has no verified cache; already-applied users may continue from their last verified state during a transient outage. <!-- @impl: src/routes/container/lifecycle.ts::default --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence -->

<a id="container-image-scanning-req-sec-011"></a>
### Container image vulnerability gate

Fresh images are scanned for HIGH/CRITICAL findings with a locked Trivy binary; scan and SBOM traversal run concurrently against isolated Trivy cache copies, but the bounded verdict still gates push. <!-- @impl: .github/workflows/container-image.yml::image -->

Fixable findings have two reviewed exception paths. Trivy first applies CVE-level suppressions from [`.trivyignore`](../../.trivyignore); each matches that CVE across scanner targets. The Go stdlib batch carries adjacent scope, impact, and removal rationale. <!-- @impl: .github/workflows/container-image.yml::image -->

The Dockerfile owns the patched GitHub CLI, rclone source and Go/compress pins, the follow-redirects overlay, and the Debian libexpat1 floor (`2.5.0-1+deb12u5`). Packaged smoke follows a local redirect through the installed overlay and checks the Debian floor. See [image definitions](../../Dockerfile) and [packaged smoke](../../scripts/ci/smoke-openvscode-sidebar-image.mjs). <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime -->

The image rebuilds lazygit from commit/checksum-pinned source with the Dockerfile’s Go toolchain and vendored dependencies instead of using the upstream binary; exact-head image build, scan and deployment verification remain required. <!-- @impl: Dockerfile::LAZYGIT_VERSION --> No new suppression is added. The owner's existing CVE-2026-111943 exception, renewed on October 29, 2026, expires automatically on November 5, 2026. Its CVE-wide scope accepts residual CLI-process risk, not proof of unreachability; retire it after the fixed artifact is qualified. See [image pins](../../Dockerfile).

The image-wide CVE-2026-111181 (body-parser) exception, renewed November 2, expires November 9, 2026. The CVE-2026-109869 (undici) and CVE-2023-54404 (zod) exceptions expire independently on November 2, 2026. These accept reachable process-crash and resource-exhaustion risks rather than claiming remediation; expired entries are not current waivers. See [image pins](../../Dockerfile) and [expiry and scope](../../.trivyignore). Fresh scanning and deployment are still required.

The required runtime security floors are `libpcre2-8-0` at `10.42-1+deb12u2`, `libde265-0` at `1.0.11-1+deb12u3`, `libevent-core-2.1-7` at `2.1.12-stable-8+deb12u1`, and `libgit2-1.5` at `1.5.1+ds-1+deb12u2`. A runtime below any floor fails before image push under [REQ-SEC-011](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy).

The runtime image requires Debian Bookworm’s `libtiff6` at `4.5.0-6+deb12u5` or newer for [CVE-2026-12912](https://security-tracker.debian.org/tracker/CVE-2026-12912) and [CVE-2026-52490](https://security-tracker.debian.org/tracker/CVE-2026-52490). The build and packaged smoke check the installed version. <!-- @impl: Dockerfile::4.5.0-6+deb12u5 --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime -->

The image also requires `librsvg2-2` and `librsvg2-bin` at `2.54.7+dfsg-1~deb12u2` or newer to address CVE-2026-96889 ([REQ-SEC-011 AC3](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy)). The scan remains required before publication ([REQ-SEC-011 AC4](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy)).

The image requires Debian Bookworm's `libzstd1` at `1.5.4+dfsg2-5+deb12u1` or newer for [CVE-2026-124851](https://security-tracker.debian.org/tracker/CVE-2026-124851). The build rejects an older version before scanning or publishing the image ([REQ-SEC-011 AC3](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy)). <!-- @impl: Dockerfile::1.5.4+dfsg2-5+deb12u1 -->

The [image build](../../Dockerfile#L289-L292) requires `libpam-modules`, `libpam-modules-bin`, `libpam-runtime`, and `libpam0g` at `1.5.2-6+deb12u3` or newer (CVE-2025-6020). <!-- @impl: Dockerfile::1.5.2-6+deb12u3 --> The build removes pip and its bootstrap wheel only from Graphify’s uv-managed interpreter: pip vendors the affected setuptools `70.3.0` (CVE-2025-47273) independently of standalone setuptools. Debian system and virtual-environment pip remain available under [REQ-OPS-172](../../sdd/spec/operations.md#req-ops-172-bundled-python-packaging-tools). <!-- @impl: Dockerfile::uv pip uninstall --> <!-- @impl: Dockerfile::Private Python still ships pip --> <!-- @impl: Dockerfile::ensurepip/_bundled --> [REQ-SEC-011 AC3](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy) governs refusal to publish; [AC4](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy) requires scanning before registry push.

For [CVE-2026-150246](https://security-tracker.debian.org/tracker/CVE-2026-150246), both the image build and packaged smoke require Debian Bookworm’s `login` and `passwd` at `1:4.13.1+dfsg1-0+deb12u1` or newer. Neither package has a scan exception. <!-- @impl: Dockerfile::CVE-2026-150246 --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime -->

The image requires Debian Bookworm’s fix for [CVE-2026-53613](https://security-tracker.debian.org/tracker/DLA-4976-1): `bsdutils` at `1:2.38.1-5+deb12u4` or newer and the seven other installed util-linux binaries at `2.38.1-5+deb12u4` or newer. These packages have no scan exception. <!-- @impl: Dockerfile::CVE-2026-53613 -->

The executable validator then accepts only its separately listed exact vulnerability/package/path/PURL tuples and fails on unexpected, missing, duplicate, drifted, or expired identities. Dated scan occurrences belong to CI evidence rather than current policy. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult -->

The Browser IDE uses an integrity-verified `tar` 8.2.3 overlay for [CVE-2026-162048](https://github.com/advisories/GHSA-qxp6-2fh7-hvwj) and [CVE-2026-162092](https://github.com/advisories/GHSA-q6pp-gp3x-fc7h). Packaged smoke checks that exact version and an archive round trip before scanning. Neither finding is excepted. <!-- @impl: Dockerfile::IDE_TAR_OVERLAY_VERSION --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyNodeTarRuntimes -->

The image installs the same SHA-512-verified `ws` 8.23.4 in code-server and its embedded editor for CVE-2026-162250 through CVE-2026-162253. Packaged smoke checks the version and loads `WebSocketServer` from each runtime. No `ws` exception covers these findings. <!-- @impl: Dockerfile::CODE_SERVER_WS_VERSION --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime -->

The separate npm `tar` exception expires **January 7, 2027 at 00:00 UTC**. Until then the gate accepts only the 21 listed HIGH findings for npm’s bundled `tar` 7.5.24 at its exact package path. These include [CVE-2026-140229](https://github.com/advisories/GHSA-9239-v992-p74f) (memory-exhaustion denial of service, fixed in `tar` 8.0.0), CVE-2026-140230 and CVE-2026-140231. npm and pacote still use the stream APIs removed in `tar` 8. The exception accepts residual risk during npm archive handling; it does not fix those vulnerabilities. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult -->

[CVE-2026-140242](https://github.com/advisories/GHSA-ph3c-p786-j4rp) lists 7.5.24 as the first patched version; the npm pin matches it, but a fresh image scan must confirm the result. That CVE is not excepted. Remove the exception once a compatible fixed npm runtime is available. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult -->

[CVE-2026-140118](https://github.com/advisories/GHSA-343g-5v7x-x325) and [CVE-2026-140119](https://github.com/advisories/GHSA-5qxq-cgm8-6j7r) use the same exact npm path, version, severity, and expiry. Both advisories first list `tar` 8.0.0 as fixed; current npm still declares `tar` 7.x. Other copies and findings remain gated.

The [image pins](../../Dockerfile) and owning manifests enforce Debian security floors, rclone's verified build toolchain, the MCP dependency closure and the integrity-pinned IDE shell-quote overlay. Before scanning or push, packaged-image smoke loads that exact shell-quote copy and verifies its version and an argument quote/parse round trip. These target the observed findings without weakening the vulnerability gate; successful image scanning remains required. See [image pins](../../Dockerfile) and [runtime locks](../../preseed/agents/pi/package-lock.json). <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyShellQuoteRuntime -->

CVE-2026-78667 and CVE-2026-97031 are owner-authorized, image-wide exceptions for Go server-path findings. The earlier rationale covered upstream `gh` and LazyGit binaries. The image now builds both from source and verifies embedded Go 1.27.5. <!-- @impl: Dockerfile::gh-builder --> <!-- @impl: Dockerfile::lazygit-builder -->

Go 1.27.5 exceeds the fixed version for these rebuilt CLIs, but the [CVE-level exceptions](../../.trivyignore) apply across scanner targets. Before retiring either entry, run a fresh candidate-image scan that does not mask these two findings. Verify absence across targets, including package metadata; investigate any remaining occurrence. Reassess if a Go server is introduced.

Historical CVE-retirement receipts remain in Git and Actions; they are not current scanner results.

<a id="dependabot-audit--2026-10-18"></a>
### Dependency audit interpretation

Patched declarations and locks do not establish fresh image validation or default-branch alert closure. Compare the active artifact and default branch with the patched dependency before claiming either outcome. Earlier alert inventories remain in [Git history](https://github.com/nikolanovoselec/codeflare/blob/911196bc525c5ad9ab7ecf86480f3113b408a48c/documentation/lanes/security.md#dependabot-audit--2026-10-18), not a current security certification.

Separately, [basic-ftp CVE-2026-102990](https://github.com/advisories/GHSA-c475-qrg2-pj4r) affects versions through 6.2.0, fixed in 6.2.1. The image now pins the Dockerfile’s integrity-verified overlay for code-server's bundled copy; packaged smoke checks the version and FTP parsing through its installed get-uri consumer. <!-- @impl: Dockerfile::BASIC_FTP_VERSION --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime --> The former 5.3.1 exception is removed, not renewed or globally ignored: its absence is expected and recurrence fails; missing active npm `tar` findings still require exception retirement or re-review. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult --> Source changes do not repair already-running images; exact-head CI, a fresh image scan and separately authorized deployment remain required. Historical Dependabot closure covers different advisories and does not establish this repair.

<a id="keyless-source-release-identity"></a>
### Release identity alias

Eligibility, deterministic archives, checksums, Sigstore bundles, and provenance are owned by [CI/CD — Keyless release signing](ci-cd.md#keyless-release-signing). Security owns the requirement that identity and reachability checks fail closed.

## Accepted Exceptions and Residual Risks

<a id="security-hardening-pre-launch-review"></a>
| Exception / residual risk | Current decision | Owner / review signal |
|---|---|---|
| AD68 service-auth environment/host restrictions absent | Accepted but unimplemented; privileged secret grants automation admin | Security/Auth; issue #130 |
| Trusted session agents are unsandboxed | Required for engineering work; boundary is the session/container/provider scope | Product/security review on capability expansion |
| Optional encryption key permits covered plaintext fallback | AD32 compatibility; critical warning, Vault unavailable | Operator/configuration; production readiness |
| Strict-egress policy read is uncertain | Retain strict transport; only confirmed absent/`inactive` permits OFF in Enterprise | Enterprise operations |
| `PROTECTED_PATHS` empty | Bucket authority is the isolation boundary | Storage/security review if in-container trust changes |
| General rate-limit KV failure may degrade open | Resource/cost exposure, not authentication bypass | Owning route/Billing |
| Concurrent session cap is best effort | Nominal limit can overrun | Billing/Operations; issue #880 tracks Enterprise simplification |
| Scanner/advisory coverage incomplete ([REQ-SEC-011](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy)) | Layered checks plus reviewed CVE-level and exact-tuple exceptions | CI/Security review on new findings |

<a id="static-analyzer-false-positives"></a>
Static-analysis dispositions require a concrete source boundary and rationale. Suppressions remain adjacent to the finding and must be revisited when the guarded code or analyzer rule changes; historical alert counts are not current policy.

<a id="graceful-shutdown"></a>
Durability during teardown is owned by [Storage & Sync](storage-and-sync.md#manual-sync-triggers-req-stor-015) and [Container](container.md). Security treats unconfirmed final drain as integrity/availability exposure but does not duplicate the lifecycle procedure.

## Verification and Source Map

Exhaustive SDD status remains in `sdd/spec/security.md` and related domains. Partial requirements remain Partial; this map does not convert them into completed coverage.

| Control family | Requirements / decisions | Implementation | Evidence |
|---|---|---|---|
| Authentication and authorization | [REQ-SEC-001](../../sdd/spec/security.md#req-sec-001-authenticated-endpoints-reject-unauthenticated-requests), [Authentication requirements](../../sdd/spec/authentication.md) | `src/lib/access.ts`, auth middleware | access/auth route suites |
| Credential containment | [REQ-SEC-002](../../sdd/spec/security.md#req-sec-002-api-tokens-never-enter-containers), [Models & Routing requirements](../../sdd/spec/models-and-routing.md), [Agent requirements](../../sdd/spec/agents.md) | container env and interception registry | containment/interceptor suites |
| Container bearer | [REQ-SEC-012](../../sdd/spec/security.md#req-sec-012-container-auth-token-per-do-lifecycle), [REQ-SEC-022](../../sdd/spec/security.md#req-sec-022-container-proxy-bearer-validation) | host auth check and proxies | host HTTP/WS auth suites |
| Encryption | [REQ-SEC-005](../../sdd/spec/security.md#req-sec-005-r2-files-encrypted-at-rest-with-sse-c-when-operator-configures-an-encryption-key), [AD32](../decisions/README.md#ad32-encryption_key-is-optional), [AD91](../decisions/README.md#ad91-governed-mode-migration-is-a-verified-gated-chunked-state-machine-replace-copy-not-a-boolean-marker-lazy-reconcile) | KV crypto, R2 SSE, migration engine | crypto/migration suites |
| Headers/input/body | [REQ-SEC-008](../../sdd/spec/security.md#req-sec-008-security-headers-on-every-response), [REQ-SEC-009](../../sdd/spec/security.md#req-sec-009-input-validation-at-system-boundaries) | Worker header/input boundaries | header/validation/fuzz suites |
| Rate limits | [REQ-SEC-007](../../sdd/spec/security.md#req-sec-007-rate-limiting-infrastructure), [REQ-SEC-019](../../sdd/spec/security.md#req-sec-019-per-endpoint-rate-limit-policy), [AD66](../decisions/README.md#ad66-security-sensitive-rate-limiters-fail-closed-on-kv-outage) | rate-limit middleware/routes | limiter and stress-bypass suites |
| Push notification capabilities | [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries), [REQ-SEC-024](../../sdd/spec/security.md#req-sec-024-agent-notification-delivery-trust-boundaries) | notification routes, Push sender, metric-drain orchestration | route, sender, drain, and service-worker suites |
| Supply chain | [REQ-SEC-011](../../sdd/spec/security.md#req-sec-011-container-image-scanned-for-cves-before-deploy), [Operations requirements](../../sdd/spec/operations.md) | workflows and exact exception validator | host/workflow contracts, CI receipts |
| Browser IDE residual boundary | [Browser IDE requirements](../../sdd/spec/browser-ide.md), [AD114](../decisions/README.md#ad114-native-pi-chat-and-the-official-claude-extension-own-editor-integration), [AD127](../decisions/README.md#ad127-native-inline-chat-uses-proposal-only-pi-turns-and-host-owned-text-edits) | package/proxy/config preparation and inline proposal gate | Browser IDE package/image suites; Partial/manual states remain in the linked requirements |

<!-- Preserved source-evidence anchors for the controls summarized above. -->
<!-- @impl: .github/workflows/sign-release.yml::sign -->
<!-- @impl: Dockerfile::CODE_SERVER_VERSION -->
<!-- @impl: Dockerfile::CODE_SERVER_SHA256 -->
<!-- @impl: entrypoint.sh::_openvscode_launch_once -->
<!-- @impl: entrypoint.sh::_openvscode_prepare_agent -->
<!-- @impl: host/src/request-router.ts::createRequestHandler -->
<!-- @impl: host/src/upgrade-dispatcher.ts::createUpgradeDispatcher -->
<!-- @impl: host/src/vscode-proxy.ts::projectVscodeWorkbenchWorkspace -->
<!-- @impl: host/src/vscode-proxy.ts::vscodeUpstreamPath -->
<!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate -->
<!-- @impl: openvscode/agent-sidebar/src/package-extension.ts::stageSidebarExtension -->
<!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime -->
<!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::buildNativePiPrompt -->
<!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost -->
<!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::canonicalWorkspaceFilePath -->
<!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::collectNativePiPromptInput -->
<!-- @impl: openvscode/agent-sidebar/src/process-generation.ts::reapSidebarGeneration -->
<!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings -->
<!-- @impl: openvscode/claude/managed-settings.mjs::buildManagedSettings -->
<!-- @impl: openvscode/claude/managed-settings.mjs::buildOpenVscodeSettings -->
<!-- @impl: openvscode/claude/managed-settings.mjs::buildPiOpenVscodeSettings -->
<!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::prepareOfficialClaudeIde -->
<!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::prepareSidebarConfig -->
<!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::writeOpenVscodeProfileState -->
<!-- @impl: preseed/agents/pi/extensions/sidebar-approval.ts::sidebarApproval -->
<!-- @impl: preseed/agents/pi/package-lock.json::"node_modules/undici" -->
<!-- @impl: preseed/npm-tools/package-lock.json::"node_modules/undici" -->
<!-- @impl: scripts/browser-ide-ui-state.py::capture -->
<!-- @impl: scripts/ci/sign-release.sh::validate_release_source -->
<!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::main -->
<!-- @impl: scripts/ci/validate-trivy-result.mjs::REVIEWED_FINDINGS -->
<!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult -->
<!-- @impl: src/index.ts::withSecurityHeaders -->
<!-- @impl: src/lib/access.ts::getUserFromRequest -->
<!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt -->
<!-- @impl: src/lib/kv-crypto.ts::getOrImportKey -->
<!-- @impl: src/routes/github-auth.ts::Set-Cookie = HttpOnly; Secure; SameSite=Lax -->
<!-- @impl: src/routes/vault/index.ts::handleVaultRequest -->
<!-- @impl: src/routes/vscode.ts::handleVscodeRequest -->
<!-- @test: host/__tests__/trivy-exception-gate.test.js (rejects p7zip RCE findings without a reviewed exception) -->
<!-- @test: host/__tests__/trivy-exception-gate.test.js (rejects retired Pi findings after the runtime upgrade) -->

## Immutable Managed Resources ([REQ-ENTERPRISE-028](../../sdd/spec/security.md#req-enterprise-028-managed-resource-request-classification))

Enterprise protected modes enforce persistence at `EgressController`, immediately before the exact user-bucket request is signed with its scoped credential. The Worker verifies `.codeflare/managed-paths.json` against the applied release, mode, and SHA-256 digest; exact managed and retired paths are denied in `immutable`, and derived resource roots are additionally denied in `exclusive`. Storage API mutations use the same verified policy. Policy decision logs retain only operation class, digest and path/bucket hash prefixes, request ID, and reason; they exclude raw object keys, bucket names, credentials, and policy bytes. Container policy copies and rclone filters are liveness aids only and cannot authorize writes.

[Managed-resource persistence modes](storage-and-sync.md#managed-resource-persistence-modes) owns the complete Mutable, Immutable, Exclusive, release-delta, retirement, and custom-file behavior. Admission and transport follow [REQ-ENTERPRISE-027](../../sdd/spec/security.md#req-enterprise-027-managed-resource-admission-and-transport), Egress follows [REQ-ENTERPRISE-029](../../sdd/spec/security.md#req-enterprise-029-managed-resource-egress-enforcement), and Storage follows [REQ-ENTERPRISE-030](../../sdd/spec/storage.md#req-enterprise-030-managed-resource-storage-enforcement). See [AD147](../decisions/README.md#ad147-active-managed-resource-policy-supersedes-provenance-ownership).

<a id="adding-a-new-rate-limiter"></a>
<a id="admin-elevation-via-access-group-enterprise"></a>
<a id="browser-ide-native-agents-req-ide-005-req-ide-006-req-ide-007-req-ide-008-req-ide-009-req-ide-010-req-ide-011-req-ide-013-req-ide-014-req-ide-017-req-ide-019-req-ide-020-req-ide-021-req-ide-022"></a>
<a id="browser-ide-rate-limit-req-ide-001--req-sec-007"></a>
<a id="browser-ide-response-headers"></a>
<a id="container-image-scanning"></a>
<a id="content-disposition-hardening"></a>
<a id="github-token-containment"></a>
<a id="input-validation-atob"></a>
<a id="key-generation-and-setup"></a>
<a id="kv-encryption-aes-256-gcm-via-web-crypto-api"></a>
<a id="native-agent-browser-notifications-req-term-023-req-term-024"></a>
<a id="path-traversal-prevention-req-sec-010"></a>
<a id="protected-r2-paths"></a>
<a id="r2-sse-c-encryption"></a>
<a id="session-limits-req-sub-013"></a>
<a id="transparent-kv-migration-req-sec-006"></a>
<a id="vault-editor-rate-limit-req-vault-005--req-sec-007"></a>
<a id="what-gets-encrypted"></a>
<a id="specification-coverage"></a>
## Related Documentation

- [Security Policy](../../SECURITY.md) — reporting and supported versions
- [Authentication](authentication.md) — identity and sessions
- [Billing](billing.md) — quota/session-limit failure posture
- [Container](container.md) — runtime supervision and teardown
- [Storage & Sync](storage-and-sync.md) — persistence and encryption-regime recovery
- [CI/CD](ci-cd.md) — workflow and release procedure
- [CI/CD security probes](ci-cd.md#security-probes) — methodology and immutable observations
- [Architecture](architecture.md) — trust/component boundaries
