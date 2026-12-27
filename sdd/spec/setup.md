<a id="setup"></a>
# Setup & Administration

First-time setup wizard, deployment modes, custom domain configuration, bootstrap recovery, and routine Administration editing. Setup orchestrates provisioning; Administration owns mode-aware configuration reads, bounded Environment edits, and the operator-facing shell.

**Domain owner:** Worker (src/routes/setup/, src/routes/admin/), Cloudflare API integration, Administration web UI

### Key Concepts

| Concept | Definition |
|---------|-----------|
| Setup Wizard | A multi-step provisioning endpoint that creates all required Cloudflare resources (R2 credentials, DNS, Access apps, Turnstile) from a single API call |
| Deployment Mode | One of three runtime configurations: Default (CF Access auth), Onboarding (CF Access + public waitlist), or SaaS (GitHub OAuth + self-serve subscriptions) |
| NDJSON Streaming | The progress reporting format used by the setup endpoint -- each line is a self-contained JSON object with step name and status, ending with a `done: true` completion object |

### Out of Scope

- **Multi-region deployment** -- Codeflare deploys to a single Cloudflare Worker. No multi-region failover, geo-routing, or region-aware configuration in the setup wizard.
- **Automated scaling configuration** -- Container instance limits and resource tiers are set via GitHub Actions variables, not through the setup wizard. No auto-scaling policies.
- **Routing authority** -- Models & Routing owns model/profile identity, verification authority, runtime translation, and route eligibility; the records here retain the administrative editing and presentation contracts.
- **Identity, enforcement, and persistence authority** -- Authentication owns principal authentication and authorization; Security owns enforcement and strict egress; Storage owns storage isolation and mutation guarantees. Bootstrap and Administration editing do not replace those owners.

### Domain Dependencies

| Domain | Dependency |
|--------|-----------|
| Authentication | Setup wizard creates CF Access applications, groups, and policies; configures GitHub OAuth client in SaaS mode |
| Security | Turnstile CAPTCHA widget provisioned during setup for onboarding and SaaS landing pages; rate limiting on setup endpoints |
| Models & Routing | AI Gateway routing, immutable profiles, verification authority, and runtime eligibility |
| Storage | Managed-resource reconciliation and protected storage mutations |

---

### REQ-SETUP-001: First-time setup requires zero pre-configuration

**Intent:** A freshly deployed Codeflare instance must be configurable through the setup wizard without any prior manual setup of authentication, DNS, or storage.

**Applies To:** Admin

**Acceptance Criteria:**

1. Before setup completes, the setup-configure endpoint is publicly accessible (no authentication required). <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-001 AC1: POST /api/setup/configure is publicly accessible when setup:complete is not set in KV) -->
2. The deployer needs only a Cloudflare API token configured as a Worker secret; no other pre-configuration is required. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (Setup AC Coverage) -->
3. The Cloudflare API token is read from a Worker environment binding, not from the request body. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-001 AC3: CLOUDFLARE_API_TOKEN is read from environment binding not from request body) -->
4. The setup wizard provisions all necessary Cloudflare resources (R2 credentials, DNS records, Access applications, Turnstile widgets) from scratch. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-001 AC4: setup wizard creates R2 credentials, DNS records, and Access app resources) --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (configure provisions conditional Turnstile state and emits its ordered slot before finalization) -->
5. The setup-status endpoint is public before and after setup. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-001 AC5: GET /api/setup/status is always public and returns configured, customDomain, saasMode shape) --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-001 AC5: GET /api/setup/status returns customDomain when setup is complete) -->
6. Setup status returns the configured flag, optional custom domain, and SaaS, Enterprise and Onboarding mode flags. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-001 AC5: GET /api/setup/status is always public and returns configured, customDomain, saasMode shape) --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-001 AC5: GET /api/setup/status returns customDomain when setup is complete) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (REQ-SETUP-001 AC5: returns onboarding mode from the deployment flag) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /status returns enterpriseMode:true when ENTERPRISE_MODE=active) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /status returns enterpriseMode:false when the flag is unset (regression)) -->

**Constraints:**

- The pre-setup public window is intentionally open ([AD10](../../documentation/decisions/README.md#ad10-bootstrap-window-pre-setup-endpoints-csrf-and-worker-name-derivation)).
- Rate limiting and a short exposure window mitigate the open-endpoint risk.

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [setup-ac-coverage.test.ts](../../src/__tests__/setup-ac-coverage.test.ts)

**Status:** Implemented

---

### REQ-SETUP-002: Setup wizard configures domain, auth, R2 credentials, and Turnstile

**Intent:** A single Setup configuration request provisions all required Cloudflare resources and stores the resulting configuration in Workers KV.

**Applies To:** Admin

**Acceptance Criteria:**

1. The request body includes the custom domain, the user allowlist, the admin allowlist (subset of users), and an optional origin allowlist. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC1: request body requires customDomain (valid domain), allowedUsers (non-empty email array), adminUsers (non-empty email array, subset of allowedUsers)) -->
2. All fields are validated synchronously before streaming starts; invalid input is rejected with a 400 error. <!-- @impl: src/lib/request-helpers.ts::parseJsonBody --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (Setup AC Coverage) -->
3. Setup executes applicable steps in canonical slot order and streams each attempted transition. Deployment-mode and reconfiguration-only slots may be omitted, and enterprise configuration may add named extension steps; the slot contract and observable effects live in [REQ-SETUP-012](#req-setup-012-setup-wizard-step-sequence). <!-- @impl: src/routes/setup/index.ts::default --> <!-- @impl: src/routes/setup/shared.ts::withSetupRetry --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC3: configure streams per-step progress for all 7 setup steps) -->
4. Deployment setup state remains separate from application user records and per-user preferences; setup outputs retain their canonical user or bucket ownership. <!-- @test: src/__tests__/routes/setup.test.ts (REQ-SETUP-004 AC2 / REQ-SETUP-002 AC4: retry preserves partial resources and canonical user ownership) --> <!-- @impl: src/lib/kv-keys.ts::SETUP_KEYS --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (Setup AC Coverage) -->
5. The response stream ends with exactly one terminal completion object. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC5: response stream ends with exactly one object containing done: true) -->
6. Successful finalization persists setup completion and its timestamp. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC6: successful finalization persists setup completion and its timestamp) -->
7. Onboarding and SaaS setup provision Turnstile as an applicable setup step. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (Setup AC Coverage) -->

**Constraints:**

- Operations wrapped in `withSetupRetry` have 3 total attempts with 1s/2s backoff; this does not apply to all API calls.
- Zone lookup calls the circuit breaker directly with candidate-suffix/error handling.
- Worker secret PUTs call the circuit breaker directly with one code-10215 deploy-latest/retry recovery and explicit failure handling.
- Circuit-breaker open errors are not retried.

**Priority:** P0

**Dependencies:** [REQ-SETUP-001](#req-setup-001-first-time-setup-requires-zero-pre-configuration)

**Verification:** Automated: [setup-ac-coverage.test.ts](../../src/__tests__/setup-ac-coverage.test.ts), [setup.test.ts](../../src/__tests__/routes/setup.test.ts)

**Status:** Implemented

---

### REQ-SETUP-003: Three deployment modes

**Intent:** At deployment, the selected authentication mode determines which user admission resources Setup provisions.

**Applies To:** Admin

**Acceptance Criteria:**

1. Default mode uses Cloudflare Access authentication with manually allowlisted users via the setup wizard, gated by CF Access policies and a persistent allowlist. <!-- @impl: src/lib/access.ts::getUserFromRequest --> <!-- @test: src/__tests__/routes/setup-access-provisioning.test.ts (REQ-SETUP-003: CF Access provisioning gated by isSessionOidcMode + OAUTH_CLIENT_ID) -->
2. Deployment mode is determined at deploy time via Worker bindings; the setup wizard skips CF Access provisioning in any session-OIDC mode (SaaS OR onboarding) with `OAUTH_CLIENT_ID` set, and provisions CF Access (groups, app, policy) plus the enterprise vault SW-bypass app otherwise. <!-- @impl: src/lib/onboarding.ts::isSessionOidcMode --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-access-provisioning.test.ts (REQ-SETUP-003: CF Access provisioning gated by isSessionOidcMode + OAUTH_CLIENT_ID) -->

**Constraints:**

- Stress-test mode must not be active alongside SaaS mode (returns 503).
- Without a configured GitHub OAuth client, SaaS or onboarding mode falls back to Cloudflare Access and Setup provisions Access resources.
- Setup's Access skip matches runtime mode selection and must not block credential-less Vault service-worker registration ([REQ-VAULT-017](vault.md#req-vault-017-silverbullet-native-service-worker)).
- [REQ-SETUP-231](#req-setup-231-deployment-mode-entry) owns the user-facing entry decisions.

**Priority:** P0

**Dependencies:** [REQ-AUTH-001](authentication.md#req-auth-001-two-authentication-modes)

**Verification:** Automated: [onboarding.test.ts](../../src/__tests__/lib/onboarding.test.ts), [setup-access-provisioning.test.ts](../../src/__tests__/routes/setup-access-provisioning.test.ts)

**Status:** Implemented

---

### REQ-SETUP-230: Session OIDC setup provisioning

**Intent:** Session-OIDC setup applies conditional Access omission and SaaS pending-user provisioning without changing deployment-mode fallback guards.

**Applies To:** Admin

**Acceptance Criteria:**

1. In onboarding mode with GitHub OAuth (`OAUTH_CLIENT_ID`) configured, the setup wizard skips CF Access provisioning. <!-- @impl: src/lib/onboarding.ts::isOnboardingLandingPageActive --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-access-provisioning.test.ts (SKIPS Access provisioning in onboarding mode with OAUTH_CLIENT_ID (THE BUG)) -->
2. In SaaS mode with GitHub OAuth configured, setup skips CF Access and manages state without Access groups or policies. <!-- @impl: src/lib/onboarding.ts::isSaasModeActive --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-access-provisioning.test.ts (SKIPS Access provisioning in SaaS mode with OAUTH_CLIENT_ID (regression guard)) -->

**Constraints:**

- Authenticated SaaS JIT, not Setup, creates pending users under [REQ-AUTH-007](authentication.md#req-auth-007-jit-user-provisioning-in-saas-mode) AC1.
- Stress-test mode must not be active alongside SaaS mode (returns 503).
- A session-OIDC mode (SaaS or onboarding) without `OAUTH_CLIENT_ID` configured falls back to CF Access authentication, and the setup wizard provisions CF Access for it.
- Setup's Access skip matches runtime mode selection: [REQ-AUTH-021](authentication.md#req-auth-021-onboarding-mode-sign-in-choices-and-access-request-flow) owns the Worker-issued GitHub-OIDC session cookie.
- Setup must not provision a competing Access app that redirects credential-less Vault service-worker registration with 302 ([REQ-VAULT-017](vault.md#req-vault-017-silverbullet-native-service-worker)).

**Priority:** P0

**Dependencies:** [REQ-AUTH-001](authentication.md#req-auth-001-two-authentication-modes), [REQ-SETUP-003](#req-setup-003-three-deployment-modes)

**Verification:** Automated: [onboarding.test.ts](../../src/__tests__/lib/onboarding.test.ts), [setup-access-provisioning.test.ts](../../src/__tests__/routes/setup-access-provisioning.test.ts)

**Status:** Implemented

---

### REQ-SETUP-231: Deployment mode entry

**Intent:** The active deployment mode selects the public entry and initial application view.

**Applies To:** User

**Acceptance Criteria:**

1. Onboarding mode presents a public waitlist landing page for unauthenticated visitors and routes authenticated users into the application. <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-001: serves the static landing at / when onboarding mode is active (unauthenticated)) -->
2. SaaS mode uses a branded login and session credentials when GitHub OAuth is configured. <!-- @impl: src/routes/github-auth.ts::app --> <!-- @impl: web-ui/src/components/LoginPage.tsx::LoginPage --> <!-- @test: web-ui/src/__tests__/components/LoginPage.test.tsx (LoginPage / REQ-AUTH-013 (branded SaaS login page)) --> <!-- @test: src/__tests__/lib/auth-gaps.test.ts (REQ-AUTH-001: SaaS mode mutual exclusivity) -->
3. The frontend detects the active mode on load and renders the appropriate initial view: branded login for SaaS, setup wizard if unconfigured, or workspace redirect for default mode. <!-- @impl: web-ui/src/App.tsx::checkSetupStatus --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (App setup routing) -->

**Constraints:** The OAuth-unconfigured Cloudflare Access fallback in [REQ-SETUP-003](#req-setup-003-three-deployment-modes) remains in force.

**Priority:** P0

**Dependencies:** [REQ-SETUP-003](#req-setup-003-three-deployment-modes), [REQ-AUTH-001](authentication.md#req-auth-001-two-authentication-modes), [REQ-LANDING-017](landing.md#req-landing-017-mode-aware-landing-dispatch)

**Verification:** Automated: [index.test.ts](../../src/__tests__/index.test.ts), [LoginPage.test.tsx](../../web-ui/src/__tests__/components/LoginPage.test.tsx), [auth-gaps.test.ts](../../src/__tests__/lib/auth-gaps.test.ts), [App.test.tsx](../../web-ui/src/__tests__/components/App.test.tsx)

**Status:** Implemented

---

### REQ-SETUP-004: Setup is idempotent

**Intent:** Re-running the setup wizard with the same or updated inputs must safely update existing resources without creating duplicates or leaving orphaned state.

**Applies To:** User

**Acceptance Criteria:**

1. Every step uses create-or-update semantics: reads are non-mutating, derived values are deterministic from the token, secrets overwrite, DNS/route/Access/Turnstile provisioning is upsert-shaped. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup.test.ts (Setup Routes / REQ-SETUP-001 (zero pre-config first-time setup) / REQ-SETUP-002 (step sequence) / REQ-SETUP-004 (idempotent setup) / REQ-SETUP-012 (setup completion record)) -->
2. Setup retains partial progress after failure; a retry starts at the first step and updates the resources already created. <!-- @test: src/__tests__/routes/setup.test.ts (REQ-SETUP-004 AC2 / REQ-SETUP-002 AC4: retry preserves partial resources and canonical user ownership) --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-004 AC2: if previous run partially completed, retry starts from step 1 and updates existing resources) -->
3. Failed initial setup does not mark setup complete; failed reconfiguration preserves existing completion and the post-setup admin gate. <!-- @test: src/__tests__/routes/setup.test.ts (REQ-SETUP-004 AC3: failed reconfiguration preserves completion and the existing admin gate) --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (Setup AC Coverage) -->
4. "Already exists" errors on Worker routes and DNS records are handled only after the existing resource is verified correct or updated to the desired state; an unverified or failed update fails setup. <!-- @impl: src/routes/setup/custom-domain.ts::handleConfigureCustomDomain --> <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (accepts an already-existing worker route only when its current state is correct) --> <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (updates an already-existing worker route whose state is wrong) --> <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (fails setup when an incorrect worker route cannot be updated) --> <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (resolves a duplicate DNS create and corrects its target and proxy state) -->
5. The "latest version not yet deployed" error class on secret writes triggers an automatic redeploy of the latest Worker version followed by a retry. <!-- @impl: src/routes/setup/secrets.ts::handleSetSecrets --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-004 AC5: error code 10215 on secret write triggers auto-deploy then retry) -->

**Constraints:**

- The `setup:configuration` Container DO owns configure-versus-configure admission and task lifetime.
- Persist a durable token and canonical input/target-worker fingerprint before effects, without storing submitted secrets in admission.
- Refuse live overlap immediately without step progress. <!-- @impl: src/container/index.ts::configureDeployment --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SETUP-004: concurrent configure cannot both publish; interrupted same-task retry recovers without takeover) --> <!-- @test: src/__tests__/routes/setup-provisioning-flows.test.ts (REQ-SETUP-004: confirmed zone absence releases admission for corrected input) --> <!-- @test: src/__tests__/routes/setup-provisioning-flows.test.ts (REQ-SETUP-004: live provider operation denies overlapping corrected input) --> <!-- @test: src/__tests__/routes/setup-provisioning-flows.test.ts (REQ-SETUP-004: uncertain Access failure drains started deletions and retains changed-input fence) -->
- Success releases the matching token.
- Fresh admission also releases after definite terminal `ValidationError` or known pre-provisioning active-Environment refusal, once started siblings settle.
- Wait for Environment completion before resubmitting.
- Confirmed zone absence requires successful, well-formed empty lookups for every candidate; `SetupError` may wrap transport uncertainty and does not qualify.
- Transport/provider uncertainty or crash retains authority until authorized identical-input success; resubmit the original validated configuration.
- Later validation/refusal cannot clear that fence.
- No TTL takeover, reset API or automatic replay exists.
- `setup:configuring` KV is status only; external provider/control-plane actors remain unfenced.

**Priority:** P1

**Dependencies:** [REQ-SETUP-002](#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile)

**Verification:** Automated: [setup-provisioning-flows.test.ts](../../src/__tests__/routes/setup-provisioning-flows.test.ts), [index.test.ts](../../src/__tests__/container/index.test.ts), [setup.test.ts](../../src/__tests__/routes/setup.test.ts), [custom-domain.test.ts](../../src/__tests__/routes/setup/custom-domain.test.ts), [setup-ac-coverage.test.ts](../../src/__tests__/setup-ac-coverage.test.ts)

**Status:** Implemented

---

### REQ-SETUP-005: Post-setup reconfiguration requires admin auth

**Intent:** After initial setup is complete, only authenticated administrators can reconfigure the deployment.

**Applies To:** Admin

**Acceptance Criteria:**

1. Once setup is complete, configure, token-detection, and prefill endpoints require valid authentication. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @manual: After completing setup, call configure, token-detection, and prefill without credentials and confirm each request is rejected before handler execution. -->
2. The authenticated principal must have the admin role. <!-- @impl: src/lib/access.ts::authenticateRequest --> <!-- @manual: After completing setup, call each protected setup endpoint as an authenticated non-admin and confirm each returns a forbidden response. -->
3. The public setup-status endpoint never returns secrets. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @manual: Inspect the complete unauthenticated status response before and after setup for absence of token or secret values. -->
4. Authentication accepts either Cloudflare Access tokens or Worker-issued session credentials, verified through the shared auth middleware. <!-- @impl: src/lib/access.ts::authenticateRequest --> <!-- @manual: After completing setup, exercise a protected setup endpoint with each supported credential type and confirm the same admin gate is applied. -->

**Constraints:**

- Admin-gated routes accept an application-record admin or an Enterprise-only live match to a configured admin Access group that elevates only the current admin-gated request.
- Outside Enterprise, application-role behavior is unchanged.
- In SaaS mode the Worker enforces admin status itself; CF Access is not consulted.

**Priority:** P1

**Dependencies:** [REQ-SETUP-001](#req-setup-001-first-time-setup-requires-zero-pre-configuration), [REQ-AUTH-005](authentication.md#req-auth-005-three-tier-authorization-middleware)

**Verification:** Manual: [Post-setup authentication and admin-gate checks](#req-setup-005-post-setup-reconfiguration-requires-admin-auth)

**Status:** Implemented

---

### REQ-SETUP-006: Setup streams progress via NDJSON

**Intent:** The setup configure endpoint must stream real-time progress as NDJSON so the client can display step-by-step status updates while the setup runs.

**Applies To:** User

**Acceptance Criteria:**

1. The response uses NDJSON as its content type. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC3: configure response is NDJSON with Content-Type application/x-ndjson) -->
2. Each line is a self-contained JSON object terminated by a newline. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC3: configure streams per-step progress for all 7 setup steps) --> <!-- @manual: Inspect a configure response body and confirm every JSON object, including the terminal object, ends with a newline. -->
3. Progress messages identify the step and report one of `running`, `success`, or `error`. <!-- @impl: src/routes/setup/shared.ts::SetupStep --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC3: configure streams per-step progress for all 7 setup steps) --> <!-- @test: src/__tests__/routes/setup.test.ts (returns error when get_account step fails) -->
4. Failure messages include a human-readable error description. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-provisioning-flows.test.ts (REQ-SETUP-004: uncertain Access failure drains started deletions and retains changed-input fence) -->
5. Every stream ends with exactly one terminal completion object that carries the overall success flag. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-002 AC5: response stream ends with exactly one object containing done: true) -->
6. Enterprise configuration emits named progress steps for the applicable Access-group, model-routing, AI Gateway, Browser Rendering and strict-egress tasks. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-017: persists the AI Gateway URL (plain) + token (encrypted) and emits configure_ai_gateway) -->

**Constraints:**

- The stream is not retryable mid-progress; on failure the client must re-submit the full request.
- The exact terminal-completion payload shape and edge-case behavior is specified in [REQ-SETUP-011](#req-setup-011-setup-stream-completion-payload-contract).

**Priority:** P1

**Dependencies:** [REQ-SETUP-002](#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile)

**Verification:** Automated: [setup-ac-coverage.test.ts](../../src/__tests__/setup-ac-coverage.test.ts), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts), [setup.test.ts](../../src/__tests__/routes/setup.test.ts), [setup-provisioning-flows.test.ts](../../src/__tests__/routes/setup-provisioning-flows.test.ts), [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts); Manual: [Configure-response newline inspection](#req-setup-006-setup-streams-progress-via-ndjson)

**Status:** Implemented

---

### REQ-SETUP-007: Custom domain with DNS validation

**Intent:** The setup wizard must configure a custom domain with proper DNS records and Worker routes, supporting nested subdomains and ccTLDs.

**Applies To:** Admin

**Acceptance Criteria:**

1. Zone resolution selects the most specific matching Cloudflare zone for the hostname, including names under multi-label TLDs. <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (REQ-SETUP-007 AC1: selects the most-specific matching zone for DNS and Worker route writes) --> <!-- @impl: src/routes/setup/custom-domain.ts::handleConfigureCustomDomain --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC1: zone resolution tries progressively shorter domain suffixes to support ccTLDs) -->
2. A proxied CNAME record is created or updated, pointing the custom domain at the Worker's default workers.dev hostname. Record names are relative to the resolved zone (apex `@`, otherwise the hostname minus the zone suffix) on create, update and duplicate recovery. <!-- @impl: src/routes/setup/custom-domain.ts::handleConfigureCustomDomain --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: proxied CNAME record is created pointing custom domain to workers.dev target) --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: record is created as "app" for app.sub.example.com in zone sub.example.com) --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: existing record keeps the name "app" on re-run in zone sub.example.com) --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: multi-label relative name a.b is kept for a.b.sub.example.com in zone sub.example.com) --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: two-label zone keeps the name "app" for app.example.com) --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: hostname equal to the zone name uses the apex name "@") --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: duplicate-create recovery update also sends the name "app" in zone sub.example.com) -->
3. A Worker route covering the custom domain is created and mapped to the deployed Worker script. <!-- @impl: src/routes/setup/custom-domain.ts::handleConfigureCustomDomain --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC3: Worker route pattern {customDomain}/* is created mapped to the worker script) -->
4. An already-existing Worker route succeeds only when its pattern and script are verified correct or its update succeeds; failed or unverified updates fail setup. <!-- @impl: src/routes/setup/custom-domain.ts::handleConfigureCustomDomain --> <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (accepts an already-existing worker route only when its current state is correct) --> <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (updates an already-existing worker route whose state is wrong) --> <!-- @test: src/__tests__/routes/setup/custom-domain.test.ts (fails setup when an incorrect worker route cannot be updated) -->
5. The custom domain is the intended production entry; the workers.dev hostname remains a bootstrap/recovery fallback. Setup provisions DNS and the Worker route, not post-setup hostname rejection or equivalent ingress assurance; authentication and configured Access protections remain required. <!-- @impl: src/routes/setup/custom-domain.ts::handleConfigureCustomDomain --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC2: proxied CNAME record is created pointing custom domain to workers.dev target) -->

**Constraints:**

- The custom-domain zone must be managed by Cloudflare for DNS provisioning to succeed.
- The Cloudflare-proxied CNAME does not expose the origin address.

**Priority:** P1

**Dependencies:** [REQ-SETUP-002](#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile)

**Verification:** Automated: [custom-domain.test.ts](../../src/__tests__/routes/setup/custom-domain.test.ts), [setup-007-custom-domain-ac.test.ts](../../src/__tests__/setup-007-custom-domain-ac.test.ts)

**Status:** Implemented

---

### REQ-SETUP-233: Configured custom domain and origin state

**Intent:** Origin validation uses canonical saved setup values rather than stale authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. The custom domain is persisted in normalized (lowercased) form so origin comparisons are deterministic. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC5: custom domain is stored in KV as setup:custom_domain (lowercased)) -->
2. Persisted setup configuration owns the custom domain and additional origins. <!-- @impl: src/lib/cors-cache.ts::isAllowedOrigin --> <!-- @test: src/__tests__/lib/cors-cache.test.ts (cors-cache / REQ-SETUP-007 (custom-domain CORS cache invalidation)) -->
3. Cached origin authority expires after five minutes. <!-- @impl: src/lib/cors-cache.ts::isAllowedOrigin --> <!-- @test: src/__tests__/lib/cors-cache.test.ts (REQ-SETUP-007 AC6: expires old origin authority at five minutes) -->

**Constraints:** This origin contract does not add hostname-rejection assurance to [REQ-SETUP-007](#req-setup-007-custom-domain-with-dns-validation).

**Priority:** P1

**Dependencies:** [REQ-SETUP-007](#req-setup-007-custom-domain-with-dns-validation)

**Verification:** Automated: [cors-cache.test.ts](../../src/__tests__/lib/cors-cache.test.ts), [setup-007-custom-domain-ac.test.ts](../../src/__tests__/setup-007-custom-domain-ac.test.ts)

**Status:** Implemented

---

### REQ-SETUP-008: Setup helper endpoints support prefill and detection

**Intent:** The setup UI must be able to pre-populate fields from existing configuration and detect the API token's capabilities.

**Applies To:** Admin

**Acceptance Criteria:**

1. The prefill endpoint reads existing CF Access group membership and persistent configuration so the setup form repopulates correctly on redeployment. <!-- @impl: src/routes/setup/handlers.ts::default --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (Setup Handlers / REQ-SETUP-005 (admin-only auth gate on POST setup endpoints) / REQ-SETUP-006 (setup config persistence + reload) / REQ-SETUP-008 (setup wizard step state machine and validation) / REQ-SETUP-011 (allowlist persisted as KV user records via setup endpoint)) -->
2. The token-detection endpoint validates the API token and returns its account info (id and name); it does not enumerate the token's permissions/scopes. <!-- @impl: src/routes/setup/handlers.ts::default --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /detect-token) -->
3. Both helper endpoints share the same rate limiter as the configure endpoint, so they cannot bypass setup-route throttling. <!-- @impl: src/routes/setup/shared.ts::setupRateLimiter --> <!-- @test: src/__tests__/routes/setup.test.ts (REQ-SETUP-008 AC3: mixed setup requests exhaust the shared limiter before %s) -->
4. Both endpoints require admin auth after setup is complete, using the same conditional gate as the configure endpoint. <!-- @impl: src/routes/setup/index.ts::createConditionalSetupAuth --> <!-- @test: src/__tests__/routes/setup.test.ts (REQ-SETUP-008 AC4: %s permits bootstrap, then requires authenticated admin) -->

**Constraints:**

- Prefill is read-only: it never writes to the Cloudflare API or persistent state.
- Token detection is a read-only validation and never provisions resources.

**Priority:** P1

**Dependencies:** [REQ-SETUP-005](#req-setup-005-post-setup-reconfiguration-requires-admin-auth)

**Verification:** Automated: [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [setup.test.ts](../../src/__tests__/routes/setup.test.ts)

**Status:** Implemented

---

<a id="req-setup-009-saas-subscription-flow-and-ui"></a>
### REQ-SETUP-009: Subscribe page with tier selection

**Intent:** Users can choose their subscription tier with a clear comparison of features and pricing.

**Applies To:** User

**Acceptance Criteria:**

1. The subscribe page shows the available tiers with their features, included hours, session limits, storage, and pricing. <!-- @impl: web-ui/src/components/SubscribePage.tsx::SubscribePage --> <!-- @test: web-ui/src/__tests__/components/SubscribePage.test.tsx (SubscribePage / REQ-SETUP-009 (subscribe page redirect for pending users) / REQ-SUB-017 (tier selection UI)) -->
2. The flow is a two-phase wizard: an overview phase and a tier-selection phase; checkout is an external payment-provider handoff, not an internal phase. <!-- @impl: web-ui/src/components/SubscribePage.tsx::SubscribePage --> <!-- @test: web-ui/src/__tests__/components/SubscribePage.test.tsx (SubscribePage / REQ-SETUP-009 (subscribe page redirect for pending users) / REQ-SUB-017 (tier selection UI)) -->
3. New paid checkout requires configured Turnstile secret and site key, a token and successful Worker verification. Missing configuration, missing/rejected tokens or unavailable verification produce no Stripe call or user mutation; active or trialing subscribers remain exempt. <!-- @impl: web-ui/src/components/SubscribePage.tsx::SubscribePage --> <!-- @impl: src/routes/billing.ts::default --> <!-- @test: src/__tests__/routes/billing.test.ts (REQ-SETUP-009 AC3: %s challenge failure has no billing/user effects) --> <!-- @test: src/__tests__/routes/billing.test.ts (REQ-SETUP-009 AC3: %s subscriber remains CAPTCHA-exempt) --> <!-- @test: web-ui/src/__tests__/components/SubscribePage.test.tsx (REQ-SETUP-009 AC3: missing site key disables paid checkout, without blocking the payment-free tier) -->
4. The page exposes a mode toggle between the two subscription mode families. <!-- @impl: web-ui/src/components/SubscribePage.tsx::SubscribePage --> <!-- @test: web-ui/src/__tests__/components/SubscribePage.test.tsx (SubscribePage / REQ-SETUP-009 (subscribe page redirect for pending users) / REQ-SUB-017 (tier selection UI)) -->
5. The free tier activates immediately without an external checkout step, retaining its separate conditional Turnstile configuration behavior. <!-- @impl: web-ui/src/components/SubscribePage.tsx::SubscribePage --> <!-- @test: web-ui/src/__tests__/components/SubscribePage.test.tsx (REQ-SETUP-009 AC5: free tier activates immediately via subscribe API call (no Stripe checkout)) --> <!-- @test: web-ui/src/__tests__/components/SubscribePage.test.tsx (REQ-SETUP-009 AC3: missing site key disables paid checkout, without blocking the payment-free tier) -->
6. Paid tiers hand off to the external payment provider's hosted checkout. <!-- @impl: web-ui/src/components/SubscribePage.tsx::SubscribePage --> <!-- @test: web-ui/src/__tests__/components/SubscribePage.test.tsx (REQ-SETUP-009 AC6: paid tiers hand off to the returned hosted checkout URL) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-SUB-001](subscription.md#req-sub-001-eight-tier-subscription-system)

**Verification:** Automated: [billing.test.ts](../../src/__tests__/routes/billing.test.ts), [SubscribePage.test.tsx](../../web-ui/src/__tests__/components/SubscribePage.test.tsx)

**Status:** Implemented

---

### REQ-SETUP-010: Social-share preview metadata on the public landing page

**Intent:** When the public-facing URL is shared on social platforms or chat apps, the unfurl renders a branded preview card with the product tagline and a 1200x630 preview image so the link communicates what Codeflare is before the visitor clicks.

**Applies To:** User

**Acceptance Criteria:**

1. The home page exposes Open Graph metadata: `og:type`, `og:site_name`, `og:title`, `og:description`, `og:url`, `og:image`, `og:image:width=1200`, `og:image:height=630`, `og:image:alt`, `og:locale`. <!-- @impl: landing/src/layouts/BaseLayout.astro::og:image:alt --> <!-- @impl: web-ui/index.html::og:image:alt --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC1: emits the Open Graph meta tags with their contract values) --> <!-- @test: web-ui/src/__tests__/setup-010-og-metadata.test.ts (REQ-SETUP-010: Social-share preview metadata on the public landing page) -->
2. Twitter Card metadata is set with `twitter:card="summary_large_image"` plus title, description, image, and image:alt. <!-- @impl: landing/src/layouts/BaseLayout.astro::twitter:card --> <!-- @impl: web-ui/index.html::twitter:card --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC2: emits the Twitter Card meta tags) --> <!-- @test: web-ui/src/__tests__/setup-010-og-metadata.test.ts (AC2: Twitter Card metadata is set (scraper view)) -->
3. The preview image is a 1200x630 PNG that includes the Codeflare wordmark, the product tagline, and a CODEFLARE.CH wordmark footer. <!-- @test: web-ui/src/__tests__/setup-010-og-metadata.test.ts (AC3: 1200x630 PNG preview image is referenced (parsed values)) --> <!-- @manual -->
4. The public landing uses the same description for search, Open Graph and Twitter metadata. The SPA fallback's search description extends its own Open Graph description with a short product descriptor. <!-- @impl: landing/src/layouts/BaseLayout.astro::og:description --> <!-- @impl: web-ui/index.html::og:description --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC4: emits a meta description with non-empty content) --> <!-- @test: web-ui/src/__tests__/setup-010-og-metadata.test.ts (REQ-SETUP-010: Social-share preview metadata on the public landing page) --> <!-- @manual -->

**Constraints:**

- The preview image must remain <=1MB.
- The Open Graph image is 1200×630.

**Priority:** P2

**Dependencies:** None.

**Verification:** Automated: [metadata.test.ts](../../landing/src/__tests__/metadata.test.ts), [setup-010-og-metadata.test.ts](../../web-ui/src/__tests__/setup-010-og-metadata.test.ts); Manual: [Share card interface acceptance](../../documentation/lanes/configuration.md#share-card-interface-acceptance)

**Status:** Implemented

---

### REQ-SETUP-011: Setup stream completion payload contract

**Intent:** The terminal `done: true` object in the NDJSON stream must carry enough information for the client to render the final outcome and chain into post-setup flows (success URL display, lock-contention retry guidance, error surfacing).

**Applies To:** User

**Acceptance Criteria:**

1. Successful completion carries the same ordered, upserted per-step status list used by streamed transitions, the request host as an HTTPS URL in `workersDevUrl`, and the configured domain's HTTPS URL in `customDomainUrl`. <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @impl: src/routes/setup/shared.ts::upsertStep --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (keeps one immutable ordered status list across running, success, and failure transitions) --> <!-- @test: src/__tests__/setup-007-custom-domain-ac.test.ts (REQ-SETUP-007 AC7: configure response includes both workersDevUrl and customDomainUrl) -->
2. A failure after step execution begins carries the cumulative list, including the failed step if a step failed, plus a top-level error description. <!-- @test: src/__tests__/routes/setup.test.ts (REQ-SETUP-011 AC2: failed configure ends with the cumulative attempted-step outcomes) --> <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @impl: src/routes/setup/shared.ts::upsertStep --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (keeps one immutable ordered status list across running, success, and failure transitions) -->
3. An overlapping Setup run or active Environment run produces just one terminal `done: true, success: false` message before provisioning, with no step progress. <!-- @impl: src/container/index.ts::configureDeployment --> <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @test: src/__tests__/routes/setup-provisioning-flows.test.ts (REQ-SETUP-004: fresh Environment refusal releases admission for changed input without provisioning) --> <!-- @test: src/__tests__/routes/setup-provisioning-flows.test.ts (REQ-SETUP-004: live provider operation denies overlapping corrected input) -->
4. Clients detect completion by parsing stream entries until the terminal completion marker, then read the success flag. <!-- @impl: web-ui/src/stores/setup.ts::setupStore --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (Setup Store) -->

**Constraints:**

- The per-step status list in the completion object is cumulative across all attempted steps.
- `workersDevUrl` records the `workers.dev` entry URL during bootstrap. A reconfiguration request sent to a custom domain returns that host instead; the legacy field does not discover the deployment's `workers.dev` hostname.

**Priority:** P1

**Dependencies:** [REQ-SETUP-006](#req-setup-006-setup-streams-progress-via-ndjson)

**Verification:** Automated: [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts), [setup-provisioning-flows.test.ts](../../src/__tests__/routes/setup-provisioning-flows.test.ts), [setup-007-custom-domain-ac.test.ts](../../src/__tests__/setup-007-custom-domain-ac.test.ts), [setup route outcomes](../../src/__tests__/routes/setup.test.ts)

**Status:** Implemented

---

### REQ-SETUP-012: Setup wizard step sequence

**Intent:** The setup wizard's canonical provisioning slots run in stable order when applicable. Each attempted slot has a stable NDJSON identifier and independently enforced observable effect; mode-specific omission or extension does not fabricate placeholder frontend steps.

**Applies To:** Admin

**Acceptance Criteria:**

1. Step 1 retrieves the Cloudflare account ID from the API token. <!-- @impl: src/routes/setup/account.ts::handleGetAccount --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-012 AC1: step get_account retrieves account ID from the API token) -->
2. Step 2 derives R2-compatible credentials deterministically from the API token. <!-- @impl: src/routes/setup/credentials.ts::handleDeriveR2Credentials --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-004 AC1: get_account is a read and derive_r2_credentials is deterministic from the token (idempotent by design)) -->
3. Step 3 stores the R2 access credentials as Worker secrets. <!-- @impl: src/routes/setup/secrets.ts::handleSetSecrets --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-012 AC3: step set_secrets sets R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY as Worker secrets) -->
4. Reconfiguration never initiates user offboarding or removes user credentials, sessions, control state, or storage based on absence from the submitted allowlist. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-012 AC4: reconfiguration never offboards a user absent from the submitted allowlist) -->
5. Step 4 configures the custom domain by upserting the DNS record and Worker route. <!-- @impl: src/routes/setup/custom-domain.ts::handleConfigureCustomDomain --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-012 AC5: step configure_custom_domain creates CNAME DNS record and Worker route) -->
6. Step 5 upserts the CF Access application for all protected paths, admin/user role groups, and policies. Skip this step for a configured OAuth client ID (AD38), not for SaaS alone. <!-- @impl: src/routes/setup/access.ts::handleCreateAccessApp --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-012 AC6: step create_access_app creates CF Access application and is skipped in GitHub OIDC mode) --> <!-- @test: src/__tests__/routes/setup/access.test.ts (Setup Access) -->
7. Enterprise extension steps retain source order without reordering applicable canonical slots. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (Setup AC Coverage) -->

**Constraints:**

- Canonical slot ordering is fixed; conditional slots may be absent, and named extension steps may not reorder the applicable canonical slots.
- Cloudflare Access provisioning supports admin-only deployments with no regular users.

**Priority:** P0

**Dependencies:** [REQ-SETUP-002](#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile)

**Verification:** Automated: [setup-ac-coverage.test.ts](../../src/__tests__/setup-ac-coverage.test.ts), [setup Access tests](../../src/__tests__/routes/setup/access.test.ts)

**Status:** Implemented

---

### REQ-SETUP-013: Managed environment configuration

**Intent:** An administrator can configure one verified managed environment for every deployment mode without disturbing user data.

**Applies To:** Admin

**Acceptance Criteria:**

1. Every deployment mode accepts an optional repository, scoped read token, verification key, and enabled state. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-managed-environment.test.ts (REQ-SETUP-013 AC1: every deployment mode accepts the managed-environment boundary) -->
2. A blank token replacement preserves the stored repository credential. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (stores the PAT only as AES ciphertext and transactionally activates monotonic public-key replacement) -->
3. Enablement, repository replacement, or public-key replacement selects a candidate only after its cache namespace contains a complete verified release. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (stores the PAT only as AES ciphertext and transactionally activates monotonic public-key replacement) -->
4. Candidate failure preserves the prior selected configuration and active release. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (stores the PAT only as AES ciphertext and transactionally activates monotonic public-key replacement) -->
5. Public-key replacement is selected only after its signed release verifies without rolling back or conflicting with the active sequence. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (stores the PAT only as AES ciphertext and transactionally activates monotonic public-key replacement) -->
6. Disabling retains verified history and schedules baked convergence without invoking user offboarding or destructive cleanup. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-managed-environment.test.ts (REQ-SETUP-013 AC6: disabling curation does not offboard users or delete cache history) -->
7. Public Setup payloads cannot write applied release, path-digest, mode, or interceptor state. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @test: src/__tests__/routes/setup-managed-environment.test.ts (REQ-SETUP-013 AC7: rejects applied and interceptor state injection) -->

**Constraints:**

- Setup cannot infer offboarding from omitted users.
- Production signing keys remain outside Codeflare.
- The user-facing label is “Managed Environment.”

**Priority:** P1

**Dependencies:** [REQ-SETUP-005](#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-SETUP-012](#req-setup-012-setup-wizard-step-sequence), [REQ-SETUP-014](#req-setup-014-managed-repository-credential-boundary), [REQ-AGENT-147](agents.md#req-agent-147-signed-managed-agent-configuration-releases), [REQ-AGENT-148](agents.md#req-agent-148-protected-managed-release-publication)

**Verification:** Automated: [setup-managed-environment.test.ts](../../src/__tests__/routes/setup-managed-environment.test.ts), [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts)

**Status:** Implemented

---

### REQ-SETUP-014: Managed repository credential boundary

**Intent:** Managed-release repository credentials remain confined to the Worker trust boundary.

**Applies To:** Admin

**Acceptance Criteria:**

1. Repository credentials are stored only through the existing confidential KV boundary. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (stores the PAT only as AES ciphertext and transactionally activates monotonic public-key replacement) -->
2. Prefill returns only bounded non-secret managed-environment status. <!-- @impl: src/lib/remote-curation.ts::getManagedEnvironmentPrefill --> <!-- @test: src/__tests__/routes/setup-managed-environment.test.ts (REQ-SETUP-014 AC2: prefill returns bounded status without PAT bytes) -->
3. Repository authorization is rejected before transmission when an asset URL does not use GitHub's API host. <!-- @impl: src/lib/remote-curation.ts::downloadManagedAsset --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-SETUP-014 AC3: rejects a non-GitHub API origin before sending repository authorization) -->
4. Release asset authorization is removed before every allowed redirect. <!-- @impl: src/lib/remote-curation.ts::downloadManagedAsset --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (downloads one exact allowed redirect without forwarding GitHub authorization) --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (rejects an asset redirect outside the fixed GitHub object hosts) -->
5. Persisted managed-release diagnostics redact repository credentials. <!-- @impl: src/lib/remote-curation.ts::safeError --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-SETUP-014 AC5: degraded diagnostics redact repository credentials) -->
6. User storage receives only verified release documents, never repository credentials. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @test: src/__tests__/routes/storage-seed-managed.test.ts (REQ-SETUP-014 AC6: configured repository credentials never enter user-bucket writes) -->
7. Container environments never receive managed repository credentials. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-SETUP-014 AC7: never emits managed repository credentials into the container environment) -->

**Constraints:**

- Production signing credentials remain outside Codeflare.
- Repository credentials never enter logs.

**Priority:** P1

**Dependencies:** [REQ-SETUP-005](#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-AGENT-147](agents.md#req-agent-147-signed-managed-agent-configuration-releases)

**Verification:** Automated: [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts), [setup-managed-environment.test.ts](../../src/__tests__/routes/setup-managed-environment.test.ts), [storage-seed-managed.test.ts](../../src/__tests__/routes/storage-seed-managed.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-309: Configure view-only storage

**Intent:** Enterprise administrators can switch the Storage Panel to view-only through Setup without a separate endpoint or deployment.

**Applies To:** Admin

**Acceptance Criteria:**

1. The Setup wizard exposes an enterprise-gated view-only-storage toggle, default OFF. <!-- @impl: web-ui/src/stores/setup.ts::setupStore --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (View-only storage toggle / REQ-ENTERPRISE-019) --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (view-only storage / downloads disabled / REQ-ENTERPRISE-019) -->
2. Setup prefill round-trips download-disable policy: active stored policy prefills true, an absent key prefills false, and non-enterprise prefill omits it. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (view-only storage (downloads disabled) prefill) -->
3. Existing Setup configuration persists the Enterprise view-only-storage choice to KV as active or inactive; non-Enterprise configuration never writes it. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup.test.ts (REQ-ENTERPRISE-018 AC1 + REQ-ENTERPRISE-019 AC1: configure server storage flag persistence) -->

**Constraints:** [REQ-ENTERPRISE-019](storage.md#req-enterprise-019-view-only-storage-download-disable) owns runtime enforcement and access boundaries.

**Priority:** P2

**Dependencies:** [REQ-SETUP-005](#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-SETUP-006](#req-setup-006-setup-streams-progress-via-ndjson)

**Verification:** Automated: [setup.test.ts](../../src/__tests__/routes/setup.test.ts), [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts), [ConfigureStep.test.tsx](../../web-ui/src/__tests__/components/ConfigureStep.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-310: Configure strict Gateway egress

**Intent:** Enterprise administrators can set strict Gateway egress through Setup without committing a policy that requires an unavailable binding.

**Applies To:** Admin

**Acceptance Criteria:**

1. Enterprise Setup presents a default-off strict-egress toggle. <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @impl: web-ui/src/stores/setup.ts::setupStore --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (Strict gateway egress toggle (REQ-ENTERPRISE-016)) --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (strict gateway egress (REQ-ENTERPRISE-016)) -->
2. Enabling strict egress is rejected before any write when `EGRESS` is unbound. <!-- @impl: src/routes/setup/index.ts::strictGatewayEgress --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-016: refuses to enable the toggle when EGRESS is unbound (no brick)) -->
3. Setup prefill round-trips strict-egress policy: active stored policy prefills true, an absent key prefills false, and non-enterprise prefill omits it. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (REQ-ENTERPRISE-016: strict gateway egress prefill) -->
4. Setup persists explicit active or inactive strict-egress values only in Enterprise mode. <!-- @impl: src/routes/setup/index.ts::strictGatewayEgress --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-016: persists the toggle as active when true (EGRESS bound)) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-016: persists the toggle as inactive when false) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-016: never writes the toggle in non-enterprise mode (regression)) -->

**Constraints:** [REQ-ENTERPRISE-016](security.md#req-enterprise-016-strict-gateway-egress) owns runtime fail-closed behavior; declining an unsafe enablement write does not relax enforcement of an existing policy.

**Priority:** P2

**Dependencies:** [REQ-SETUP-005](#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-SETUP-006](#req-setup-006-setup-streams-progress-via-ndjson), [REQ-ENTERPRISE-006](#req-enterprise-006-deploy-time-aig-secrets-and-enterprise_mode-var)

**Verification:** Automated: [ConfigureStep.test.tsx](../../web-ui/src/__tests__/components/ConfigureStep.test.tsx), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts), [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts), [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts)

**Status:** Implemented

---

### REQ-SETUP-015: Managed-resource persistence controls

**Intent:** Enterprise Setup presents and normalizes managed-resource persistence controls without losing stored selection.

**Applies To:** Enterprise

**Acceptance Criteria:**

1. Enterprise Setup exposes nested Immutable Resources and Disable User Created Resources controls. <!-- @impl: web-ui/src/components/setup/ManagedEnvironmentSection.tsx::ManagedEnvironmentSection --> <!-- @test: web-ui/src/__tests__/components/ManagedEnvironmentSection.test.tsx (REQ-SETUP-015 AC1: renders nested immutable resource controls) -->
2. Explicit control values normalize to `mutable`, `immutable`, or `exclusive`. <!-- @impl: src/lib/remote-curation.ts::resolveManagedResourcePolicy --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-SETUP-015 AC2: normalizes explicit managed resource controls) -->
3. Clearing Immutable Resources also clears Disable User Created Resources. <!-- @impl: web-ui/src/stores/setup.ts::setManagedEnvironmentImmutableResources --> <!-- @test: web-ui/src/__tests__/stores/setup-managed-environment.test.ts (REQ-SETUP-015 AC3: clearing immutable resources clears exclusive mode) -->
4. Omitted policy controls preserve the stored selection. <!-- @impl: src/lib/remote-curation.ts::resolveManagedResourcePolicy --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-SETUP-015 AC4: omitted managed resource controls preserve stored policy) -->
5. Omitted policy controls default to mutable when no prior configuration exists. <!-- @impl: src/lib/remote-curation.ts::resolveManagedResourcePolicy --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-SETUP-015 AC5: omitted managed resource controls default to mutable) -->
6. Setup describes selected-mode persistence and rolling activation in concise user terms. <!-- @impl: web-ui/src/components/setup/ManagedEnvironmentSection.tsx::ManagedEnvironmentSection --> <!-- @test: web-ui/src/__tests__/components/ManagedEnvironmentSection.test.tsx (REQ-SETUP-015 AC6: describes the selected managed-resource mode) -->

**Constraints:** Public payloads cannot select applied or interceptor state.

**Priority:** P0

**Dependencies:** [REQ-SETUP-013](#req-setup-013-managed-environment-configuration)

**Verification:** Automated: [ManagedEnvironmentSection.test.tsx](../../web-ui/src/__tests__/components/ManagedEnvironmentSection.test.tsx), [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts), [setup-managed-environment.test.ts](../../web-ui/src/__tests__/stores/setup-managed-environment.test.ts)

**Status:** Implemented

---

### REQ-SETUP-016: Managed-resource policy safety

**Intent:** Enterprise administrators save desired policy only after its prerequisites pass.

**Applies To:** Admin

**Acceptance Criteria:**

1. Exclusive policy is rejected unless immutable policy is selected. <!-- @impl: src/lib/remote-curation.ts::resolveManagedResourcePolicy --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-SETUP-016 AC1: rejects exclusive policy without immutable policy) -->
2. Protected policy is rejected unless Enterprise Strict Gateway Egress is available. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-managed-environment.test.ts (REQ-SETUP-016 AC2: rejects unavailable protected policy before streaming) --> <!-- @test: src/__tests__/routes/setup-managed-environment.test.ts (REQ-SETUP-016 AC2: rejects disabling strict egress while stored policy remains protected) -->
3. Setup stores a changed desired policy without scanning or draining deployment-wide sessions. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-managed-environment.test.ts (REQ-SETUP-016 AC3: stores a rolling desired policy without scanning deployment-wide sessions) -->
4. Policy selection preserves repository, signing-key, release-cache, and sequence fingerprints. <!-- @impl: src/lib/remote-curation.ts::configureManagedEnvironment --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (stores the PAT only as AES ciphertext and transactionally activates monotonic public-key replacement) -->

**Constraints:**

- Policy safety checks run before configuration writes.
- [REQ-SETUP-232](#req-setup-232-managed-resource-policy-rollout-admission) owns per-user rollout.

**Priority:** P0

**Dependencies:** [REQ-SETUP-015](#req-setup-015-managed-resource-persistence-controls), [REQ-ENTERPRISE-016](security.md#req-enterprise-016-strict-gateway-egress)

**Verification:** Automated: [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts), [setup-managed-environment.test.ts](../../src/__tests__/routes/setup-managed-environment.test.ts)

**Status:** Implemented

---

### REQ-SETUP-232: Managed-resource policy rollout admission

**Intent:** A desired policy change reconciles an idle user bucket before new starts or affected mutations proceed.

**Applies To:** User

**Acceptance Criteria:**

1. A running user session prevents reconciliation, retaining that user's applied policy. <!-- @impl: src/routes/storage/seed.ts::default --> <!-- @test: src/__tests__/routes/storage-seed-managed.test.ts (returns a typed 409 before bucket creation or R2 writes when any session is running) -->
2. New starts wait on desired/applied policy mismatch until reconciliation completes. <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (blocks a desired and applied resource-policy mismatch before bucket work) -->
3. Storage mutations that may affect managed resources wait on desired/applied policy mismatch until reconciliation completes. <!-- @impl: src/lib/managed-storage-guard.ts::guardManagedStorageMutation --> <!-- @test: src/__tests__/lib/managed-storage-guard.test.ts (fails update-pending before policy lookup on %s mismatch) -->

**Constraints:** Policy selection does not drain deployment-wide sessions.

**Priority:** P0

**Dependencies:** [REQ-SETUP-016](#req-setup-016-managed-resource-policy-safety), [REQ-STOR-259](storage.md#req-stor-259-managed-reconciliation-admission)

**Verification:** Automated: [storage-seed-managed.test.ts](../../src/__tests__/routes/storage-seed-managed.test.ts), [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts), [managed-storage-guard.test.ts](../../src/__tests__/lib/managed-storage-guard.test.ts)

**Status:** Implemented

---

### REQ-SETUP-017: Mode-aware Administration configuration read

**Intent:** Administrators need one authoritative routine-settings response without rerunning first-time provisioning.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration configuration reads require shared authentication and administrator authorization in every deployment mode. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (rejects unauthenticated and non-admin requests) -->
2. The response returns effective mode, revision, applicable closed sections, non-secret values, active run identity, and direct latest terminal summaries; Integrations and Data governance are applicable in Default, Onboarding, SaaS, and Enterprise. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @impl: src/lib/admin-configuration.ts::applicableConfigurationSections --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (returns one non-enterprise mode contract for %s) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (prefers Administration secret state and reads direct latest summaries without listing Activity) -->
3. Secret fields return only `administration`, `deployment`, or `none`; no secret bytes, expiry claims, or submitted values are returned. <!-- @impl: src/routes/admin/configuration.ts::secretState --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (returns enterprise credential sources without exposing secret bytes) -->
4. Enterprise AI Gateway reports effective URL and API-token source, resolving Administration values independently before deployment fallbacks. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (returns enterprise credential sources without exposing secret bytes) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (prefers Administration secret state and reads direct latest summaries without listing Activity) -->
5. Browser Run remains optional with no enable flag: no stored pair is valid, while a configured state requires account ID plus saved token. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (returns enterprise credential sources without exposing secret bytes) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (prefers Administration secret state and reads direct latest summaries without listing Activity) -->
6. Data governance exposes only deployment-wide `syncPolicyMode` outside Enterprise; Enterprise retains its aggregate encryption/download controls. Saved policy is `exclude` or `include`, defaulting to `exclude` only when absent, without changing workspace scope or managed authority. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-017/018/028: %s sync policy defaults, previews without writes, applies both directions, and preserves omission) -->

**Constraints:**

- Reuse Setup readers and existing mode owners.
- Configuration reads do not list Activity records.
- Users and Subscription Tiers retain their separate mode boundaries under [REQ-ENTERPRISE-308](security.md#req-enterprise-308-enterprise-administration-route-boundary).

**Priority:** P0

**Dependencies:** [REQ-SETUP-005](#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-ENTERPRISE-017](setup.md#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard), [REQ-BROWSER-007](browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)

**Verification:** Automated: [admin-configuration.test.ts](../../src/__tests__/routes/admin-configuration.test.ts), [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts)

**Status:** Implemented

---

### REQ-SETUP-027: Native target configuration projection

**Intent:** Administration reloads saved native targets without exposing provider authority or hiding unrelated configuration.

**Applies To:** Admin

**Acceptance Criteria:**

1. A valid saved native target reloads through the sanitized Administration configuration projection, even if its provider binding is missing. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @impl: src/lib/admin-configuration.ts::readNativeTargetViews --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (reloads a persisted native target through the sanitized Administration projection) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (keeps a saved native target visible when the gateway no longer has its provider binding) -->
2. Absent native-target storage yields an empty projection. <!-- @impl: src/lib/admin-configuration.ts::readNativeTargetViews --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (does not call provider management when no native targets are saved) -->
3. Malformed native-target storage yields an empty projection. <!-- @impl: src/lib/admin-configuration.ts::readNativeTargetViews --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (keeps configuration available when persisted native targets are malformed) -->
4. Failure to read native-target storage fails the authoritative configuration request rather than appearing as an empty catalog. <!-- @impl: src/lib/admin-configuration.ts::readNativeTargetViews --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (fails closed when persisted native-target storage cannot be read) -->

**Constraints:** Raw provider configuration identity remains Worker-only.

**Priority:** P0

**Dependencies:** [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read), [REQ-ENTERPRISE-053](models-and-routing.md#req-enterprise-053-native-target-identity-and-document)

**Verification:** Automated: [admin-configuration.test.ts](../../src/__tests__/routes/admin-configuration.test.ts)

**Status:** Implemented

---

<a id="req-setup-018-bounded-routine-environment-changes"></a>
### REQ-SETUP-018: Stateless Environment preview and bounded execution

**Intent:** An administrator can review and apply one known Environment area without rerunning unrelated Setup work.

**Applies To:** Admin

**Acceptance Criteria:**

1. Preview accepts one closed section, complete mode-applicable values, and base revision; it persists nothing and returns normalized changes, exact tasks, warnings, and exclusions. Non-Enterprise Data governance strictly accepts only sync policy and plans only `configure_sync_policy`; Enterprise retains its aggregate. <!-- @impl: src/routes/admin/configuration-previews.ts::default --> <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @impl: src/lib/admin-configuration.ts::buildConfigurationPreview --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-017/018/028: %s sync policy defaults, previews without writes, applies both directions, and preserves omission) --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (rejects forged governance fields %j in preview AND direct Apply) -->
2. Apply revalidates mode-applicable values, rejecting Enterprise-only fields elsewhere, with best-effort KV admission. Pre-admission conflicts return typed HTTP `409` before streaming; admitted pre-work revision conflicts return HTTP `200`, failed NDJSON code `configuration_revision_conflict`, all tasks skipped and no external work. <!-- @impl: src/routes/admin/configuration-runs.ts::default --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (configuration runs (REQ-SETUP-018)) --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-SETUP-018 AC2: an admitted revision conflict leaves Domain and Access provider state unchanged) --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (rejects forged governance fields %j in preview AND direct Apply) --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (preserves stored bytes when %s guard rejects before streaming) -->
3. Task failure stops dependent work, marks remaining tasks skipped, records operator action, and never performs automatic rollback or replay. <!-- @impl: src/routes/admin/configuration-runs.ts::default --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (configuration runs (REQ-SETUP-018)) -->
4. A stale 15-minute active pointer is recovered as `interrupted`; the accepted cross-isolate KV race remains bounded by idempotent operations and revision checks. <!-- @impl: src/routes/admin/configuration-runs.ts::recoverInterruptedRun --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (configuration runs (REQ-SETUP-018)) -->
5. Setup and routine execution check each other's existing admission pointers, while first-run Setup configuration keeps its observable sequence and outcome. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @impl: src/routes/admin/configuration-runs.ts::default --> <!-- @test: src/__tests__/setup-ac-coverage.test.ts (REQ-SETUP-018 AC7: Setup refuses to overlap an active Environment run) -->

**Constraints:**

- Eleven known sections use one discriminated union.
- No JSON Patch, stored preview, workflow engine, coordinator Durable Object, or generic rollback layer.

**Priority:** P0

**Dependencies:** [REQ-SETUP-004](#req-setup-004-setup-is-idempotent), [REQ-SETUP-006](#req-setup-006-setup-streams-progress-via-ndjson), [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read)

**Verification:** Automated: [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts), [admin-configuration-runs.test.ts](../../src/__tests__/routes/admin-configuration-runs.test.ts), [setup-ac-coverage.test.ts](../../src/__tests__/setup-ac-coverage.test.ts)

**Status:** Implemented

---

<a id="req-setup-029-retained-environment-run-history"></a>
### REQ-SETUP-029: Retained Environment run history

**Intent:** An administrator can reconnect to the same sanitized Environment run and browse retained Activity in a stable order.

**Applies To:** Admin

**Acceptance Criteria:**

1. Runs persist sanitized versioned state, named task transitions, initiator, revisions, and terminal outcomes for 90 days; values and secrets never enter records, streams, or logs. <!-- @impl: src/routes/admin/configuration-runs.ts::default --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (configuration runs (REQ-SETUP-018)) -->
2. Reconnect returns the same run shape. <!-- @impl: src/routes/admin/configuration-runs.ts::default --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (configuration runs (REQ-SETUP-018)) -->
3. Activity lists newest-first with a stable cursor. <!-- @impl: src/routes/admin/configuration-runs.ts::default --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (configuration runs (REQ-SETUP-018)) -->

**Constraints:**

- Eleven known sections use one discriminated union.
- No JSON Patch, stored preview, workflow engine, coordinator Durable Object, or generic rollback layer.

**Priority:** P0

**Dependencies:** [REQ-SETUP-004](#req-setup-004-setup-is-idempotent), [REQ-SETUP-006](#req-setup-006-setup-streams-progress-via-ndjson), [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read)

**Verification:** Automated: [admin-configuration-runs.test.ts](../../src/__tests__/routes/admin-configuration-runs.test.ts)

**Status:** Implemented

---

### REQ-SETUP-019: Administration and Analytics shell

**Intent:** First-run provisioning and routine administration use one coherent mode-aware operator experience while Setup remains the bootstrap orchestrator.

**Applies To:** Admin

**Acceptance Criteria:**

1. The shell exposes Administration home, Environment, Analytics, Reports and Activity pages, with no separate user-facing Configuration page. <!-- @impl: web-ui/src/App.tsx::App --> <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-SETUP-019 AC1: exposes Administration routes) -->
2. Default and Onboarding add Users; SaaS adds Users and Subscription Tiers; Enterprise exposes neither. <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @test: web-ui/src/__tests__/components/AdministrationLayout.test.tsx (REQ-SETUP-019 AC2: gates navigation by deployment mode) -->
3. Administration's Users and Subscription Tiers routes retain the existing views and management actions. <!-- @impl: web-ui/src/App.tsx::AdministrationUsers --> <!-- @impl: web-ui/src/App.tsx::AdministrationSubscriptions --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (REQ-SETUP-019 AC3: embeds existing administration components) -->
4. User-facing routine copy says Environment; Configuration remains internal API and storage vocabulary. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentIndex --> <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @manual -->
5. Loading, empty, failure, conflict, and reconnect states follow the approved design. <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentAreaDetail --> <!-- @impl: web-ui/src/components/admin/AnalyticsPage.tsx::AnalyticsPage --> <!-- @impl: web-ui/src/components/admin/ReportsPage.tsx::ReportsPage --> <!-- @impl: web-ui/src/components/admin/ActivityPage.tsx::ActivityPage --> <!-- @manual -->
6. First-run Setup presents mode-applicable readiness, access, routing, platform, managed-environment, integration, review, apply, and result stages. <!-- @impl: web-ui/src/components/setup/SetupWizard.tsx::SetupWizard --> <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @manual -->
7. Overview includes every mode-applicable Environment summary, linked directly to its bounded editor without duplicating the sidebar's Environment navigation. <!-- @impl: web-ui/src/components/admin/AdministrationOverview.tsx::AdministrationOverview --> <!-- @test: web-ui/src/__tests__/components/AdministrationOverview.test.tsx (Administration overview Environment navigation) -->

**Constraints:**

- One authoritative response owns mode gating.
- No UI framework, chart package, icon package, or duplicate mode logic is added.
- The enterprise-only Operators extension is specified separately by [REQ-OPERATOR-008](operators.md#req-operator-008-enterprise-operator-administration-surface) and reuses this shell.

**Priority:** P1

**Dependencies:** [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read), [REQ-AUTH-018](authentication.md#req-auth-018-admin-user-management), [REQ-AUTH-023](authentication.md#req-auth-023-admin-user-browsing-and-mode-specific-controls), [REQ-SUB-009](subscription.md#req-sub-009-admin-tier-management)

**Verification:** Automated: [App.test.tsx](../../web-ui/src/__tests__/components/App.test.tsx), [AdministrationLayout.test.tsx](../../web-ui/src/__tests__/components/AdministrationLayout.test.tsx), [AdministrationOverview.test.tsx](../../web-ui/src/__tests__/components/AdministrationOverview.test.tsx); Manual: [Administration and setup interface acceptance](../../documentation/lanes/configuration.md#administration-and-setup-interface-acceptance)

**Status:** Implemented

---

### REQ-SETUP-020: Administration report timezone selection

**Intent:** An administrator can select a report timezone without losing an accepted deployed schedule value.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration presents report timezones as a dropdown of bundled IANA names, retaining accepted nonbundled values (AC2). Backend canonical-timezone validation remains authoritative. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-SETUP-020 AC1: renders canonical IANA timezone choices as a select) -->
2. An accepted stored timezone remains selected when it is absent from the bundled choices. <!-- @impl: web-ui/src/lib/iana-timezones.ts::ianaTimezoneOptions --> <!-- @test: web-ui/src/__tests__/lib/iana-timezones.test.ts (REQ-SETUP-020 AC2: preserves accepted stored timezone values) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-SETUP-020 AC2: retains an accepted stored timezone outside bundled choices) -->

**Constraints:** Backend report-setting validation remains authoritative.

**Priority:** P1

**Dependencies:** [REQ-SUB-027](subscription.md#req-sub-027-monthly-organization-usage-reports), [REQ-SETUP-018](#req-setup-018-stateless-environment-preview-and-bounded-execution)

**Verification:** Automated: [EnvironmentAreaFields.test.tsx](../../web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx), [iana-timezones.test.ts](../../web-ui/src/__tests__/lib/iana-timezones.test.ts); Manual: [Administration display inspection](../../documentation/lanes/configuration.md#administration-display-inspection)

**Status:** Implemented

---

### REQ-SETUP-021: Administration managed-environment status

**Intent:** Administration reports the deployed managed-environment state without confusing configuration with release freshness.

**Applies To:** Admin

**Acceptance Criteria:**

1. Managed-environment summaries prefer a retained release tag. Without a tag they distinguish disabled and unconfigured states; a retained tag can mask disabled status. <!-- @test: web-ui/src/__tests__/components/environment-areas.test.ts (REQ-SETUP-021 AC1: retained release tag takes summary precedence when managed environment is disabled) --> <!-- @impl: web-ui/src/components/admin/environment-areas.ts::environmentAreas --> <!-- @test: web-ui/src/__tests__/components/environment-areas.test.ts (REQ-SETUP-021 AC1: reports configured, disabled, and unconfigured managed-environment states) -->

**Constraints:** The authoritative managed-environment prefill remains the status source.

**Priority:** P1

**Dependencies:** [REQ-SETUP-013](#req-setup-013-managed-environment-configuration), [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read)

**Verification:** Automated: [environment-areas.test.ts](../../web-ui/src/__tests__/components/environment-areas.test.ts); Manual: [Administration display inspection](../../documentation/lanes/configuration.md#administration-display-inspection)

**Status:** Implemented

---

### REQ-SETUP-022: Initialization presentation and hydration

**Intent:** Administrators can identify Initialization and cannot mistake unloaded recovery defaults for deployed configuration.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration labels its bootstrap-recovery entry Initialization. <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @manual -->
2. A configured deployment keeps recovery hidden until existing values load, then shows Completed status. <!-- @impl: web-ui/src/components/setup/SetupWizard.tsx::SetupWizard --> <!-- @impl: web-ui/src/stores/setup.ts::loadExistingConfig --> <!-- @test: web-ui/src/__tests__/components/SetupWizard.test.tsx (REQ-SETUP-022 AC2: hydrates completed Enterprise initialization before rendering recovery) -->
3. Failed configured-deployment hydration shows a retryable load error without rendering recovery defaults. <!-- @impl: web-ui/src/components/setup/SetupWizard.tsx::SetupWizard --> <!-- @impl: web-ui/src/stores/setup.ts::loadExistingConfig --> <!-- @test: web-ui/src/__tests__/components/SetupWizard.test.tsx (REQ-SETUP-022 AC3: keeps configured recovery closed when hydration fails) --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (REQ-SETUP-022 AC3: reports hydration failure and permits retry) --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (REQ-SETUP-022 AC3: keeps configured recovery closed when provider prefill fails) -->
4. Configured recovery offers Review initialization. <!-- @impl: web-ui/src/components/setup/SetupWizard.tsx::SetupWizard --> <!-- @impl: web-ui/src/components/setup/WelcomeStep.tsx::WelcomeStep --> <!-- @test: web-ui/src/__tests__/components/SetupWizard.test.tsx (REQ-SETUP-022 AC4: labels configured recovery as initialization review) -->
5. Unconfigured first-run offers Start setup. <!-- @impl: web-ui/src/components/setup/SetupWizard.tsx::SetupWizard --> <!-- @impl: web-ui/src/components/setup/WelcomeStep.tsx::WelcomeStep --> <!-- @test: web-ui/src/__tests__/components/SetupWizard.test.tsx (REQ-SETUP-022 AC5: retains the first-run setup action) -->
6. Configured recovery displays the effective Default, Onboarding, SaaS, or Enterprise deployment mode from the setup-status response. <!-- @impl: src/routes/setup/handlers.ts::default --> <!-- @impl: web-ui/src/stores/setup.ts::loadExistingConfig --> <!-- @impl: web-ui/src/components/setup/WelcomeStep.tsx::WelcomeStep --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (REQ-SETUP-022 AC6: hydrates onboarding deployment mode from setup status) --> <!-- @test: web-ui/src/__tests__/components/SetupWizard.test.tsx (REQ-SETUP-022 AC6: shows the hydrated Onboarding deployment mode) -->
7. Configured recovery provides a direct return to Administration. <!-- @impl: web-ui/src/components/setup/SetupWizard.tsx::SetupWizard --> <!-- @test: web-ui/src/__tests__/components/SetupWizard.test.tsx (REQ-SETUP-022 AC7: returns configured Initialization to Administration) -->

**Constraints:** First-run Setup remains best-effort before any deployed configuration exists.

**Priority:** P1

**Dependencies:** [REQ-SETUP-005](#req-setup-005-post-setup-reconfiguration-requires-admin-auth), [REQ-SETUP-019](#req-setup-019-administration-and-analytics-shell)

**Verification:** Automated: [SetupWizard.test.tsx](../../web-ui/src/__tests__/components/SetupWizard.test.tsx), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts); Manual: [Administration navigation acceptance](../../documentation/lanes/configuration.md#administration-and-setup-interface-acceptance)

**Status:** Implemented

---

### REQ-SETUP-023: Environment catalog filtering

**Intent:** Administrators can narrow the loaded Environment catalog without adding another configuration read path.

**Applies To:** Admin

**Acceptance Criteria:**

1. Loaded Environment areas filter case-insensitively by label, area description, and current summary. <!-- @impl: web-ui/src/components/admin/environment-areas.ts::filterEnvironmentAreas --> <!-- @test: web-ui/src/__tests__/components/environment-areas.test.ts (REQ-SETUP-023 AC1: filters loaded areas by label, description, and current summary) -->
2. A query with no matching loaded area shows an empty result. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentIndex --> <!-- @manual -->
3. Overview and Environment present areas alphabetically by displayed label using the shared loaded projection; filtering preserves that order, current summaries, status and destination links. <!-- @impl: web-ui/src/components/admin/environment-areas.ts::environmentAreas --> <!-- @test: web-ui/src/__tests__/components/environment-areas.test.ts (REQ-SETUP-023 AC3: orders areas by displayed label without changing their summaries or authoritative input) --> <!-- @test: web-ui/src/__tests__/components/admin/McpEnvironment.test.tsx (REQ-SETUP-023 AC3: %s presents area links in displayed-label order and preserves portal status) -->

**Constraints:** Filtering remains client-side over the authoritative loaded response without requests, indexes, or persisted search state.

**Priority:** P1

**Dependencies:** [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read), [REQ-SETUP-019](#req-setup-019-administration-and-analytics-shell)

**Verification:** Automated: [environment-areas.test.ts](../../web-ui/src/__tests__/components/environment-areas.test.ts), [McpEnvironment.test.tsx](../../web-ui/src/__tests__/components/admin/McpEnvironment.test.tsx); Manual: [Administration and setup interface acceptance](../../documentation/lanes/configuration.md#administration-and-setup-interface-acceptance)

**Status:** Implemented

---

### REQ-SETUP-024: Routine OAuth identifier persistence

**Intent:** Administrators can remove saved non-secret OAuth identifiers without an internal Initialization compatibility submission erasing omitted values.

**Applies To:** Admin

**Acceptance Criteria:**

1. An explicitly blank GitHub App, GitHub OAuth, or Cloudflare OAuth client ID removes that saved identifier. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-SETUP-024: removes explicitly cleared non-secret OAuth client IDs in %j) -->
2. A blank GitHub App, GitHub OAuth, or Cloudflare OAuth replacement secret preserves the saved secret. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-SETUP-024: preserves saved OAuth secrets when replacements are blank in %j) -->
3. When the internal Initialization compatibility submission omits one of those client IDs, the saved identifier is preserved. <!-- @impl: src/routes/setup/index.ts::default --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-SETUP-024: omitted client IDs preserve stored values during internal initialization compatibility calls) -->

**Constraints:** Client IDs remain non-secret KV values; secret replacement remains encrypted and no-clobber on blank.

**Priority:** P0

**Dependencies:** [REQ-SETUP-018](#req-setup-018-stateless-environment-preview-and-bounded-execution), [REQ-GITHUB-008](github.md#req-github-008-enterprise-github-provider-configuration-via-setup), [REQ-AGENT-064](agents.md#req-agent-064-connect-to-cloudflare-via-oauth)

**Verification:** Automated: [admin-configuration-runs.test.ts](../../src/__tests__/routes/admin-configuration-runs.test.ts), [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts)

**Status:** Implemented

---

### REQ-SETUP-030: Custom integration OAuth scopes

**Intent:** Let administrators match a configured integration's OAuth client permissions without changing the default scope tiers.

**Applies To:** Admin

**Acceptance Criteria:**

1. In Environment → Integrations, administrators can enable separate custom scope lists for Cloudflare and GitHub OAuth App. The input appears only while enabled. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::CustomScopeFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-SETUP-030: %s shows scope input only when enabled and submits the edited list) -->
2. Environment Apply saves the normalized list or turns the override off. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-030: reviews, applies and disables %s custom scopes) -->
3. Environment rejects a custom list for an unusable OAuth client without saving; a usable deployment OAuth App can satisfy GitHub validation. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-030: %s rejects unreadable preserved OAuth credentials without mutation) --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-030: edits and resets active GitHub fallback scopes without blocking provider settings) -->
4. If GitHub App is selected but Connect still uses an OAuth App with custom scopes, Environment shows the active list and offers a reset. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-030: edits and resets active GitHub fallback scopes without blocking provider settings) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-SETUP-030: displays and resets saved scopes with GitHub App selected and active state %s) -->
5. An ordinary provider settings save that omits the override preserves it. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-030: edits and resets active GitHub fallback scopes without blocking provider settings) -->

6. When GitHub provider resolution cannot be verified, Environment keeps saved scopes resettable without marking them active. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-030: settings stay readable when the selected GitHub secret cannot be decrypted) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-SETUP-030: displays and resets saved scopes with GitHub App selected and active state %s) -->
7. Reading custom scope settings does not migrate saved GitHub secrets. <!-- @impl: src/lib/github-token.ts::inspectGithubProviderSource --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SEC-006: GitHub Setup secret remains unchanged after %s) -->

**Constraints:**

- One scope per line; Cloudflare colon shorthand maps to dot IDs.
- Scope changes do not rewrite user grants. Review is read-only ([REQ-SETUP-018](#req-setup-018-stateless-environment-preview-and-bounded-execution)).
- User authorization follows [REQ-AGENT-028](agents.md#req-agent-028-deploy-credential-token-creation-ux), [REQ-AGENT-313](agents.md#req-agent-313-cloudflare-custom-oauth-scope-requests), and [REQ-GITHUB-317](github.md#req-github-317-additive-github-connection-and-scope-contract).

**Priority:** P1

**Dependencies:** [REQ-SETUP-018](#req-setup-018-stateless-environment-preview-and-bounded-execution), [REQ-AGENT-028](agents.md#req-agent-028-deploy-credential-token-creation-ux)

**Verification:** Automated: [Admin preview and apply](../../src/__tests__/routes/admin-configuration-preview.test.ts), [Admin editor](../../web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx)

**Status:** Implemented

---

### REQ-SETUP-031: Restrict managed Cloudflare OAuth accounts

**Intent:** An administrator can limit which Cloudflare accounts users can connect or select, independently of OAuth scopes and API execution.

**Applies To:** System

**Acceptance Criteria:**

1. Administration offers an optional one-ID-per-line account list independently of custom scopes. Review is read-only. Apply alone validates and saves unique normalized IDs or clears the policy. Omission preserves it. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-031: reviews, saves, preserves and clears normalized Cloudflare account IDs) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (REQ-SETUP-031: allowed account IDs are optional and independent of custom scopes) -->
2. Cloudflare Connect rejects grants with no allowed account and keeps the saved grant. Managed OAuth discovery and selection require grant access and policy approval. This includes the dedicated selector and legacy account-only PUT. Policy changes filter account discovery and saved selection immediately, without revoking the grant. <!-- @impl: src/lib/cloudflare-token.ts::connectCloudflare --> <!-- @impl: src/lib/cloudflare-token.ts::setCloudflareAccount --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-SETUP-031: filters mixed grants, preserves a prior grant on rejection and enforces a changed account policy) --> <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (REQ-SETUP-031: applies account-only selection policy to %s credentials only when OAuth) -->
3. The Connect account list does not filter or restrict API requests. Codeflare forwards managed requests with the bound owner’s valid token; Cloudflare enforces its grant. Explicit caller credentials, Cloudflare Access login, and administrator Browser Run are unchanged. <!-- @impl: src/cloudflare-browser-interceptor.ts::managedOwnerToken --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (forwards global zone discovery and Cloudflare permissions (Enterprise: %s)) --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (does not apply managed policy to explicitly supplied credentials) --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (keeps stored Enterprise PAT and administrator Browser Run outside the managed OAuth account policy) -->

**Constraints:** The allowlist neither narrows the grant nor limits it to the selected account. The selected account is a default for tools, not an execution boundary.

**Priority:** P1

**Dependencies:** [REQ-SETUP-018](#req-setup-018-stateless-environment-preview-and-bounded-execution), [REQ-SETUP-030](#req-setup-030-custom-integration-oauth-scopes), [REQ-AGENT-064](agents.md#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-AGENT-078](agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary)

**Verification:** Automated: [Environment fields](../../web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx), [administration preview and apply](../../src/__tests__/routes/admin-configuration-preview.test.ts), [OAuth lifecycle](../../src/__tests__/routes/cloudflare-oauth.test.ts), [managed API forwarding](../../src/__tests__/cloudflare-browser-interceptor.test.ts), [D1 connection policy](../../host/__tests__/cloudflare-oauth-account-policy.test.js)

**Status:** Implemented

---

### REQ-SETUP-025: Responsive Administration scrolling

**Intent:** Administrators can reach routine controls at every supported viewport size.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration remains vertically scrollable at supported mobile, tablet, and desktop viewport sizes. <!-- @impl: web-ui/src/styles/administration.css::.admin-shell --> <!-- @manual -->
2. Opening a different Administration page after scrolling shows its title below navigation. Changing only the Analytics query preserves the scroll position. <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @impl: web-ui/src/components/admin/AnalyticsPage.tsx::AnalyticsPage --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyAnalyticsLayout) -->
3. The mobile navigation drawer receives focus on open and returns it to the menu on dismissal. <!-- @impl: web-ui/src/components/admin/AdministrationLayout.tsx::AdministrationLayout --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyAnalyticsLayout) -->

**Constraints:** Application-shell overflow behavior remains unchanged.

**Priority:** P1

**Dependencies:** [REQ-SETUP-019](#req-setup-019-administration-and-analytics-shell)

**Verification:** Automated: [Administration navigation in packaged Chromium](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Administration and setup interface acceptance](../../documentation/lanes/configuration.md#administration-and-setup-interface-acceptance)

**Status:** Implemented

---

### REQ-SETUP-032: Deployment branding

**Intent:** Let administrators customize the application without a build, hostname change or unintended preference reset.

**Applies To:** Admin

**Acceptance Criteria:**

1. Branding and Domain presents independent Branding and Custom domain editors. <!-- @impl: web-ui/src/components/admin/BrandingSettings.tsx::BrandingSettings --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (saves only changed branding fields and keeps domain review and execution independent) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (saves and clears branding independently without touching DNS) -->
2. Only administrators can read and write settings through the branding editor API. <!-- @impl: src/routes/admin/configuration.ts::default --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (restricts branding reads and writes to administrators) -->
3. Explain icon limits before selection. <!-- @impl: web-ui/src/components/admin/BrandingSettings.tsx::BrandingSettings --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (explains defaults and icon limits before selection and sends explicit clears) -->
4. Fit a static PNG, JPEG or WebP up to 2 MiB and 2048 × 2048 proportionally onto a transparent 96 × 96 canvas before upload. <!-- @impl: web-ui/src/lib/brand-icon.ts::normalizeBrandIcon --> <!-- @test: web-ui/src/__tests__/lib/brand-icon.test.ts (fits static PNG, JPEG and WebP proportionally on a transparent 96x96 canvas and returns only clean PNG data) --> <!-- @test: web-ui/src/__tests__/lib/brand-icon.test.ts (rejects oversized frame headers, spoofed types and animation before decoding) --> <!-- @test: web-ui/src/__tests__/lib/brand-icon.test.ts (accepts 2 MiB but rejects one extra byte before decode) -->
5. Store only a validated static 96 × 96 PNG up to 64 KiB. <!-- @impl: src/routes/admin/configuration.ts::default --> <!-- @impl: src/lib/brand-icon.ts::validateBrandIcon --> <!-- @test: src/__tests__/lib/brand-icon.test.ts (rejects noncanonical PNG data URLs, malformed base64 and oversized binaries) --> <!-- @test: src/__tests__/lib/brand-icon.test.ts (rejects bad signatures, checksums, dimensions and non-canvas PNG structure) -->
6. Cache by digest and stop referencing old versions on replacement or removal. <!-- @impl: src/routes/branding.ts::brandingIcons --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (caches only the current normalized icon under its digest) -->
7. Administrators can preview, save and reset the deployment font from 35 choices grouped into 20 monospace and 15 proportional options. Reject unsupported choices without changing other branding. <!-- @impl: src/lib/brand-fonts.ts::brandFonts --> <!-- @impl: src/lib/brand-fonts.ts::monospaceFonts --> <!-- @impl: src/lib/brand-fonts.ts::proportionalFonts --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-032: all 35 Branding choices survive a save and reload at the selected scale) --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (previews all bundled families without changing the saved font) --> <!-- @impl: web-ui/src/components/admin/BrandingSettings.tsx::BrandingSettings --> <!-- @impl: src/lib/branding.ts::brandingPatch --> <!-- @impl: src/lib/branding-storage.ts::patchBranding --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (previews the font locally and saves or resets it independently) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (persists only supported font choices and preserves independent branding edits) -->

**Constraints:**

- Trim titles and accept up to 32 printable ASCII characters. <!-- @impl: src/lib/branding.ts::brandingPatch --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (validates the trimmed printable title and six-digit background color before saving) -->
- A configured color uses six hexadecimal digits after `#`. <!-- @impl: src/lib/branding.ts::brandingPatch --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (saves and clears branding independently without touching DNS) -->
- Concurrent partial saves preserve omitted fields, keeping image bytes and digest together. <!-- @impl: src/lib/branding-storage.ts::patchBranding --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (preserves both edits when title and icon removal overlap) --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-032: independent branding patches preserve omitted fields in either commit order) -->

**Priority:** P1

**Dependencies:** [REQ-SETUP-019](#req-setup-019-administration-and-analytics-shell)

**Verification:** Automated: [editor](../../web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx), [administration](../../src/__tests__/routes/admin-configuration.test.ts), [conversion](../../web-ui/src/__tests__/lib/brand-icon.test.ts), [validation](../../src/__tests__/lib/brand-icon.test.ts), [storage](../../host/__tests__/branding-storage.test.js)

**Status:** Implemented

---

### REQ-SETUP-038: Personal appearance policy

**Intent:** Let administrators decide whether users can personalize the deployment defaults.

**Applies To:** Admin

**Acceptance Criteria:**

1. Only administrators can change **Allow personal overrides**, one Branding switch for accent color, font and UI scale together. <!-- @impl: web-ui/src/components/admin/BrandingSettings.tsx::BrandingSettings --> <!-- @impl: src/lib/branding.ts::brandingPatch --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (saves the personal override switch independently and restores it on reopen) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (only accepts an explicit boolean override policy from an administrator) -->
2. Personal overrides start off on new and upgraded deployments. <!-- @impl: src/lib/branding-storage.ts::readBranding --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-032: personal overrides require opt-in and survive unrelated saves and tips resets) --> <!-- @test: src/__tests__/routes/preferences.test.ts (rejects disabled appearance writes and invalid or mixed personal edits before saving) -->
3. Unrelated Branding edits and dashboard tips resets preserve the switch. <!-- @impl: src/lib/branding-storage.ts::patchBranding --> <!-- @impl: src/lib/branding-storage.ts::resetDashboardTips --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-032: personal overrides require opt-in and survive unrelated saves and tips resets) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-SETUP-032](#req-setup-032-deployment-branding)

**Verification:** Automated: [Branding editor](../../web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx), [administration](../../src/__tests__/routes/admin-configuration.test.ts), [storage](../../host/__tests__/branding-storage.test.js), [preferences](../../src/__tests__/routes/preferences.test.ts)

**Status:** Implemented

---

### REQ-SETUP-039: Account appearance

**Intent:** Keep personal choices with the signed-in user and inherit current administrator defaults for everything else.

**Applies To:** User

**Acceptance Criteria:**

1. When enabled, save each explicit appearance choice only for the authenticated account across devices. <!-- @impl: src/routes/preferences.ts::app --> <!-- @impl: src/lib/branding-storage.ts::patchAppearance --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-SETUP-034: saves only the current account’s overrides and resets them without changing other preferences) --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (saves individual appearance edits and resets all three to current admin defaults) -->
2. Apply saved choices independently. Unset fields follow current Branding defaults. <!-- @impl: web-ui/src/lib/brand.ts::effectiveAppearance --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (REQ-SETUP-034: applies only the active account’s choices and follows new defaults after reset) -->
3. Reject personal edits and resets while overrides are disabled. <!-- @impl: src/lib/branding-storage.ts::patchAppearance --> <!-- @test: src/__tests__/routes/preferences.test.ts (rejects disabled appearance writes and invalid or mixed personal edits before saving) --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-034: account appearance inherits omitted fields and respects policy and reset) -->
4. Ignore saved choices while disabled and restore them when re-enabled. <!-- @impl: src/lib/branding-storage.ts::readAppearance --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-SETUP-034: saves only the current account’s overrides and resets them without changing other preferences) -->
5. **Reset to admin defaults** clears all three choices without changing other preferences or accounts. <!-- @impl: src/lib/branding-storage.ts::patchAppearance --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-034: account appearance inherits omitted fields and respects policy and reset) --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (saves individual appearance edits and resets all three to current admin defaults) -->
6. Retained Terminal panes follow accent changes and resets without losing transparency or cursor visibility state. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (updates retained Terminal colors on accent edits and reset (transparent=%s)) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-SETUP-038](#req-setup-038-personal-appearance-policy)

**Verification:** Automated: [preferences](../../src/__tests__/routes/preferences.test.ts), [storage](../../host/__tests__/branding-storage.test.js), [workspace](../../web-ui/src/__tests__/components/preferences-hydration.test.tsx), [Terminal](../../web-ui/src/__tests__/hooks/useTerminal.test.ts)

**Status:** Implemented

---

### REQ-SETUP-035: Dashboard tips default and reset

**Intent:** Let administrators set the starting visibility of tips without overriding personal choices by accident.

**Applies To:** Admin

**Acceptance Criteria:**

1. Dashboard tips start off on both new and upgraded deployments. <!-- @impl: src/lib/branding-storage.ts::readBranding = tipsDefault: false --> <!-- @impl: src/lib/branding-storage.ts::readTipsPolicy --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-035: old branding starts with tips off and resets only invalidate personal choices) --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-035: reset also works before the first branding edit) -->
2. Saving **Show dashboard tips by default** in Branding changes the default only for people without a personal choice. <!-- @impl: web-ui/src/components/admin/BrandingSettings.tsx::BrandingSettings = Show dashboard tips by default --> <!-- @impl: src/lib/branding-storage.ts::patchBranding = tips_default = COALESCE(?, tips_default) --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (saves the dashboard tips default independently and restores it on reopen) --> <!-- @test: src/__tests__/routes/preferences.test.ts (keeps explicit choices across devices and default changes until a reset) -->
3. Only a confirmed administrator reset makes everyone inherit the saved dashboard tips default again. It leaves unrelated preferences and unsaved branding edits alone. <!-- @impl: web-ui/src/components/admin/BrandingSettings.tsx::resetTips = Reset dashboard tips for all users? --> <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @impl: src/lib/branding-storage.ts::resetDashboardTips = tips_revision = tips_revision + 1 --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-035: reset also works before the first branding edit) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (changes the tips default independently and requires an explicit admin reset) --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (confirms resetting all users’ tips separately without saving drafts) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-SETUP-032](#req-setup-032-deployment-branding)

**Verification:** Automated: [Branding editor](../../web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx), [Administration](../../src/__tests__/routes/admin-configuration.test.ts), [Migration and reset](../../host/__tests__/branding-storage.test.js), [Account choices](../../src/__tests__/routes/preferences.test.ts)

**Status:** Implemented

---

### REQ-SETUP-034: Workspace branding presentation

**Intent:** Show users the deployment identity from first paint without losing their personal appearance preferences.

**Applies To:** User

**Acceptance Criteria:**

1. Show the saved title on the Dashboard and startup loader, defaulting to CODEFLARE. <!-- @impl: src/lib/branding.ts::brandedDocument --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: src/__tests__/index.test.ts (REQ-SETUP-034: deliver safe branding before the startup script without stale HTML validators) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SETUP-034: shows the configured title and only an uploaded Dashboard icon) --> <!-- @test: host/__tests__/app-boot.test.js (REQ-SETUP-034: branding wins over personal color and the default wordmark from first paint) -->
2. Show an icon to the left of the Dashboard title only when uploaded. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SETUP-034: shows the configured title and only an uploaded Dashboard icon) -->
3. Before authentication, use the [deployment accent](../../documentation/lanes/configuration.md#branding-and-domain) or default blue for the initial tint, never a browser-local personal color. <!-- @impl: web-ui/boot.js::applyBootAccent --> <!-- @test: host/__tests__/app-boot.test.js (REQ-SETUP-034: a shared browser never supplies a previous account accent before authentication) --> <!-- @test: host/__tests__/app-boot.test.js (REQ-SETUP-034: branding wins over personal color and the default wordmark from first paint) -->
4. The loader uses the deployment font. The Codeflare interface, including retained Chat and both Vibe and Terminal button labels, uses the effective font or original families when cleared. <!-- @impl: web-ui/src/styles/floating-terminal-buttons.css::.floating-btn-label --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyButtonLabelTypography) --> <!-- @impl: src/lib/branding.ts::brandedDocument --> <!-- @impl: web-ui/src/lib/brand.ts::applyBranding --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerHint) --> <!-- @test: src/__tests__/index.test.ts (REQ-SETUP-034: a font alone reaches the launch document and clears on reset) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (propagates the deployment font and its reset to retained Chat) -->
5. Changing family alone preserves text sizes and the fixed-width fonts of code and IDE editor content. Terminal uses the selected monospace family. Proportional selections keep the JetBrains Mono terminal grid. <!-- @impl: web-ui/src/lib/brand.ts::terminalFontFamily --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (uses grid-safe Branding fonts for %s) --> <!-- @impl: web-ui/src/index.css::html[data-brand-font] :is(pre, code, kbd, samp) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--pi-mono --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyFixedWidthCode) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerHint) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-terminal-and-editor-fonts -->
6. The 30 [bundled Branding alternatives](../../documentation/lanes/configuration.md#branding-and-domain) load their Latin fonts from Codeflare without local installation. <!-- @impl: web-ui/public/fonts/mono.css::@font-face = src: url('./inter.woff2') --> <!-- @impl: web-ui/public/fonts/mono.css::@font-face = src: url('./fira-code.woff2') --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyBrandFonts) -->
7. On reload, Dashboard receives the saved tips default and recognizes a reset even when all other branding is unchanged. <!-- @impl: src/lib/branding.ts::brandedDocument = data-brand-tips --> <!-- @impl: src/lib/branding.ts::brandedDocument = data-brand-tips-revision --> <!-- @test: src/__tests__/index.test.ts (REQ-SETUP-034: the launch document carries the saved tips default and reset revision) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-SETUP-032](#req-setup-032-deployment-branding), [REQ-SETUP-035](#req-setup-035-dashboard-tips-default-and-reset), [REQ-AUTH-029](authentication.md#req-auth-029-application-startup-wordmark)

**Verification:** Automated: [startup](../../host/__tests__/app-boot.test.js), [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [appearance](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [shell](../../src/__tests__/index.test.ts), [Chat](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [browser typography](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Terminal and editor fonts](../../documentation/lanes/terminal-and-ide.md#check-terminal-and-editor-fonts)

**Status:** Implemented

---

### REQ-SETUP-036: Deployment UI scale

**Intent:** Let administrators compare interface and terminal sizes before changing the workspace defaults.

**Applies To:** Admin

**Acceptance Criteria:**

1. Preview interface and terminal text together without applying the new scale to the workspace until save succeeds. <!-- @impl: web-ui/src/components/admin/BrandingSettings.tsx::BrandingSettings --> <!-- @test: web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx (previews UI scale locally and applies it to the workspace only after save) -->
2. Save only 80%, 90%, 100%, 110% or 120% for the deployment. An invalid scale rejects the entire edit. <!-- @impl: src/lib/brand-fonts.ts::uiScales = [80, 90, 100, 110, 120] --> <!-- @impl: src/lib/branding.ts::brandingPatch --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (limits UI scale to the five admin choices and rejects invalid edits atomically) -->
3. New and upgraded deployments default to 90%. <!-- @impl: src/lib/branding-storage.ts::readBranding = uiScale: 90 --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-036: scale defaults to 90 and survives unrelated saves and tip resets) --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (limits UI scale to the five admin choices and rejects invalid edits atomically) -->
4. Unrelated edits and dashboard tips resets preserve the saved scale. <!-- @impl: src/lib/branding-storage.ts::patchBranding --> <!-- @impl: src/lib/branding-storage.ts::resetDashboardTips --> <!-- @test: host/__tests__/branding-storage.test.js (REQ-SETUP-036: scale defaults to 90 and survives unrelated saves and tip resets) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-SETUP-032](#req-setup-032-deployment-branding)

**Verification:** Automated: [editor](../../web-ui/src/__tests__/components/admin/BrandingSettings.test.tsx), [administration](../../src/__tests__/routes/admin-configuration.test.ts), [storage](../../host/__tests__/branding-storage.test.js)

**Status:** Implemented

---

### REQ-SETUP-037: Workspace UI scale

**Intent:** Keep workspace text and spacing consistent across surfaces without shrinking mobile touch targets.

**Applies To:** User

**Acceptance Criteria:**

1. Apply the saved scale once to interface type and spacing relative to the browser’s preferred text size, without changing browser zoom. <!-- @impl: src/lib/branding.ts::brandedDocument = data-brand-scale --> <!-- @impl: web-ui/src/index.css::html = font-size: 90% --> <!-- @test: src/__tests__/index.test.ts (REQ-SETUP-034: a font alone reaches the launch document and clears on reset) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardHover) -->
2. Scale shared button text, padding and gaps, including Reset in Settings. <!-- @impl: web-ui/src/styles/button.css::.button[data-size="sm"] --> <!-- @impl: web-ui/src/styles/settings-panel.css::.settings-panel button.button --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardHover) -->
3. Scale Terminal cells from 14 CSS px at 100%, refitting retained panes on font or scale changes. <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (refits a retained terminal after font and scale changes without re-opening it) --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal = fontSize: 14 * readUiScale() / 100 --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (uses the saved %s percent scale for terminal cells) -->
4. Embedded Vibe applies the same scale to transcript and composer text. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame = --codeflare-ui-scale --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (propagates the deployment font and its reset to retained Chat) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-terminal-and-editor-fonts -->
5. Terminal and Vibe button labels scale together. <!-- @impl: web-ui/src/styles/floating-terminal-buttons.css::.floating-btn-label --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyButtonLabelTypography) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-terminal-and-editor-fonts -->
6. On mobile, shared buttons (including Setup’s Add button) and Guided Setup’s Continue button stay at least 44 px tall. <!-- @impl: web-ui/src/styles/button.css::.button = min-block-size: 44px --> <!-- @impl: web-ui/src/styles/configure-step.css::.email-input-row .button[data-size="sm"] = min-height: 44px --> <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @impl: web-ui/src/components/ui/Button.tsx::Button --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardHover) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-SETUP-036](#req-setup-036-deployment-ui-scale)

**Verification:** Automated: [launch](../../src/__tests__/index.test.ts), [workspace](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Terminal](../../web-ui/src/__tests__/hooks/useTerminal.test.ts), [Vibe](../../web-ui/src/__tests__/components/PiWebChat.test.tsx); Manual: [font and scale checks](../../documentation/lanes/terminal-and-ide.md#check-terminal-and-editor-fonts)

**Status:** Implemented

---

### REQ-SETUP-033: Installed mobile branding

**Intent:** Give installed applications the configured identity while preserving installation and launch behavior.

**Applies To:** User

**Acceptance Criteria:**

1. Use the saved title and icon independently in the manifest and Apple home-screen metadata. Keep the existing install defaults for unset fields, start URL and display mode. <!-- @impl: src/lib/branding.ts::brandedManifest --> <!-- @impl: src/lib/branding.ts::brandedDocument --> <!-- @test: src/__tests__/index.test.ts (REQ-SETUP-033: installed manifest preserves launch identity with title=%s icon=%s) --> <!-- @test: src/__tests__/index.test.ts (REQ-SETUP-034: deliver safe branding before the startup script without stale HTML validators) -->
2. Serve versioned 192 and 512 px PNGs derived from the validated icon, not the original upload. <!-- @impl: src/routes/branding.ts::mobileBrandIcon --> <!-- @impl: src/lib/brand-install-icon.ts::installIcon --> <!-- @test: src/__tests__/index.test.ts (REQ-SETUP-033: install images only resolve for current version and supported sizes) --> <!-- @test: src/__tests__/lib/brand-install-icon.test.ts (REQ-SETUP-033: scales RGB and RGBA with all PNG filters to %i square) -->
3. During slow standalone startup show the uploaded icon above the same title as the Dashboard. Normal tabs retain the wordmark alone. <!-- @impl: web-ui/boot.js::show --> <!-- @test: host/__tests__/app-boot.test.js (REQ-SETUP-033: mobile splash pairs the installed icon and title only in standalone mode) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#application-startup-acceptance -->

**Constraints:**

- Native splash composition and refresh timing belong to the browser and OS.
- Do not delay application readiness waiting for an image. <!-- @impl: web-ui/boot.js::dismiss --> <!-- @test: host/__tests__/app-boot.test.js (REQ-SETUP-033: mobile splash pairs the installed icon and title only in standalone mode) -->

**Priority:** P1

**Dependencies:** [REQ-SETUP-034](#req-setup-034-workspace-branding-presentation)

**Verification:** Automated: [metadata](../../src/__tests__/index.test.ts), [install images](../../src/__tests__/lib/brand-install-icon.test.ts), [startup](../../host/__tests__/app-boot.test.js), [geometry](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [application startup acceptance](../../documentation/lanes/terminal-and-ide.md#application-startup-acceptance)

**Status:** Implemented

---

### REQ-SETUP-026: Workspace Administration entry

**Intent:** Administrators have one workspace route into routine administration and recovery.

**Applies To:** Admin

**Acceptance Criteria:**

1. Completed deployments expose one link to Administration in the last workspace Settings group for administrators in every mode. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-SETUP-026 AC1-AC2: routes all admin access through one Administration entry) -->
2. Workspace Settings exposes no duplicate user-management or bootstrap-recovery action. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-SETUP-026 AC1-AC2: routes all admin access through one Administration entry) -->
3. The Administration title uses the current accent color whether the group is open or closed. <!-- @manual: documentation/lanes/configuration.md#routine-administration -->

**Constraints:** Administration route contents remain mode-gated by [REQ-SETUP-019](#req-setup-019-administration-and-analytics-shell) AC2.

**Priority:** P1

**Dependencies:** [REQ-SETUP-019](#req-setup-019-administration-and-analytics-shell), [REQ-AUTH-018](authentication.md#req-auth-018-admin-user-management), [REQ-AUTH-023](authentication.md#req-auth-023-admin-user-browsing-and-mode-specific-controls)

**Verification:** Automated: [SettingsPanel.test.tsx](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx); Manual: [Administration title](../../documentation/lanes/configuration.md#routine-administration)

**Status:** Implemented

---

<a id="req-enterprise-006-deploy-time-aig-secrets-and-enterprise_mode-var"></a>
### REQ-ENTERPRISE-006: Deploy-Time AIG Secrets and ENTERPRISE_MODE Var

**Intent:** Enterprise configuration must be supplied at deploy time through Worker bindings, kept secret where appropriate, and default to off.

**Applies To:** Admin

**Acceptance Criteria:**

1. `AIG_GATEWAY_URL` and `AIG_TOKEN` may be configured as Worker secrets so they are not stored in plaintext config or exposed to the container. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @manual: Inspect the deployed Worker bindings and a running container environment; confirm the values are secret bindings and absent from the container. -->
2. Enterprise mode is a non-secret deployment setting; dynamic route catalog and default remain wizard-managed KV configuration. <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @impl: src/routes/setup/index.ts::default --> <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @manual -->
3. Enterprise Mode is off by default: an absent or empty `ENTERPRISE_MODE` binding resolves to disabled. <!-- @impl: src/lib/subscription.ts::isEnterpriseMode --> <!-- @test: src/__tests__/lib/enterprise-mode.test.ts (REQ-ENTERPRISE-001 AC1 / REQ-ENTERPRISE-006 AC3: isEnterpriseMode) -->
4. When `ENTERPRISE_MODE` is enabled, sanctioned Gateway requests fail closed (503) if the resolved AI Gateway URL (saved configuration or deploy-secret fallback, [REQ-ENTERPRISE-314](models-and-routing.md#req-enterprise-314-effective-ai-gateway-credentials)) is missing or fails the documented account-and-gateway identity parse. <!-- @impl: src/llm-interceptor.ts::LlmInterceptor --> <!-- @test: src/__tests__/llm-interceptor.test.ts (AC7: returns 503 when AIG_GATEWAY_URL is unset and never fetches) --> <!-- @test: src/__tests__/llm-interceptor.test.ts (AC7: returns 503 when AIG_GATEWAY_URL is unparseable (no /v1/{acct}/{gw}) and never fetches) --> <!-- @impl: src/container/container-interception.ts::llm -->
5. The GitHub `enterprise` environment admits deployments only from `main` and `develop`. The separate `enterprise integration` environment follows its own admission policy. <!-- @manual: Inspect GitHub environment branch policies and compare retained deployment records; do not dispatch a deployment. -->

**Constraints:**

- The enterprise flag is evaluated from deploy-time bindings, consistent with [REQ-SETUP-003](setup.md#req-setup-003-three-deployment-modes).
- Both Enterprise environments remain distinct manual-dispatch targets under [REQ-OPS-001](operations.md#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline) AC2; target selection does not admit a deployment.
- Container env receives the enterprise flag and nonsecret route hints, including the catalog and selected default route, never session state. Gateway URL, token and account ID remain Worker-only.
- The resolved AI Gateway URL uses wizard KV before the deploy-secret fallback and is the single source for account and gateway coordinates; no separate account-ID binding is required.
- The Workers VPC `EGRESS` binding is enterprise-only, committed disabled, and injected at deploy only when enterprise mode is active; default, fork, and test deployments remain unaffected.
- A missing `EGRESS` binding fails strict egress closed; non-enterprise and toggle-off deployments remain inert.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-SETUP-003](setup.md#req-setup-003-three-deployment-modes)

**Verification:** Automated: [enterprise-mode.test.ts](../../src/__tests__/lib/enterprise-mode.test.ts), [llm-interceptor.test.ts](../../src/__tests__/llm-interceptor.test.ts); Manual: [Setup credential boundary record acceptance](../../documentation/lanes/configuration.md#setup-credential-boundary-record-acceptance)

**Status:** Implemented

---

### REQ-ENTERPRISE-313: Enterprise Access application scope

**Intent:** Enterprise host coverage preserves normal session authentication while allowing only the scoped public Vault worker registration fetch.

**Applies To:** Admin

**Acceptance Criteria:**

1. When Enterprise Mode is enabled, the setup-created CF Access application is host-scoped, with no path suffix, so the session cookie covers all paths uniformly; non-enterprise deployments retain the existing application-path scope. <!-- @impl: src/routes/setup/access.ts::handleCreateAccessApp --> <!-- @test: src/__tests__/routes/setup/access.test.ts (enterprise mode creates a host-scoped app (bare host domain + whole-host destination)) -->
2. Enterprise setup provisions a higher-priority public service-worker bypass and stores its app ID after policy success. Provisioning errors receive best-effort handling, but the preceding saved-ID read can abort Setup. New-app rollback is attempted on policy failure; non-enterprise creates none. <!-- @impl: src/routes/setup/access.ts::handleCreateAccessApp --> <!-- @test: src/__tests__/routes/setup/access.test.ts (Setup Access) -->

**Constraints:** The public exception is limited to the Vault service-worker route, not Vault content or authentication.

**Priority:** P1

**Dependencies:** [REQ-SETUP-012](#req-setup-012-setup-wizard-step-sequence), [REQ-ENTERPRISE-006](#req-enterprise-006-deploy-time-aig-secrets-and-enterprise_mode-var)

**Verification:** Automated: [access.test.ts](../../src/__tests__/routes/setup/access.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-008: Enterprise Frontend Surface Suppression

**Intent:** Each deployment shows only applicable billing, quota, routing, and user-administration surfaces.

**Applies To:** User

**Acceptance Criteria:**

1. The "Manage Subscriptions" entry in Settings → Administration renders only in SaaS mode. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/enterprise-surface-suppression.test.tsx (REQ-ENTERPRISE-008 AC1-AC2 and REQ-SETUP-026 AC1-AC2: SettingsPanel and session mode) -->
2. The Standard/Pro session-mode selector renders only in SaaS mode; in enterprise every user is implicitly Pro (advanced) per [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode) AC2, and onboarding/default deployments have no Standard/Pro plans. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/enterprise-surface-suppression.test.tsx (REQ-ENTERPRISE-008 AC2: SessionSection mode selector) -->
3. The monthly-quota warning banners and their "Upgrade" calls-to-action render only in SaaS mode. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/enterprise-layout-suppression.test.tsx (REQ-ENTERPRISE-008 AC3: quota banners render only in SaaS mode) -->
4. An Enterprise user newly provisioned through Access reaches [managed Guided Setup](authentication.md#req-auth-015-guided-onboarding-flow), never a subscription selector or self-serve waitlist. Completion or skipping leads home. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (shows managed setup on Enterprise replay without subscription guidance) --> <!-- @test: web-ui/src/__tests__/components/enterprise-app-routing.test.tsx (REQ-ENTERPRISE-008 AC4: enterprise first-login routing) -->

**Constraints:**

- Billing, quota, and session-mode surfaces depend on SaaS mode.
- Administrator user-management availability depends on enterprise mode ([REQ-ENTERPRISE-015](#req-enterprise-015-enterprise-setup-user-administration-suppression)).
- Routing availability depends on enterprise mode.
- Deployment-mode gates never depend on user tier.
- Workspace Administration entry visibility is role-gated by [REQ-SETUP-026](setup.md#req-setup-026-workspace-administration-entry).
- Personal usage data and account actions are governed separately by [REQ-SUB-022](subscription.md#req-sub-022-cross-mode-personal-usage-data) and [REQ-SUB-023](subscription.md#req-sub-023-deployment-mode-account-actions).
- `GET /api/user` exposes both signals to `sessionStore`; `GET /api/auth/status` also exposes `saasMode` for `SubscribeGuard`.
- Enterprise's public `/public/auth/providers` projection is empty; SPA root navigation cannot select the marketing login from configured Access IdPs; default, onboarding and SaaS provider projections remain unchanged. <!-- @impl: src/index.ts::app --> <!-- @test: src/__tests__/index.test.ts (REQ-ENTERPRISE-008/REQ-AUTH-022: Enterprise public providers cannot select a SaaS login on SPA root navigation) -->
- Other suppression is render-only, preserving non-enterprise component paths and stored user state.
- Billing and session-mode visibility includes the client SaaS redirect, subscription, mode selector, quota banner, and first-login routing; backend rules remain in [REQ-ENTERPRISE-009](security.md#req-enterprise-009-enterprise-backend-route-hardening) and [REQ-ENTERPRISE-307](security.md#req-enterprise-307-enterprise-stripe-route-boundary).

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-ENTERPRISE-002](subscription.md#req-enterprise-002-subscription-ui-hidden-and-subscribe-route-guarded), [REQ-ENTERPRISE-010](authentication.md#req-enterprise-010-access-gated-jit-user-provisioning), [REQ-SUB-023](subscription.md#req-sub-023-deployment-mode-account-actions)

**Verification:** Automated: [enterprise-surface-suppression.test.tsx](../../web-ui/src/__tests__/components/enterprise-surface-suppression.test.tsx), [enterprise-layout-suppression.test.tsx](../../web-ui/src/__tests__/components/enterprise-layout-suppression.test.tsx), [OnboardingPage.test.tsx](../../web-ui/src/__tests__/components/OnboardingPage.test.tsx), [enterprise-app-routing.test.tsx](../../web-ui/src/__tests__/components/enterprise-app-routing.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-312: Admin Access group configuration

**Intent:** Enterprise Setup manages admin Access groups separately from email admins and model-routing groups.

**Applies To:** Admin

**Acceptance Criteria:**

1. Admin groups persist as comma-joined setup state through the setup configuration endpoint; an empty list deletes the key. They are excluded from per-group routing: only user Access-group keys may carry routing entries. <!-- @impl: src/lib/kv-keys.ts::SETUP_KEYS --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-014: persists the admin access groups comma-joined) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-014: clears the admin access-group key when the array is empty) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (REQ-ENTERPRISE-014: GET /prefill splits the stored admin-group CSV back into an array) -->
2. Setup renders optional admin-group chips beside unchanged email admins, round-trips them through prefill, and excludes them from per-group routing cards. <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @impl: web-ui/src/stores/setup.ts::setupStore --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (Setup Store) -->
3. Setup reads and writes these groups only in Enterprise mode. Non-Enterprise Setup request and response shapes remain byte-identical to their prior behavior. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-014: ignores adminAccessGroup in non-enterprise mode (regression)) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /prefill omits the enterprise extras when ENTERPRISE_MODE is unset (regression)) --> <!-- @manual -->

**Constraints:** Configuring an admin group does not make it a routing group.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-012](#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list)

**Verification:** Automated: [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts), [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts); Manual: [Admin group mode isolation acceptance](../../documentation/lanes/authentication.md#admin-group-mode-isolation-acceptance)

**Status:** Implemented

---

### REQ-ENTERPRISE-012: Setup-Configured Dynamic-Route Catalog and Access-Group List

**Intent:** An enterprise admin must manage an unlimited set of Cloudflare Access groups and an unlimited set of gateway dynamic routes from the setup wizard with no redeploy — the same way admin users are managed — so adding a team or a route is a wizard edit, not a code or deploy-var change.

**Applies To:** Admin

**Acceptance Criteria:**

1. Existing setup configure saves chip-list access groups and routes without a new endpoint. Names are trimmed, 1–256 characters, allow spaces, and reject commas, carriage returns, or line feeds; prefill returns the saved trimmed names without loss. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @impl: web-ui/src/stores/setup.ts::setupStore --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (rejects a group containing %s before setup starts) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (round-trips trimmed access-group values through prefill) -->
2. The catalog default is optional and explicit; a supplied default outside the catalog returns 400. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @test: src/__tests__/routes/setup.test.ts (Setup Routes / REQ-SETUP-001 (zero pre-config first-time setup) / REQ-SETUP-002 (step sequence) / REQ-SETUP-004 (idempotent setup) / REQ-SETUP-012 (setup completion record)) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-012 AC2: an omitted default stays absent without selecting the first catalog route) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (clears the default-route key when defaultRoute is null) -->
3. Setup prefill round-trips stored groups, catalog and default route. If reading the catalog or default-route JSON throws, prefill keeps the values already read and uses `[]` or `null` for values not read. <!-- @impl: src/routes/setup/handlers.ts::handlers.get('/prefill', --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /prefill degrades to empty defaults when stored route JSON is malformed) -->
4. One route configuration supplies interception, container routing, JIT access, group metadata, and per-group editing ([REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway), [REQ-ENTERPRISE-005](models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls), [REQ-ENTERPRISE-007](models-and-routing.md#req-enterprise-007-gateway-route-pinning), [REQ-ENTERPRISE-010](authentication.md#req-enterprise-010-access-gated-jit-user-provisioning), [REQ-ENTERPRISE-013](models-and-routing.md#req-enterprise-013-per-group-dynamic-routing)). <!-- @impl: src/lib/access.ts::loadEnterpriseRouteConfig --> <!-- @test: src/__tests__/lib/enterprise-route-config.test.ts (first matching group and optional fallback (REQ-ENTERPRISE-013/-044)) -->
5. When `ENTERPRISE_MODE` is unset, the dynamic-route catalog UI and KV reads add no behavior; the access-group field already existed and is unchanged for non-enterprise deployments. <!-- @impl: src/lib/access.ts::loadEnterpriseRouteConfig --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /prefill omits the enterprise extras when ENTERPRISE_MODE is unset (regression)) -->
6. In enterprise mode, the AI-routing stage blocks "Continue" until at least one dynamic route, a Gateway URL, and a saved or newly entered Gateway token are present. <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (blocks AI-routing Continue when route, Gateway URL, or token is missing (REQ-ENTERPRISE-012 AC6)) --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (enables AI-routing Continue once route, Gateway URL, and token exist (REQ-ENTERPRISE-012 AC6)) -->
7. Enterprise Setup configuration rejects an empty or absent dynamic-route catalog with 400 before any KV write. Runtime empty-catalog denial follows [REQ-ENTERPRISE-032](models-and-routing.md#req-enterprise-032-enterprise-pi-route-selection-and-runtime-translation) AC6. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (returns 400 and writes nothing when enterprise mode has no dynamic routes (AC6)) -->

**Constraints:**

- No new persistence layer or endpoint: the lists ride the existing setup wizard configure flow and KV (`SETUP_KEYS`), consistent with how `ENTERPRISE_ACCESS_GROUP` was already stored ([REQ-ENTERPRISE-010](authentication.md#req-enterprise-010-access-gated-jit-user-provisioning)).
- Store access groups comma/newline-joined and routes as a JSON array; group names cannot contain commas or newlines.
- Prefill's JSON error fallback is not schema validation for parseable stored content.
- Setup omission preserves a saved default, or leaves it absent when none is saved; explicit null clears it. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-012 AC2: Setup preserves a saved default when defaultRoute is omitted) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-012 AC2: an omitted default stays absent without selecting the first catalog route) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (clears the default-route key when defaultRoute is null) -->
- Lower-level `executeConfigurationTask` for `configure_model_routing` serializes omitted/null defaults as deletion through `persistAiRoutingSettings`; this is not a general Administration API omission contract. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @impl: src/lib/admin-configuration.ts::persistAiRoutingSettings -->

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway), [REQ-ENTERPRISE-005](models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls), [REQ-ENTERPRISE-007](models-and-routing.md#req-enterprise-007-gateway-route-pinning), [REQ-ENTERPRISE-010](authentication.md#req-enterprise-010-access-gated-jit-user-provisioning)

**Verification:** Automated: [setup.test.ts](../../src/__tests__/routes/setup.test.ts), [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts), [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [enterprise-route-config.test.ts](../../src/__tests__/lib/enterprise-route-config.test.ts), [access-group-resolution.test.ts](../../src/__tests__/lib/access-group-resolution.test.ts), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts), [ConfigureStep.test.tsx](../../web-ui/src/__tests__/components/ConfigureStep.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-015: Enterprise Setup User-Administration Suppression

**Intent:** Enterprise setup omits the regular-user administration surface because Cloudflare Access provisions regular users on first sign-in.

**Applies To:** User

**Acceptance Criteria:**

1. In enterprise mode, the setup wizard's "Regular Users" section is not rendered. <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (ConfigureStep) -->
2. Outside enterprise and SaaS modes, the setup wizard's "Regular Users" section renders unchanged; SaaS retains its existing suppression. <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (ConfigureStep) -->

**Constraints:**

- Enterprise setup still configures Admin Users and the optional Cloudflare Access group per [REQ-ENTERPRISE-010](authentication.md#req-enterprise-010-access-gated-jit-user-provisioning).
- Account-menu actions are owned by [REQ-SUB-023](subscription.md#req-sub-023-deployment-mode-account-actions).

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-008](#req-enterprise-008-enterprise-frontend-surface-suppression), [REQ-ENTERPRISE-010](authentication.md#req-enterprise-010-access-gated-jit-user-provisioning)

**Verification:** Automated: [ConfigureStep.test.tsx](../../web-ui/src/__tests__/components/ConfigureStep.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-017: AI Gateway Configured in the Setup Wizard

**Intent:** An enterprise admin can configure the customer's AI Gateway URL + token in the Setup wizard (persisted in KV, the token encrypted) instead of supplying them as deploy-time GitHub secrets, so a fresh enterprise deployment is configurable end-to-end from the wizard with no redeploy. The deploy-time secrets ([REQ-ENTERPRISE-006](#req-enterprise-006-deploy-time-aig-secrets-and-enterprise_mode-var)) remain an OPTIONAL fallback, so existing deployments keep working unchanged.

**Applies To:** Admin

**Acceptance Criteria:**

1. Enterprise Setup persists the gateway URL and encrypted token. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-017: persists the AI Gateway URL (plain) + token (encrypted) and emits configure_ai_gateway) -->
2. Enterprise-only Setup prefill round-trips the non-secret AI Gateway URL, optional gateway name and masked token-presence Boolean, never the token; absent storage reports unset/empty, and non-enterprise prefill omits these fields entirely. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (Setup Handlers / REQ-SETUP-005 (admin-only auth gate on POST setup endpoints) / REQ-SETUP-006 (setup config persistence + reload) / REQ-SETUP-008 (setup wizard step state machine and validation) / REQ-SETUP-011 (allowlist persisted as KV user records via setup endpoint)) -->
3. The Setup wizard renders the enterprise-only AI Gateway URL, conditional account-API gateway name, and token fields inside an organized group; they are not rendered outside enterprise mode, and their inputs persist through setup state. <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @impl: web-ui/src/components/setup/SetupSection.tsx::SetupSection --> <!-- @impl: web-ui/src/stores/setup.ts::setupStore --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (ConfigureStep) -->
4. The `Configuring Codeflare` screen shows friendly progress labels for executed Access-group, model-routing, AI Gateway, Browser Rendering and strict-egress tasks. <!-- @manual --> <!-- @impl: web-ui/src/components/setup/ProgressStep.tsx::ProgressStep --> <!-- @test: web-ui/src/__tests__/components/SetupWizard.test.tsx (REQ-ENTERPRISE-017 AC6: renders friendly labels for the executed enterprise configuration tasks) -->
5. Enterprise AI Gateway guidance names the Workers AI, AI Gateway Run, and AI Gateway Read permissions required for inference and route discovery. <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (shows the required gateway token permissions (REQ-ENTERPRISE-017 AC7)) -->

**Constraints:**

- Token storage uses encrypted kv-crypto under [REQ-BROWSER-007](browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token), masked prefill and blank-update preservation; clients never receive it.
- Nonsecret URL stays plain.
- Credential resolution follows [REQ-ENTERPRISE-314](models-and-routing.md#req-enterprise-314-effective-ai-gateway-credentials); Setup never exposes the token to clients or containers.
- `SetupSection` grouping preserves every field/store binding/conditional gate; it is reusable, structure-only and copy-free; only visual grouping changes.
- Routine Administration reads/validates the same effective URL/token through [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read), without new Worker bindings/unauthenticated transport.
- Effective token requires Workers AI, AI Gateway Run and AI Gateway Read for authenticated gateway-owned Dynamic catalog discovery without credential exposure or duplicate route handles.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway), [REQ-ENTERPRISE-006](#req-enterprise-006-deploy-time-aig-secrets-and-enterprise_mode-var), [REQ-BROWSER-007](browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)

**Verification:** Automated: [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts), [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [ConfigureStep.test.tsx](../../web-ui/src/__tests__/components/ConfigureStep.test.tsx), [SetupWizard.test.tsx](../../web-ui/src/__tests__/components/SetupWizard.test.tsx); Manual: [Administration and setup interface acceptance](../../documentation/lanes/configuration.md#administration-and-setup-interface-acceptance)

**Status:** Implemented

---

### REQ-ENTERPRISE-025: Active Coding Agents Configured in the Setup Wizard

**Intent:** An enterprise admin selects in the Setup wizard which build-installed, gateway-capable coding agents users may pick at session creation (minimum one when that universe is non-empty), persisted in KV with no redeploy; an absent configuration keeps every installed capable agent active.

**Applies To:** Admin

**Acceptance Criteria:**

1. The wizard's Coding Agents offering and pre-checked selection derive from the setup prefill: installed stored selections when present, every installed capable agent otherwise. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (hydrates the selection and the governable universe from the enterprise prefill) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /prefill defaults to every governable agent when nothing is stored) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (REQ-ENTERPRISE-025 AC1: GET /prefill hides capable agents omitted from the image) -->
2. The dedicated agent-selection step saves the admin's selection. <!-- @impl: src/lib/kv-keys.ts::SETUP_KEYS --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-025: persists the active-agent selection as JSON with its own step) -->
3. The configure endpoint rejects an empty, non-capable, or build-omitted agent selection. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-025: rejects an empty active-agent selection with 400) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-025 AC3: rejects a capable agent whose CLI is omitted from the image) -->
4. The wizard blocks unchecking the last active agent (minimum one). <!-- @impl: web-ui/src/stores/setup.ts::toggleActiveAgent --> <!-- @test: web-ui/src/__tests__/stores/setup.test.ts (toggling removes an active agent but never the last one) -->
5. A reconfigure that omits the field leaves the stored selection untouched, and non-enterprise setups never write it. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-025: never writes the selection when the field is absent) -->
6. Wizard prefill returns the saved selection with the governable universe. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /prefill surfaces the stored selection plus the governable universe) -->

**Constraints:**

- The selectable universe is capped by gateway routability and the build-installed set ([REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway), [REQ-OPS-040](operations.md#req-ops-040-selected-coding-agent-packaging)); the wizard can never add an agent beyond either boundary.
- `bash` is not wizard-governable; tabs 2–6 remain plain bash in every session.
- The selection is KV-backed like every sibling wizard toggle; a change propagates within KV's eventual-consistency window, not as a per-session strong-consistency guarantee.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-AGENT-001](agents.md#req-agent-001-support-multiple-ai-coding-agents), [REQ-OPS-040](operations.md#req-ops-040-selected-coding-agent-packaging)

**Verification:** Automated: [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts), [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [setup.test.ts](../../web-ui/src/__tests__/stores/setup.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-034: Enterprise Pi Route Administration

**Intent:** Administrators can configure gateway-owned route reasoning without duplicating routes or authoring low-level mappings.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration lists live gateway routes. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: src/__tests__/routes/admin-reasoning.test.ts (accepts documented data.routes and returns the exact sanitized catalog schema) --> <!-- @test: src/__tests__/routes/admin-reasoning.test.ts (reuses the saved gateway credential and accepts the compatible result.routes envelope) --> <!-- @test: src/__tests__/routes/admin-reasoning.test.ts (returns exact active-version leg/path summaries and only administrator-owned custom-provider identity) -->
2. Detected models load automatically through read-only inventory and appear inside the selected route, outside advanced technical details. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-041: starts with a compact route overview and expands only the selected route) -->
3. Group, default, preview, and Apply controls require neither editable JSON nor manual route duplication. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-034: adds a discovered route only after verification and policy assignment and preserves apply-to-all) -->

**Notes:** [Integration acceptance](../../documentation/lanes/deployment.md#integration-acceptance-checklist) is separate from component coverage and historical receipts.

**Constraints:**

- Explicit saved-connection reconciliation and its completeness, revision and read-only guarantees remain under [REQ-ENTERPRISE-099](#req-enterprise-099-saved-connection-routing-reconciliation).
- [REQ-ENTERPRISE-317](#req-enterprise-317-dynamic-route-profile-selection) owns profile matching and draft adoption.
- Verified assignments can be saved independently under [REQ-ENTERPRISE-044](#req-enterprise-044-enterprise-pi-draft-save-and-review) AC4.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-012](#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-013](models-and-routing.md#req-enterprise-013-per-group-dynamic-routing), [REQ-ENTERPRISE-031](models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration), [REQ-ENTERPRISE-033](models-and-routing.md#req-enterprise-033-enterprise-pi-discovery-and-multi-model-evidence)

**Verification:** Automated: [admin-reasoning.test.ts](../../src/__tests__/routes/admin-reasoning.test.ts), [AiRoutingWorkspace.test.tsx](../../web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-317: Dynamic Route profile selection

**Intent:** Administrators can adopt a qualified exact revision without confusing Advanced matching with normal discovery or committing a draft.

**Applies To:** Admin

**Acceptance Criteria:**

1. Normal Discover automatically adopts a qualified shared contract and server receipt, without a profile chooser, naming step or separate Verify. Manual controls remain under Advanced. <!-- @impl: web-ui/src/components/admin/TargetCapabilityDiscovery.tsx::TargetCapabilityDiscovery --> <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (automatically adopts the generated contract and receipt without choosing, naming or verifying a profile) -->
2. In the retained Advanced matcher, only explicit administrator selection places the exact matched revision in the draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (uses the exact matched $name catalog revision only in the route draft until verification) -->
3. Historical Advanced mapping and selected-profile checks retain their fixed 4,096-token budget. <!-- @impl: web-ui/src/components/admin/ReasoningProfileEditor.tsx::ReasoningProfileEditor --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ReasoningProfileEditor.test.tsx (starts on mount with fixed 4096 and offers no second start or token input, including after incomplete results) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-038: Verify Profile uses fixed 4096 and attaches the server receipt only to the exact route draft) -->

**Constraints:**

- Never force or infer Gateway-owned routes or backends.
- Manual assignment requires no discovery; UI checks never automatically retry or escalate.
- Advanced discovery retains 32–16,384 tokens, default 4,096, independently of target discovery.
- Normal campaign bounds follow [REQ-ENTERPRISE-094](models-and-routing.md#req-enterprise-094-automatic-protocol-discovery-campaigns); generated-Native verification follows [REQ-ENTERPRISE-075](models-and-routing.md#req-enterprise-075-provider-native-bedrock-administration-authority).

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-034](#req-enterprise-034-enterprise-pi-route-administration), [REQ-ENTERPRISE-035](models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection), [REQ-ENTERPRISE-075](models-and-routing.md#req-enterprise-075-provider-native-bedrock-administration-authority)

**Verification:** Automated: [TargetCapabilityDiscovery.test.tsx](../../web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [ReasoningProfileEditor.test.tsx](../../web-ui/src/__tests__/components/ReasoningProfileEditor.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-099: Saved-connection routing reconciliation

**Intent:** Explicit saved-connection reconciliation removes only authoritatively absent Dynamic settings and owned Native policy references, preserving access boundaries, independent preferences, shared evidence and revision ownership.

**Applies To:** Admin

**Acceptance Criteria:**

1. Explicit saved-connection reconciliation permanently removes authoritatively absent Dynamic settings and owned Native policy references without widening access. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-034: permanently prunes absent Dynamic settings and owned Native policy references without widening access) -->
2. Only a complete authoritative inventory domain permits absence-based cleanup. Failed, malformed, incomplete or incoherent pagination never proves absence. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-047: only a complete domain authorizes deletion when the other inventory is unavailable) --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-047: errors and incomplete or incoherent pages never prove absence) -->

**Notes:** [Integration acceptance](../../documentation/lanes/deployment.md#integration-acceptance-checklist) is separate from component coverage and historical receipts.

**Constraints:**

- Prune absent Dynamic assignments/contexts/defaults/policies; retain shared revisions/receipts and valid independent source/permission preferences. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @impl: src/lib/live-routing-reconciliation.ts::prepareSavedRoutingReconciliation --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-034: permanently prunes absent Dynamic settings and owned Native policy references without widening access) -->
- Native-looking names stay Dynamic without a saved Native owner.
- Existing admission/revision ownership applies; revision/connection/Setup/ownership drift aborts writes. <!-- @impl: src/routes/admin/configuration-runs.ts::reconcileSavedAiRoutingConfiguration --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-SETUP-018: reconciliation shares admission and invalidates a previously reviewed configuration revision) --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-SETUP-018: revision, connection, setup and run-ownership drift during management I/O abort before routing writes) -->
- Applied cleanup advances revision/invalidates previews.
- Accept `data.page`/`data.per_page` without mandatory totals; complete inventories cap at ten pages/1,000 routes. <!-- @impl: src/lib/ai-gateway-management.ts::listDynamicRoutes --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-034: Cloudflare page/per_page inventory remains connected and prunes only after completion ($label)) -->
- Failed pages/pagination drift/duplicates/exhausted bounds never authorize deletion. <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-047: an incomplete Cloudflare paged inventory preserves all saved settings (%s)) -->
- Only `POST /catalog {reconcileSaved:true,baseRevision}` reconciles complete saved-Gateway inventories; GET/ordinary POST/overlays stay read-only. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-042: GET and draft catalog checks remain read-only and cannot smuggle edits into reconciliation) -->
- Reject reconciliation overlays/deletion lists.
- Profile discovery, manual assignment and check admission remain governed by [REQ-ENTERPRISE-317](#req-enterprise-317-dynamic-route-profile-selection).

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-012](#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-013](models-and-routing.md#req-enterprise-013-per-group-dynamic-routing), [REQ-ENTERPRISE-031](models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration), [REQ-ENTERPRISE-033](models-and-routing.md#req-enterprise-033-enterprise-pi-discovery-and-multi-model-evidence), [REQ-ENTERPRISE-034](#req-enterprise-034-enterprise-pi-route-administration)

**Verification:** Automated: [live-routing-reconciliation.test.ts](../../src/__tests__/routes/live-routing-reconciliation.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-036: Enterprise Pi Custom Profile Draft Lifecycle

**Intent:** Administrators can name and assign discovered custom profiles in a route draft, then save them together.

**Applies To:** Admin

**Acceptance Criteria:**

1. Create & Assign adds a named immutable custom revision to the configuration draft. <!-- @impl: web-ui/src/components/admin/ReasoningProfileEditor.tsx::ReasoningProfileEditor --> <!-- @test: web-ui/src/__tests__/components/ReasoningProfileEditor.test.tsx (Discover Profile starts exactly once and creates a canonical route draft without submitting Save) -->
2. Create & Assign selects that exact revision only for the mapped route's draft assignment. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-036: saves a mapped custom revision while preserving another configured route and its saved custom profile) -->
3. Returning from Save confirmation to edit retains the revision and assignment draft. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentAreaDetail --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-036: creates and assigns to the mapped route only, retaining the canonical draft until explicit Save) -->
4. Save confirmation persists the named revision and route assignment atomically. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentAreaDetail --> <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-ENTERPRISE-031: persists named custom revisions and exact assignments through Save→GET and preserves the catalog when legacy saves omit it) -->
5. Reloading saved configuration restores the custom profile and exact route assignment. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-ENTERPRISE-031: persists named custom revisions and exact assignments through Save→GET and preserves the catalog when legacy saves omit it) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-036: creates and assigns to the mapped route only, retaining the canonical draft until explicit Save) -->

**Constraints:**

- Custom profile drafts retain sanitized advisory evidence, remain unverified, and require warning confirmation before activation.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-031](models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration), [REQ-ENTERPRISE-034](#req-enterprise-034-enterprise-pi-route-administration), [REQ-ENTERPRISE-035](models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection), [REQ-ENTERPRISE-037](models-and-routing.md#req-enterprise-037-enterprise-pi-custom-profile-generation)

**Verification:** Automated: [ReasoningProfileEditor.test.tsx](../../web-ui/src/__tests__/components/ReasoningProfileEditor.test.tsx), [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx), [admin-configuration-runs.test.ts](../../src/__tests__/routes/admin-configuration-runs.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-041: Enterprise Pi Administrator Workspace

**Intent:** Administrators can find a route, understand its state, without scanning implementation details.

**Applies To:** Admin

**Acceptance Criteria:**

1. The initial route overview presents route names and status without expanding every route's controls. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-041: starts with a compact route overview and expands only the selected route) -->
2. Opening another route preserves unsaved edits in the previous route. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-041: switching route details preserves unsaved values) -->
3. Connection, Dynamic routes, Native routes, and access policies have distinct, keyboard-operable section navigation. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-041: section navigation retains configuration state) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-041: navigates Dynamic routes and Native routes and adds a Native Route) -->
4. Add Native Route adds a native draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-041: navigates Dynamic routes and Native routes and adds a Native Route) -->

**Constraints:**

- Existing Administration tokens/responsive layout/accessibility remain authoritative.
- Discover/Advanced verification share one visible Check result above one Advanced: choose a profile disclosure. <!-- @impl: web-ui/src/components/admin/TargetCapabilityDiscovery.tsx::TargetCheckResult --> <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (REQ-ENTERPRISE-038: Advanced verification updates the same visible result without requiring the disclosure to stay open) -->
- Keep Tool calling, Reasoning, Streaming and Input caching independently labelled, including partial/per-level Native outcomes; no current grade. <!-- @impl: web-ui/src/components/admin/TargetCapabilityDiscovery.tsx::TargetCheckResult --> <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (REQ-ENTERPRISE-041: Discover leaves one visible result and the review/save next step outside optional profile controls) --> <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (REQ-ENTERPRISE-041: %s mixed evidence keeps four independent capability outcomes visible with details collapsed) --> <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (REQ-ENTERPRISE-041: legacy grades never appear in the result or expanded attempt history) -->
- Technical attempts/diagnostics start collapsed; Review changes → Confirm Save → next normal session guidance stays visible.
- Non-Bedrock Native profile controls start expanded. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (REQ-ENTERPRISE-041: non-Bedrock Native keeps its consolidated Advanced controls open and publishes verification outside them) -->
- Mobile fields/identifiers/results/44px actions fit the viewport. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @manual: Check single-column mobile fields, wrapped model identifiers, visible result/next step, and 44px action targets without horizontal overflow. -->
- Navigation never discards drafts or starts paid checks.
- Mapping/verification uses one compact indeterminate active-route indicator, without repeated headings/explanatory paragraphs/duplicate bottom status. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-041: verification progress is visible beside the route without a bottom duplicate) -->
- Finished mapping errors never lock profile selection; choosing another profile dismisses the old result. <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-041: mapping failure unlocks profile selection and keeps progress local) -->

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-034](#req-enterprise-034-enterprise-pi-route-administration), [REQ-ENTERPRISE-040](models-and-routing.md#req-enterprise-040-enterprise-pi-check-lifecycle)

**Verification:** Automated: [AiRoutingWorkspace.test.tsx](../../web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-042: Enterprise Pi Draft Connection and Verification

**Intent:** Check route-management readiness against transient draft credentials without saving them.

**Applies To:** Admin

**Acceptance Criteria:**

1. Connection status reports route-management readiness rather than merely the presence of a token. <!-- @impl: src/lib/ai-gateway-management.ts::connectionStatus --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (reports sanitized permission-denied for management %s without asserting the exact missing scope) -->
2. Invalid draft gateway credentials or provenance are rejected before external I/O. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (rejects invalid draft gateway coordinates, credentials and provenance before external I/O) -->
3. Transient connection overlays reuse saved encrypted credentials without persisting replacements or reconciling saved routing during checks. <!-- @impl: src/lib/ai-gateway-management.ts::resolveGatewayConnection --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (reuses the saved encrypted token for draft inspection without changing storage) --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-042: checking changed credentials does not save or run model probes) --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-042: GET and draft catalog checks remain read-only and cannot smuggle edits into reconciliation) -->

**Constraints:**

- Connection checks preserve admin authorization, invoke no model probes, and return no saved credential.
- Selected-profile verification follows [REQ-ENTERPRISE-038](models-and-routing.md#req-enterprise-038-enterprise-pi-selected-profile-verification).

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-017](#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard), [REQ-ENTERPRISE-038](models-and-routing.md#req-enterprise-038-enterprise-pi-selected-profile-verification)

**Verification:** Automated: [live-routing-reconciliation.test.ts](../../src/__tests__/routes/live-routing-reconciliation.test.ts), [reasoning-eligibility.test.ts](../../src/__tests__/routes/reasoning-eligibility.test.ts), [AiRoutingWorkspace.test.tsx](../../web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx)

**Status:** Implemented

---

<a id="req-enterprise-044-enterprise-pi-minimum-save-and-access-policies"></a>

### REQ-ENTERPRISE-044: Enterprise Pi Draft Save and Review

**Intent:** Save gateway and provider configuration independently and submit semantically changed drafts to authoritative Review validation.

**Applies To:** Admin

**Acceptance Criteria:**

1. A checked gateway connection can be saved without any Dynamic Route, group assignment, or fallback route. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (accepts an AI Gateway connection before routes or access policies exist) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-044: reviews a checked connection change before routes or access policies exist) -->
2. Invalid inactive context inputs do not block Save or discard valid retained draft windows. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (preserves valid inactive draft context windows and ignores invalid replacements without exposing inactive routes) -->
3. Review admits semantically changed editable drafts unless busy or an active run exists. Legacy readiness does not gate authoritative Review validation. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::ConfigurationAreaDetail --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-044/057: connection drafts preserve saved policies before and after checking (%s)) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: rejected authoritative Review for %s leaves the draft editable without confirmation or Apply) -->
4. A verified existing-profile assignment can be saved independently of unfinished gateway routes. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @impl: src/lib/admin-configuration.ts::normalizeValues --> <!-- @impl: src/lib/admin-configuration.ts::normalizeAiReasoningConfiguration --> <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-044: one working group route permits Save despite incomplete inactive routes) -->

**Constraints:**

- Inactive profile assignments remain editable drafts.
- The primary action is labeled Review changes, matching other Environment areas; Confirm Save retains warning acknowledgements and baseRevision protection.
- Connection/inventory loading and policy normalization alone are not edits; reverting edits disables review again.
- Back to edit preserves the editor draft and verification receipts without treating that draft as a new clean baseline.
- Actionable validation, loading, and error help remains visible; no redundant ready-to-save success message is shown.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-043](models-and-routing.md#req-enterprise-043-enterprise-pi-verified-route-activation)

**Verification:** Automated: [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts), [reasoning-eligibility.test.ts](../../src/__tests__/routes/reasoning-eligibility.test.ts), [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [AiRoutingWorkspace.test.tsx](../../web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-098: Enterprise Pi Access Policy Resolution

**Intent:** Activate only complete access policies while preserving supported defaults, first-match authority and deny-only fallback boundaries.

**Applies To:** Admin

**Acceptance Criteria:**

1. Adding a group with exactly one eligible route preselects that route. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-044: a single eligible route defaults to a supported preference %s) -->
2. New default reasoning prefers Medium, then Off, then the first supported level. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-044: a single eligible route defaults to a supported preference %s) -->
3. Unmatched users receive only the enabled fallback subset, or no routes when fallback is disabled. <!-- @impl: src/lib/access.ts::loadEnterpriseRouteConfig --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (disabled fallback denies unmatched users and enabled fallback exposes only its allowed verified subset) -->
4. The first matching configured group remains authoritative even when reconciliation removes every route. Empty deny-only groups survive. <!-- @impl: src/lib/access.ts::loadEnterpriseRouteConfig --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (does not fall through from the first matching policy when its routes become ineligible) --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (saves and retains an explicit empty deny-only first group alongside a working group) --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-044: complete empty inventories persist deny-only groups and disabled fallback, then reconcile idempotently) -->
5. Reconciliation disables an exhausted fallback rather than widening it. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-044: complete empty inventories persist deny-only groups and disabled fallback, then reconcile idempotently) -->

**Constraints:**

- Cleanup preserves surviving policy order and supported defaults.
- If a default disappears, choose only a surviving allowed route and supported reasoning.
- An empty global default uses Off.
- Repeated unchanged reconciliation does not advance the revision. <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-034: permanently prunes absent Dynamic settings and owned Native policy references without widening access) --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-044: complete empty inventories persist deny-only groups and disabled fallback, then reconcile idempotently) -->
- Active dynamic routes are the union of eligible group and enabled fallback routes.
- Inactive profile assignments remain editable drafts.
- Only explicit policy removal deletes an empty configured group.
- Fallback uses the same available-route and supported-default controls as groups.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-043](models-and-routing.md#req-enterprise-043-enterprise-pi-verified-route-activation)

**Verification:** Automated: [live-routing-reconciliation.test.ts](../../src/__tests__/routes/live-routing-reconciliation.test.ts), [reasoning-eligibility.test.ts](../../src/__tests__/routes/reasoning-eligibility.test.ts), [AiRoutingWorkspace.test.tsx](../../web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx)

**Status:** Implemented
---

### REQ-ENTERPRISE-045: Pi Compatibility Profile Communication

**Intent:** Administrators understand profiles as Pi-to-AI-Gateway translation for tool calling and reasoning, including their tested provider basis.

**Applies To:** Admin

**Acceptance Criteria:**

1. Profile selection and mapping identify the profile as a Pi compatibility profile rather than a reasoning-only setting. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @impl: web-ui/src/components/admin/ReasoningProfileEditor.tsx::ReasoningProfileEditor --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-045: explains the tested provider basis without changing the active profile) -->
2. Built-in profile presentation identifies the tested provider and model family without changing the active profile reference. <!-- @impl: web-ui/src/components/admin/pi-profile-presentation.ts::profileDisplayName --> <!-- @impl: web-ui/src/components/admin/pi-profile-presentation.ts::profileValidationBasis --> <!-- @test: web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx (REQ-ENTERPRISE-045: explains the tested provider basis without changing the active profile) -->
3. Custom profile names remain user-owned and do not acquire an invented tested provider. <!-- @impl: web-ui/src/components/admin/pi-profile-presentation.ts::profileDisplayName --> <!-- @test: web-ui/src/__tests__/components/pi-profile-presentation.test.ts (preserves a custom name without inventing a tested provider) -->
4. The Advanced matcher retains named Create & Assign for an unmatched compatible draft. Normal Discover automatically creates/reuses a shared contract without requiring a name. <!-- @impl: web-ui/src/components/admin/ReasoningProfileEditor.tsx::ReasoningProfileEditor --> <!-- @test: web-ui/src/__tests__/components/ReasoningProfileEditor.test.tsx (Discover Profile starts exactly once and creates a canonical route draft without submitting Save) -->
5. A provider-controlled profile permits an Off default preference with visible Provider-default/no-override help, never a verified-disabled claim. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::PolicyFields --> <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (REQ-ENTERPRISE-045: %s receipt permits an Off default preference and access without inventing cache or saving) -->
6. A provider-controlled route summary shows Provider default rather than unsupported Off or missing levels. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-045/070: presents Dynamic Bedrock reasoning as provider-controlled instead of unsupported Off) -->
7. A matched provider-controlled profile shows Provider default rather than missing levels. <!-- @impl: web-ui/src/components/admin/ReasoningProfileEditor.tsx::ReasoningProfileEditor --> <!-- @test: web-ui/src/__tests__/components/ReasoningProfileEditor.test.tsx (REQ-ENTERPRISE-045: shows a matched empty level set as Provider default and preserves its assignment) -->

**Constraints:**

- Tested-provider metadata never identifies the backend of another compatible route.
- Profile IDs, canonical names, revisions, hashes and request mappings remain immutable.
- No Bedrock integration or new model protocol is introduced.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-035](models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection), [REQ-ENTERPRISE-036](#req-enterprise-036-enterprise-pi-custom-profile-draft-lifecycle)

**Verification:** Automated: [AiRoutingWorkspace.test.tsx](../../web-ui/src/__tests__/components/AiRoutingWorkspace.test.tsx), [ReasoningProfileEditor.test.tsx](../../web-ui/src/__tests__/components/ReasoningProfileEditor.test.tsx), [TargetCapabilityDiscovery.test.tsx](../../web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [pi-profile-presentation.test.ts](../../web-ui/src/__tests__/components/pi-profile-presentation.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-046: Enterprise Pi Configuration Confirmation

**Intent:** Administrators understand and explicitly confirm routing changes before persistence.

**Applies To:** Admin

**Acceptance Criteria:**

1. Save confirmation presents connection, Dynamic routes, Native routes and access changes as readable summaries; Native group/fallback handles resolve to `Native Route - <label>` from authoritative after-state or unchanged current-state. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentAreaDetail --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-041: summarizes routing changes in human-readable sections) -->
2. Save warnings remain visible and require their existing explicit acknowledgements before confirmation. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentAreaDetail --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-041: warnings require individual acknowledgement and an explicit Confirm Save action) -->

**Constraints:**

- Summaries never expose secrets; technical identifiers stay in a disclosure.
- Native labels retain existing redaction; missing/deleted names stay honestly unavailable, never fabricated or sourced from browser-only values; opaque policy IDs stay unchanged. <!-- @impl: web-ui/src/components/admin/AiRoutingReview.tsx::AiRoutingSummary --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-046: resolves $section allowed and default native routes from authoritative $source labels, not submitted values (saved: $saved)) --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-046: labels changed route sections Dynamic routes and Native routes (saved: %s)) -->
- Confirmation preserves reviewed values/warning codes/`baseRevision`.
- Reviewed Environment execution keeps per-task running/succeeded statuses visible outside Technical details using existing configuration-run stream/status styling. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentAreaDetail --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-041: streams visible task progress outside technical details) -->

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-031](models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration)

**Verification:** Automated: [AiRoutingReview.test.tsx](../../web-ui/src/__tests__/components/AiRoutingReview.test.tsx)

**Status:** Implemented

---

<a id="req-enterprise-051-native-ai-gateway-target-administration-workspace"></a>
### REQ-ENTERPRISE-051: Native AI Gateway Provider and Model Workspace

**Intent:** Administrators edit exact native and custom AI Gateway provider/model drafts without treating route-derived suggestions as authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administrators can select any uniquely selectable provider, and the selection updates the target draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051/056/064: renders named native target rows with expanded-only controls) -->
2. Administrators can edit a target label, and the edited label remains in the target draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051: edits the target label and context window in the native draft) -->
3. Administrators can enter an exact model identifier that is absent from the suggestions, and that exact value remains in the target draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051: accepts an exact model independently of provider-scoped optional suggestions) -->
4. Administrators can edit a target context window, and the numeric value remains in the target draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051: edits the target label and context window in the native draft) -->
5. Route-derived model suggestions contain only models for the selected provider and do not constrain the exact-model input. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051: accepts an exact model independently of provider-scoped optional suggestions) -->

**Constraints:**

- Administration remains retryable; draft selection and removal follow [REQ-ENTERPRISE-318](#req-enterprise-318-native-target-draft-selection-and-removal).
- Profile authority, identity, and Save remain with [REQ-ENTERPRISE-054](#req-enterprise-054-native-target-profile-and-lifecycle-administration), [REQ-ENTERPRISE-053](models-and-routing.md#req-enterprise-053-native-target-identity-and-document), and [REQ-ENTERPRISE-055](models-and-routing.md#req-enterprise-055-native-target-authority-and-save).

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-047](models-and-routing.md#req-enterprise-047-native-ai-gateway-provider-discovery-and-selection), [REQ-ENTERPRISE-048](models-and-routing.md#req-enterprise-048-native-provider-capability-catalog), [REQ-ENTERPRISE-053](models-and-routing.md#req-enterprise-053-native-target-identity-and-document)

**Verification:** Automated: [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-054: Native Target Profile and Lifecycle Administration

**Intent:** Administrators establish target authority using exact verification or explicit confirmation, without a separate activation control.

**Applies To:** Admin

**Acceptance Criteria:**

1. Advanced Discover Profile retains compatibility matching without automatic draft adoption. Normal Bedrock Discover instead verifies/adopts the exact target under REQ-ENTERPRISE-075. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @impl: web-ui/src/components/admin/ReasoningProfileEditor.tsx::ReasoningProfileEditor --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-054: invokes native compatibility discovery for the current target draft) -->
2. Verify Profile verifies the exact selected profile and records only the returned server-issued check and target identity in the draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-054: verifies the exact selected profile and records its server-issued draft state) -->
3. Eligible selected profiles, including generated contracts, may be explicitly administrator-confirmed through an exact server-issued receipt without inventing automated evidence or generated-profile cache permission. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-054: #105 confirms a generated Native selection without inventing automated facts or assigning access) --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-054: administrator confirmation issues server identity, persists authority, and leaves it unchanged on route-only Save) --> <!-- @test: src/__tests__/routes/target-capability-discovery.test.ts (REQ-ENTERPRISE-075: confirms selected Native $profile.id through endpoint, Save and runtime without borrowing tools or cache evidence) -->
4. Successful verification or administrator confirmation makes the target Ready automatically. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-054: verification automatically enables the native target draft) -->

**Constraints:**

- Administrator confirmation remains an Admin action and never claims automated evidence.
- Draft selection and removal follow [REQ-ENTERPRISE-318](#req-enterprise-318-native-target-draft-selection-and-removal).

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-048](models-and-routing.md#req-enterprise-048-native-provider-capability-catalog), [REQ-ENTERPRISE-051](#req-enterprise-051-native-ai-gateway-provider-and-model-workspace), [REQ-ENTERPRISE-052](models-and-routing.md#req-enterprise-052-native-provider-verification-and-runtime-enforcement), [REQ-ENTERPRISE-053](models-and-routing.md#req-enterprise-053-native-target-identity-and-document), [REQ-ENTERPRISE-055](models-and-routing.md#req-enterprise-055-native-target-authority-and-save)

**Verification:** Automated: [reasoning-eligibility.test.ts](../../src/__tests__/routes/reasoning-eligibility.test.ts), [target-capability-discovery.test.ts](../../src/__tests__/routes/target-capability-discovery.test.ts), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-318: Native target draft selection and removal

**Intent:** Administrators edit exact immutable profile references or remove targets without treating draft edits as verification.

**Applies To:** Admin

**Acceptance Criteria:**

1. Selecting a built-in or saved custom profile stores that exact immutable revision reference in the target draft. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-054: selects the exact %s profile revision in the target draft) -->
2. Remove target deletes that target and its access-policy references from the editable draft, without adding access or removing an emptied group policy. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-054: removes a native target from the editable draft) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-056/318: removes a saved target after checking a replacement gateway with %s provider inventory) --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-ENTERPRISE-318: confirms last Native target removal when provider inventory is unavailable) -->

**Constraints:** Draft editing does not grant activation; [REQ-ENTERPRISE-054](#req-enterprise-054-native-target-profile-and-lifecycle-administration) owns exact verification, confirmation and readiness.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-051](#req-enterprise-051-native-ai-gateway-provider-and-model-workspace)

**Verification:** Automated: [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts)

**Status:** Implemented

---

<a id="req-enterprise-056-native-target-disclosure-and-readiness"></a>
### REQ-ENTERPRISE-056: Native Target Disclosure and Readiness

**Intent:** Administration presents added native targets compactly and communicates their proof-derived policy availability.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration lists added targets as collapsed provider-model rows. A missing provider or unavailable inventory does not hide a target or its Remove control. A provider confirmed missing on the checked gateway is shown as not configured and cannot be selected in access policies. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051/056/064: renders named native target rows with expanded-only controls) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-056/318: removes a saved target after checking a replacement gateway with %s provider inventory) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-056: honors confirmed Native absence even when Dynamic inventory fails) -->
2. Opening a target row exposes its fields and current Check result, retaining saved independent capability detail after reload; profile actions are grouped in one Advanced disclosure. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051/056/064: renders named native target rows with expanded-only controls) -->
3. Targets without current proof show orange Not ready status; ready targets distinguish green Verified from Administrator-confirmed without a fresh check. <!-- @test: web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx (REQ-ENTERPRISE-043: saved Native %s authority has a distinct visible basis without a fresh check) --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-056: derives orange and green native readiness without an enable control) -->
4. Only targets with current proof and valid context are ready for access policies. <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-056 AC4: context bounds control %s readiness and policy eligibility without replacing proof) --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-056: derives orange and green native readiness without an enable control) -->
5. Access-policy checkboxes and default-route choices use `Native Route - <provider> - <trimmed label>`, falling back to the exact model for an absent or blank label. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::PolicyFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-064: #110 uses the native label or model fallback in group and fallback policies (%s)) -->

**Notes:** Client readiness and policy eligibility share the existing server context-window ceiling. Invalid context removes policy eligibility without replacing saved proof; restoring valid context restores eligibility when that proof remains current ([routing publication](../../documentation/lanes/models-and-routing.md#reasoning-and-model-publication)).

**Constraints:**

- Editing follows [REQ-ENTERPRISE-051](#req-enterprise-051-native-ai-gateway-provider-and-model-workspace) and [REQ-ENTERPRISE-318](#req-enterprise-318-native-target-draft-selection-and-removal).
- Verification and readiness follow [REQ-ENTERPRISE-054](#req-enterprise-054-native-target-profile-and-lifecycle-administration), without a separate readiness toggle.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-051](#req-enterprise-051-native-ai-gateway-provider-and-model-workspace), [REQ-ENTERPRISE-054](#req-enterprise-054-native-target-profile-and-lifecycle-administration)

**Verification:** Automated: [TargetCapabilityDiscovery.test.tsx](../../web-ui/src/__tests__/components/TargetCapabilityDiscovery.test.tsx), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-057: AI Gateway Connection Rotation

**Intent:** Administrators can rotate gateway coordinates or credentials without losing matching route authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. A successful management check after rotating gateway coordinates or credentials preserves saved route authority only when profile and topology still match. <!-- @impl: src/lib/admin-configuration.ts::normalizeAiReasoningConfiguration --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057: rebinds saved route authority after a replacement connection passes management topology validation) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-057: a successfully checked credential change preserves saved route authority for Review changes) -->
2. Editing gateway coordinates or credentials preserves and submits matching saved Dynamic Route and native policy selections to Review before a management check. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-044/057: connection drafts preserve saved policies before and after checking (%s)) --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-057: preserves a native-only policy before and after checking connection changes) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-318: preserves Native access during unrelated edits and a reverted connection change) -->
3. Authoritative preview rebinds retained Dynamic Route authority only when its saved identity and topology still match. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @impl: src/routes/admin/configuration-previews.ts::app --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057: rebinds saved route authority after a replacement connection passes management topology validation) -->
4. Authoritative preview rejects mismatched saved Dynamic Route authority before Save. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @impl: src/routes/admin/configuration-previews.ts::app --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (rejects a receipt after $identity identity changes (administrator: $administratorConfirmed)) -->

**Constraints:** Rotation neither persists checks nor invokes paid model probes; preview revalidates browser-retained native authority against provider and gateway state.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-017](#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard), [REQ-ENTERPRISE-042](#req-enterprise-042-enterprise-pi-draft-connection-and-verification), [REQ-ENTERPRISE-063](#req-enterprise-063-ai-gateway-management-url-compatibility)

**Verification:** Automated: [reasoning-eligibility.test.ts](../../src/__tests__/routes/reasoning-eligibility.test.ts), [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-061: Native Target Administration Projection

**Intent:** Administration can identify native targets without receiving provider authority.

**Applies To:** Admin

**Acceptance Criteria:**

1. Browser projection omits raw provider IDs, credentials, aliases, previews, and token material. <!-- @impl: src/lib/native-ai-targets.ts::sanitizeNativeTarget --> <!-- @test: src/__tests__/lib/native-ai-targets.test.ts (REQ-ENTERPRISE-061: browser projection excludes exact provider authority and aliases) -->

**Constraints:** Projection retains only fields required to administer the target.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-053](models-and-routing.md#req-enterprise-053-native-target-identity-and-document)

**Verification:** Automated: [native-ai-targets.test.ts](../../src/__tests__/lib/native-ai-targets.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-062: AI Gateway Setup Persistence Boundaries

**Intent:** Setup preserves existing gateway credentials on blank input and excludes them outside Enterprise mode.

**Applies To:** Admin

**Acceptance Criteria:**

1. A blank gateway URL preserves the saved URL. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-062: a blank AI Gateway URL preserves the stored URL) -->
2. A blank gateway token preserves the saved encrypted token. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-062: a blank AI Gateway token leaves the stored token untouched (no clobber)) -->
3. Non-enterprise Setup writes neither gateway coordinate nor token. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-062: never writes the AI Gateway keys in non-enterprise mode (regression)) -->

**Constraints:** Blank input never clears saved gateway authority.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-017](#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard)

**Verification:** Automated: [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-063: AI Gateway Management URL Compatibility

**Intent:** Dynamic Route management operations accept both supported AI Gateway URL forms.

**Applies To:** Admin

**Acceptance Criteria:**

1. Dynamic Route detection accepts legacy and account API gateway URLs. <!-- @impl: src/lib/ai-gateway-management.ts::parseGatewayUrl --> <!-- @impl: src/routes/admin/reasoning.ts::catalog --> <!-- @impl: src/lib/live-routing-reconciliation.ts::loadLiveRoutingInventory --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057/063: accepts the account API base URL and configured gateway name for Dynamic Route inspection) --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057/063: accepts the legacy gateway URL for Dynamic Route inspection) -->
2. Dynamic Route inventory accepts legacy and account API gateway URLs. <!-- @impl: src/lib/ai-gateway-management.ts::parseGatewayUrl --> <!-- @impl: src/routes/admin/reasoning.ts::routeInventory --> <!-- @impl: src/lib/reasoning-verification.ts::loadCheckedRouteInventory --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-063: loads Dynamic Route inventory through the %s URL) -->
3. Profile discovery accepts legacy and account API gateway URLs. <!-- @impl: src/lib/ai-gateway-management.ts::parseGatewayUrl --> <!-- @impl: src/routes/admin/reasoning.ts::reasoningRoutes --> <!-- @impl: src/lib/reasoning-verification.ts::loadCheckedRouteInventory --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057/063: discovers and verifies a Dynamic Route profile through the account API URL) --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057/063: discovers and verifies a Dynamic Route profile through the legacy URL) -->
4. Connection checks accept legacy and account API gateway URLs. <!-- @impl: src/lib/ai-gateway-management.ts::parseGatewayUrl --> <!-- @impl: src/lib/live-routing-reconciliation.ts::loadLiveRoutingInventory --> <!-- @impl: src/lib/reasoning-verification.ts::connectionFingerprint --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057/063: accepts the account API base URL and configured gateway name for Dynamic Route inspection) --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057/063: accepts the legacy gateway URL for Dynamic Route inspection) -->
5. Account API gateway URLs require the gateway name. <!-- @impl: src/lib/ai-gateway-management.ts::parseGatewayUrl --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (rejects invalid draft gateway coordinates, credentials and provenance before external I/O) -->
6. Account API suffixes after the account ID are removed before use. <!-- @impl: src/lib/ai-gateway-management.ts::parseGatewayUrl --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-057/063: discovers and verifies a Dynamic Route profile through the account API URL) -->
7. Routine Administration returns either saved URL form and its conditional gateway name. <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration.test.ts (returns enterprise credential sources without exposing secret bytes) -->

**Constraints:** Compatibility does not broaden accepted gateway coordinates.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-042](#req-enterprise-042-enterprise-pi-draft-connection-and-verification)

**Verification:** Automated: [admin-configuration.test.ts](../../src/__tests__/routes/admin-configuration.test.ts), [reasoning-eligibility.test.ts](../../src/__tests__/routes/reasoning-eligibility.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-064: Route and Compatibility Profile Presentation

**Intent:** Administrators can distinguish Dynamic Routes from Native Routes wherever they configure profiles or grant access.

**Applies To:** Admin

**Acceptance Criteria:**

1. Configured and assignable Dynamic Routes display as `Dynamic Route - <route name>`. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-034/064: presents and preserves named Dynamic Routes in many-to-many group policies) -->
2. Configured native rows use `Native Route - <provider> - <model>` for title/Configure, with the user label secondary. <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-051/056/064: renders named native target rows with expanded-only controls) --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields -->
3. Policy submission retains the selected route name or opaque native handle rather than its presentation label. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::PolicyFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-064: #110 uses the native label or model fallback in group and fallback policies (%s)) -->
4. Built-in compatibility profile labels begin with `Dynamic Route` or `Native Route` and identify the provider and supported model family without transport mechanics in the profile name. <!-- @impl: web-ui/src/components/admin/pi-profile-presentation.ts::profileDisplayName --> <!-- @test: web-ui/src/__tests__/components/pi-profile-presentation.test.ts (presents the three Bedrock choices by route category and model family without transport jargon) -->

**Notes:** Configured rows identify the model first; [REQ-ENTERPRISE-056](#req-enterprise-056-native-target-disclosure-and-readiness) AC5 owns the label-first policy options. Presentation does not change submitted identities ([configuration presentation](../../documentation/lanes/configuration.md)).

**Constraints:** Presentation labels do not change route names, profile references, native target identities, or submitted policy values.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-034](#req-enterprise-034-enterprise-pi-route-administration), [REQ-ENTERPRISE-056](#req-enterprise-056-native-target-disclosure-and-readiness)

**Verification:** Automated: [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [pi-profile-presentation.test.ts](../../web-ui/src/__tests__/components/pi-profile-presentation.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-066: Native Provider Draft Persistence Before Access

**Intent:** Administrators can establish provider-model configuration before granting runtime access.

**Applies To:** Admin

**Acceptance Criteria:**

1. A complete disabled native provider-model draft can be saved without any Dynamic Route, group assignment, or fallback route. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: src/__tests__/routes/reasoning-eligibility.test.ts (REQ-ENTERPRISE-066: saves a disabled native provider target before routes or access policies exist without granting access) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: enables Save for a complete disabled native draft without access policies) -->
2. Authoritative Review rejects invalid model identifiers or context windows before Apply or Confirm Save. Rejection preserves the editable draft, displays the qualified error, and opens no confirmation. <!-- @impl: src/lib/native-ai-target-draft.ts::nativeTargetDraftShapeValid --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: enables Save for a complete disabled native draft without access policies) --> <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentAreaDetail --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: rejected authoritative Review for %s leaves the draft editable without confirmation or Apply) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: public Review failure displays the qualified fallback outcome %#) -->
3. Authoritative Review rejects missing profiles on new, edited, or enabling targets. An existing disabled target may retain one only with unchanged saved identity, label, provider, model, transport, region, context window, and exact profile reference, without edit, activation, or new-evidence authority. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: keeps Save unavailable for a native draft whose profile is unavailable) --> <!-- @impl: src/lib/native-ai-target-draft.ts::preservesDisabledNativeTarget --> <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: preserves an exact unchanged disabled missing-profile target alongside a complete edit without granting evidence) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: successful Review precedes explicit Confirm Save and applies the exact retained disabled draft) -->
4. Browser validation treats a draft that omits its provider as an AWS Bedrock draft. <!-- @impl: src/lib/native-ai-target-draft.ts::nativeTargetDraftShapeValid --> <!-- @test: src/__tests__/lib/native-ai-targets.test.ts (REQ-ENTERPRISE-066: browser validation treats an omitted provider as AWS Bedrock) -->
5. API validation defaults an omitted draft provider to AWS Bedrock. <!-- @impl: src/lib/native-ai-targets.ts::nativeTargetDraftSchema --> <!-- @test: src/__tests__/lib/native-ai-targets.test.ts (REQ-ENTERPRISE-066: API validation defaults an omitted provider to AWS Bedrock) -->
6. Browser validation rejects undeclared top-level draft fields. <!-- @impl: src/lib/native-ai-target-draft.ts::nativeTargetDraftShapeValid --> <!-- @test: src/__tests__/lib/native-ai-targets.test.ts (REQ-ENTERPRISE-066: browser validation rejects undeclared native draft fields) -->
7. API validation rejects undeclared top-level draft fields. <!-- @impl: src/lib/native-ai-targets.ts::nativeTargetDraftSchema --> <!-- @test: src/__tests__/lib/native-ai-targets.test.ts (REQ-ENTERPRISE-066: API validation rejects undeclared native draft fields) -->

**Constraints:**

- Persisting a disabled draft does not make it eligible for runtime access.
- Provider and profile authority remain Worker-validated.
- Review failures display distinct nonblank string field reasons when available; otherwise the Error message, or `Environment values are invalid.` for a non-Error. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::configurationErrorMessage --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-066: public Review failure displays the qualified fallback outcome %#) -->

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-044](#req-enterprise-044-enterprise-pi-minimum-save-and-access-policies), [REQ-ENTERPRISE-098](#req-enterprise-098-enterprise-pi-access-policy-resolution), [REQ-ENTERPRISE-055](models-and-routing.md#req-enterprise-055-native-target-authority-and-save)

**Verification:** Automated: [reasoning-eligibility.test.ts](../../src/__tests__/routes/reasoning-eligibility.test.ts), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [native-ai-targets.test.ts](../../src/__tests__/lib/native-ai-targets.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-067: Enterprise Pi Section Navigation Layout

**Intent:** Administrators can move among gateway configuration sections through a balanced navigation layout at every supported width.

**Applies To:** Admin

**Acceptance Criteria:**

1. At desktop widths, the four gateway configuration sections occupy one balanced navigation row. <!-- @impl: web-ui/src/styles/ai-routing-workspace.css::.admin-routing-nav --> <!-- @manual: On the protected Enterprise Integration deployment at desktop width, confirm all four section controls occupy one row. -->
2. At narrow-screen widths, the four gateway configuration sections form a balanced two-by-two navigation grid. <!-- @impl: web-ui/src/styles/ai-routing-workspace.css::.admin-routing-nav --> <!-- @manual: On the protected Enterprise Integration deployment at mobile width, confirm the section controls form two balanced rows without overflow. -->

**Constraints:**

- Section navigation remains keyboard-operable and preserves configuration drafts.
- The narrow-screen layout does not use horizontal scrolling or a dropdown.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-041](#req-enterprise-041-enterprise-pi-administrator-workspace)

**Verification:** Manual: [Protected Enterprise Integration section-navigation inspection](#req-enterprise-067-enterprise-pi-section-navigation-layout)

**Status:** Implemented

---

### REQ-ENTERPRISE-068: Enterprise Pi Connection Control Layout

**Intent:** Administrators can edit gateway connection values through a clear width hierarchy without narrow-screen overflow.

**Applies To:** Admin

**Acceptance Criteria:**

1. At desktop widths, gateway URL and replacement-token inputs receive the primary editing width while format stays compact. Account-API mode also shows a compact gateway-name control; legacy URLs already carry that name. <!-- @impl: web-ui/src/styles/ai-routing-workspace.css::.admin-connection-fields --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @manual: On protected Enterprise Integration at desktop width, compare four controls in account-API mode and three in legacy mode; confirm the compact and primary hierarchy. -->
2. At narrow-screen widths, visible gateway connection controls stack in one column without horizontal overflow: four in account-API mode and three in legacy mode. <!-- @impl: web-ui/src/styles/ai-routing-workspace.css::.admin-connection-fields --> <!-- @manual: On protected Enterprise Integration at mobile width, confirm both URL formats use a single-column flow without horizontal overflow. -->

**Constraints:** Connection controls retain the incumbent Administration tokens and accessible labels.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-041](#req-enterprise-041-enterprise-pi-administrator-workspace)

**Verification:** Manual: [Protected Enterprise Integration connection-control inspection](#req-enterprise-068-enterprise-pi-connection-control-layout)

**Status:** Implemented

---

### REQ-ENTERPRISE-069: Dynamic Route Profile Persistence Before Access

**Intent:** Administrators can save verified Dynamic Route configuration before granting runtime access.

**Applies To:** Admin

**Acceptance Criteria:**

1. A verified Dynamic Route profile assignment can reach Review without a group assignment or fallback route. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-069: enables Review for a verified Dynamic Route profile without an access policy) -->
2. Review and saved summaries include changed inactive route profiles and context windows without granting access. <!-- @impl: web-ui/src/components/admin/AiRoutingReview.tsx::AiRoutingSummary --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-041: reviews, saves and reloads an inactive administrator-confirmed profile and context without assigning access) -->
3. Preview reports changed inactive assignments and context windows. <!-- @impl: src/lib/admin-configuration.ts::buildConfigurationPreview --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-ENTERPRISE-043/069: previews, saves, and reloads an inactive administrator-confirmed Dynamic Bedrock assignment and changed context) -->
4. Save persists inactive assignments and context windows without activating access. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-ENTERPRISE-043/069: previews, saves, and reloads an inactive administrator-confirmed Dynamic Bedrock assignment and changed context) -->

5. Semantically unchanged AI routing submissions produce an empty change list, excluding transient receipts and preserved secrets. <!-- @impl: src/lib/admin-configuration.ts::aiRoutingComparison --> <!-- @impl: src/lib/admin-configuration.ts::buildConfigurationPreview --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-ENTERPRISE-069: compares stored policy objects with submitted ordered policies without inventing changes) -->
6. Review renders authoritative route-level before/after differences, including removals, rather than the whole submitted inventory. <!-- @impl: web-ui/src/components/admin/AiRoutingReview.tsx::AiRoutingSummary --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-069: shows only the authoritative changed route, not the unchanged configuration inventory) --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-069: shows a removed assignment from the authoritative before state) -->
7. Save rejects an empty AI routing diff before configuration writes or a revision increment. <!-- @impl: src/routes/admin/configuration-runs.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-ENTERPRISE-043/069: previews, saves, and reloads an inactive administrator-confirmed Dynamic Bedrock assignment and changed context) -->

**Constraints:**

- Saving an inactive route assignment does not grant runtime access.
- Comparison preserves policy priority and trusted verification changes.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-043](models-and-routing.md#req-enterprise-043-enterprise-pi-verified-route-activation), [REQ-ENTERPRISE-044](#req-enterprise-044-enterprise-pi-minimum-save-and-access-policies), [REQ-ENTERPRISE-098](#req-enterprise-098-enterprise-pi-access-policy-resolution)

**Verification:** Automated: [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx), [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts), [AiRoutingReview.test.tsx](../../web-ui/src/__tests__/components/AiRoutingReview.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-081: Authoritative Review Validation Feedback

**Intent:** Administrators receive actionable authoritative reasons when AI routing Review rejects a draft.

**Applies To:** Admin

**Acceptance Criteria:**

1. Preview transport preserves structured field-level validation reasons from the server. <!-- @impl: web-ui/src/api/client.ts::previewConfiguration --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-ENTERPRISE-081: preserves authoritative preview validation fields in a typed request error) -->
2. Rejected Review displays each non-empty field-level reason once. <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::configurationErrorMessage --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-081: shows each non-empty authoritative validation reason once when Review is rejected) -->
3. A non-JSON preview failure retains its actionable server message. <!-- @impl: web-ui/src/api/client.ts::previewConfiguration --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (REQ-ENTERPRISE-081: preserves a plain-text preview failure message) -->

**Constraints:** Feedback displays server-returned errors, which may quote nonsecret submitted target labels. Credentials must not be disclosed.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-044](#req-enterprise-044-enterprise-pi-minimum-save-and-access-policies), [REQ-ENTERPRISE-098](#req-enterprise-098-enterprise-pi-access-policy-resolution)

**Verification:** Automated: [client.test.ts](../../web-ui/src/__tests__/api/client.test.ts), [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx)

**Status:** Implemented

---

### REQ-ENTERPRISE-088: Group-scoped native Pi providers

**Intent:** Administrators explicitly grant or revoke personal Pi provider permission independently of sanctioned Gateway defaults.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration preserves independent Pi source and personal-provider permission per group and enabled fallback. <!-- @impl: src/lib/admin-configuration.ts::aiRoutingComparison -->  <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-ENTERPRISE-088 AC1: checkbox-only group grants and revocations survive preview save and reload) --> <!-- @test: src/__tests__/lib/personal-pi-policy.test.ts (REQ-ENTERPRISE-088 AC1: fallback preserves exact booleans and rejects coercion) --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-ENTERPRISE-088: native default survives preview save and reload without replacing managed defaults) -->
2. Accessible group/fallback controls submit source and permission independently without changing sanctioned route defaults. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::PolicyFields --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-088 AC2: group and fallback checkboxes retain independent submitted permissions) --> <!-- @test: web-ui/src/__tests__/components/ai-routing-fields-suite.tsx (REQ-ENTERPRISE-088: group and fallback native defaults submit independently of managed routes) -->
3. Review communicates source changes and personal-provider grants or revocations separately from unchanged sanctioned defaults. <!-- @impl: web-ui/src/components/admin/AiRoutingReview.tsx::AiRoutingReview --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-088 AC3: Review renders $action for $scope without changing sanctioned defaults) --> <!-- @test: web-ui/src/__tests__/components/AiRoutingReview.test.tsx (REQ-ENTERPRISE-088: Review shows the native default change without implying a permission grant or managed-route change) -->

4. Saved reconciliation preserves group and enabled-fallback source/permission preferences after route cleanup, including denied groups, without granting routes. <!-- @impl: src/lib/live-routing-reconciliation.ts::prepareSavedRoutingReconciliation --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-088 AC4: saved $piDefaultSource source and independent permission survive saved reconciliation) --> <!-- @test: src/__tests__/routes/live-routing-reconciliation.test.ts (REQ-ENTERPRISE-088 AC4: an unusable surviving profile retains source and permission without granting routes) -->

5. An omitted Pi source resolves to managed for both group and enabled-fallback policies. <!-- @impl: src/lib/personal-pi-policy.ts::resolvePersonalPiPolicy --> <!-- @test: src/__tests__/lib/personal-pi-policy.test.ts (REQ-ENTERPRISE-088 AC5: omitted group and fallback sources resolve to managed) -->
6. Choosing a Native default never grants personal-provider permission when that permission is false or omitted. <!-- @impl: src/lib/personal-pi-policy.ts::resolvePersonalPiPolicy --> <!-- @test: src/__tests__/lib/personal-pi-policy.test.ts (REQ-ENTERPRISE-088 AC6: a native default never grants permission when permission is %s) -->

**Notes:** Administration tests do not establish live startup, provider or Operator acceptance; those boundaries remain with [Container Environment](../../documentation/lanes/configuration.md#container-environment).

**Constraints:**

- Additive `allowPersonalPiProviders`, default off.
- Preserve existing fallback route validation and configured group matching.
- Human startup and explicitly approved owner-bound Operator native inference; permission alone never authorizes an Operator.
- Fixed native destinations derive from pinned Pi; cloud resource/region families retain network policy, not an arbitrary custom-origin exception.
- Native OpenAI JSON requests are bounded at eight MiB.
- Configuration alone implies no deployment, Operator activation or OAuth service.
- Startup permission changes take effect on container restart; request-time policy checks do not rely on picker state.
- Owner authentication follows the deployment's existing storage/governance regime.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-005](models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls), [REQ-ENTERPRISE-013](models-and-routing.md#req-enterprise-013-per-group-dynamic-routing), [REQ-ENTERPRISE-016](security.md#req-enterprise-016-strict-gateway-egress), [REQ-ENTERPRISE-058](models-and-routing.md#req-enterprise-058-native-model-container-publication)

**Verification:** Automated: [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts), [personal-pi-policy.test.ts](../../src/__tests__/lib/personal-pi-policy.test.ts), [ai-routing-fields-suite.tsx](../../web-ui/src/__tests__/components/ai-routing-fields-suite.tsx), [AiRoutingReview.test.tsx](../../web-ui/src/__tests__/components/AiRoutingReview.test.tsx), [live-routing-reconciliation.test.ts](../../src/__tests__/routes/live-routing-reconciliation.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-093: Saved connection check recovery

**Intent:** Administrators can distinguish configuration failures from credential rejection and retry without losing the saved connection.

**Applies To:** Admin

**Acceptance Criteria:**

1. Saved checks present safe authoritative configuration errors rather than misclassifying them as credential failures. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-093 AC1/AC2: saved connection failures show safe recovery guidance and preserve the connection for retry) -->
2. A failed check preserves the connection for an explicit retry. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-093 AC1/AC2: saved connection failures show safe recovery guidance and preserve the connection for retry) -->
3. Unexpected exceptions retain generic recovery guidance without exposing raw private error details. <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentIndex.test.tsx (REQ-ENTERPRISE-093 AC3: unexpected connection exceptions retain a safe fallback without exposing raw error details) -->

**Notes:** [Integration acceptance](../../documentation/lanes/deployment.md#integration-acceptance-checklist) remains separate from component recovery tests.

**Constraints:**

- No automatic retry or escalation.
- Checking never replaces saved credentials or starts inference.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-034](#req-enterprise-034-enterprise-pi-route-administration)

**Verification:** Automated: [EnvironmentIndex.test.tsx](../../web-ui/src/__tests__/components/EnvironmentIndex.test.tsx)

**Status:** Implemented

---

### REQ-SETUP-028: Administration persistence policy selection

**Intent:** Administrators understand and save the existing persistence-policy choice without changing unrelated governance.

**Applies To:** Admin

**Acceptance Criteria:**

1. An explicit sync-policy selection persists and reloads in either direction through Data governance in Default, Onboarding, SaaS, and Enterprise. Outside Enterprise, applying it changes no encryption, download, managed-resource, or unrelated settings. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @impl: src/routes/admin/configuration.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-017/018/028: %s sync policy defaults, previews without writes, applies both directions, and preserves omission) -->
2. In every deployment mode, an older client omitting the policy preserves the saved selection. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SETUP-017/018/028: %s sync policy defaults, previews without writes, applies both directions, and preserves omission) -->
3. Invalid submitted policy values reject in preview and direct Apply without configuration mutation in every deployment mode. <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (rejects unknown submitted sync policy %s before mutation) -->
4. In every deployment mode, malformed stored policy fails reads and omitted-policy preview/direct Apply without mutation rather than silently selecting Exclude. <!-- @impl: src/lib/sync-policy.ts::parseStoredSyncPolicyMode --> <!-- @impl: src/lib/admin-configuration.ts::validateConfigurationValues --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (rejects malformed stored sync policy on GET and omitted preview/direct Apply without selecting Exclude) -->
5. The saved policy applies to new or restarted sessions, not running daemons; saving does not automatically restart sessions. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (Data governance copy contract: accessible persistence choice %s explains consequences and submits both directions) --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-008: transports current global sync policy %s on start) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SESSION-008: sync policy survives initial configuration, both restart directions, and DO wake) -->

**Constraints:** Reuse the existing Data governance workflow without hot-changing running daemons.

**Priority:** P1

**Dependencies:** [REQ-SETUP-017](#req-setup-017-mode-aware-administration-configuration-read), [REQ-SETUP-018](#req-setup-018-stateless-environment-preview-and-bounded-execution)

**Verification:** Automated: [admin-configuration-preview.test.ts](../../src/__tests__/routes/admin-configuration-preview.test.ts), [EnvironmentAreaFields.test.tsx](../../web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx), [container-lifecycle.test.ts](../../src/__tests__/routes/container-lifecycle.test.ts), [container/index.test.ts](../../src/__tests__/container/index.test.ts)

**Status:** Implemented

---

### REQ-SETUP-234: Persistence policy selector guidance

**Intent:** Administrators can distinguish the restoration and retention consequences before choosing a persistence policy.

**Applies To:** Admin

**Acceptance Criteria:**

1. The selector explains R2 restoration in ordinary language: Exclude can persist temporary downloads within sync scope; Include cannot restore files outside approved locations. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (Data governance copy contract: accessible persistence choice %s explains consequences and submits both directions) -->
2. Copy explains that new nested agent files remain eligible, workspace and managed restrictions remain, and changing policy does not delete existing stored files. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @test: web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx (Data governance copy contract: accessible persistence choice %s explains consequences and submits both directions) -->

**Constraints:** Guidance does not change persistence policy admission or apply it to an existing daemon.

**Priority:** P1

**Dependencies:** [REQ-SETUP-028](#req-setup-028-administration-persistence-policy-selection), [REQ-STOR-055](storage.md#req-stor-055-home-persistence-admission-and-scope-transitions)

**Verification:** Automated: [EnvironmentAreaFields.test.tsx](../../web-ui/src/__tests__/components/EnvironmentAreaFields.test.tsx)

**Status:** Implemented

---

### REQ-AGENT-230: Administrator Cloudflare OAuth client configuration

**Intent:** Administrators configure the shared Cloudflare OAuth client through Administration → Environment → Integrations in every deployment mode, while each user’s grant remains separate.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration → Environment → Integrations configures the shared Cloudflare OAuth client in every mode, retaining administrator authorization and encrypted secret storage. <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (rejects a Cloudflare client secret with no ENCRYPTION_KEY (fail closed, no write)) --> <!-- @manual --> <!-- @impl: src/routes/setup/index.ts::app --> <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-AGENT-230: admin configure persists Cloudflare OAuth ciphertext that independently decrypts with the immutable key) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-AGENT-230: non-admin configure is rejected with the stored configuration unchanged) -->

**Constraints:**

- One OAuth client per operator account; each user authorizes their own Cloudflare account.
- The operator's OAuth client must be registered with `token_endpoint_auth_method = client_secret_post`.
- Only the Cloudflare OAuth client secret returned at creation authenticates; rotated secrets do not.
- The exact OAuth scope set must be granted on the operator's client — see the [Configuration](../../documentation/lanes/configuration.md) lane and verify against `GET /client/v4/oauth/scopes`.

**Priority:** P1

**Dependencies:** [REQ-AGENT-064](agents.md#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-AGENT-029](agents.md#req-agent-029-deploy-credential-propagation-to-container)

**Verification:** Manual: [Setup credential boundary record acceptance](../../documentation/lanes/configuration.md#setup-credential-boundary-record-acceptance)

**Status:** Implemented

---

### REQ-ENTERPRISE-319: Setup per-group route configuration

**Intent:** Administrators configure route-map limits without changing the selection authority of an active session.

**Applies To:** Admin

**Acceptance Criteria:**

1. Setup stores per-group route maps, rejects unknown groups, out-of-catalog routes, or defaults outside their group routes with 400, and deletes empty maps. <!-- @impl: src/lib/kv-keys.ts::SETUP_KEYS --> <!-- @test: src/__tests__/routes/setup.test.ts (Setup Routes / REQ-SETUP-001 (zero pre-config first-time setup) / REQ-SETUP-002 (step sequence) / REQ-SETUP-004 (idempotent setup) / REQ-SETUP-012 (setup completion record)) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-013: persists the per-group routing map as JSON) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-013: clears the per-group routing map when empty) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-013: rejects a group whose defaultRoute isn't in its routes) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-013: rejects an unknown Access group without changing the saved routing map) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-ENTERPRISE-013: rejects a group route not in the global catalog) -->
2. The Setup wizard renders one per-group routing card per Access group (only when ≥1 group and ≥1 route exist): toggleable route **pills** (selected = green, deselected = gray). <!-- @impl: web-ui/src/components/setup/ConfigureStep.tsx::ConfigureStep --> <!-- @impl: web-ui/src/stores/setup.ts::setupStore --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (renders one card per group, each with a route pill per catalog route) --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (does not render per-group routing when there are no groups) --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (toggles a group route when its pill is clicked) -->
3. Setup reads and writes these maps only inside the existing Enterprise-mode gate; non-Enterprise Setup preserves its prior request and response shape. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /prefill omits groupRouting when ENTERPRISE_MODE is unset) --> <!-- @manual -->

**Constraints:**

- Group configuration cannot widen the global catalog.
- Per-group route/default/reasoning maps persist separately from the global catalog and its default.
- [REQ-ENTERPRISE-013](models-and-routing.md#req-enterprise-013-per-group-dynamic-routing) owns effective policy selection.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-012](#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list)

**Verification:** Automated: [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts), [ConfigureStep.test.tsx](../../web-ui/src/__tests__/components/ConfigureStep.test.tsx), [handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts); Manual: [Admin group mode isolation acceptance](../../documentation/lanes/authentication.md#admin-group-mode-isolation-acceptance)

**Status:** Implemented

---
