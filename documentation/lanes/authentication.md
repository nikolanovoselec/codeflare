<a id="authentication--billing"></a>
<a id="authentication"></a>
<a id="user-provisioning"></a>
# Identity & Access

**Audience:** Operators, Developers

**Owns:** authentication-mode selection, credential precedence, verified identity, sessions/cookies, logout, expiry recovery, authorization middleware, admin authorization, verified-identity-to-user provisioning, approval/activation transitions, and offboarding handoffs.

**Does not own:** effective billing entitlement, provider-account connection mechanics, bucket algorithms, Access resource configuration, provider-secret placement, token containment, or frontend composition.

## Contents

- [Authentication Modes](#authentication-modes)
- [Interactive Authentication](#interactive-authentication)
- [Service Authentication](#service-authentication)
- [Identity and Authorization](#identity-and-authorization)
- [Mode-aware Routing](#mode-aware-routing)
- [Provisioning State Model](#provisioning-state-model)
- [SaaS JIT Provisioning](#saas-jit-provisioning)
- [Enterprise JIT Provisioning](#enterprise-jit-provisioning)
- [Approval and Activation](#approval-and-activation)
- [Offboarding Handoff](#offboarding-handoff)
- [Compatibility and Migration](#compatibility-and-migration)
- [Integration Aliases](#integration-aliases)
- [Authentication acceptance](#authentication-acceptance)
- [Requirement and Source Map](#requirement-and-source-map)
- [Related Documentation](#related-documentation)

## Authentication Modes

Codeflare selects one authentication branch for a request. Entering a configured branch never falls through to a weaker branch after verification fails.

| Condition | Interactive mechanism | Session credential | User authority |
|---|---|---|---|
| Session-OIDC deployment with `OAUTH_CLIENT_ID` | Worker-managed GitHub OAuth | `codeflare_session` cookie | Cryptographically verified GitHub identity plus durable user record |
| Otherwise | Cloudflare Access | `CF_Authorization` JWT | Verified Access identity plus configured/durable admission policy |
| Service secret configured and matching `X-Service-Auth` | Service automation path, evaluated first | Custom header | Synthetic admin automation identity; AD68 restrictions remain unimplemented |
| No current Access auth configuration and none previously observed in this isolate | Pre-setup header fallback | Trusted email header, not cryptographic verifier provenance | Bootstrap fallback; gated by `authConfigured`/`authConfigFetched`, not `setup:complete` |

Session-OIDC includes the configured SaaS or onboarding flows. SaaS mode alone does not imply GitHub OAuth: without `OAUTH_CLIENT_ID`, requests stay on Cloudflare Access. <!-- @impl: src/lib/access.ts::authenticateRequest -->

For onboarding sign-in assets, `ONBOARDING_LANDING_PAGE=active` together with `SAAS_MODE` not active rewrites `/login` asset requests to `/landing/login/` inside the Worker; this is asset selection, not a new redirect or authentication fallback ([REQ-AUTH-020](../../sdd/spec/authentication.md#req-auth-020-onboarding-mode-landing-integrated-login-shell) AC1).

<a id="auth-resolution-order"></a>
### Credential precedence

1. Validate the optional `X-Service-Auth` path.
2. When session-OIDC is active and GitHub OAuth is configured, validate `codeflare_session`.
3. Otherwise validate the Cloudflare Access JWT.
4. Permit pre-setup email-header fallback only when both `authConfigured` and the isolate's sticky `authConfigFetched` observation are false.
5. Reject invalid, expired, unverified, or missing credentials; never continue into another user-auth branch after failure.

### Failure posture

| Failure | Result |
|---|---|
| Invalid/expired session or Access credential | Authentication failure or top-level sign-in recovery; no JIT persistence |
| Configured identity provider unavailable | Fail closed for the request; existing durable user data is not rewritten |
| Missing optional service secret | Service authentication is disabled |
| Matching service secret | Current source returns the automation admin identity in every mode; see the explicit AD68 residual risk below |
| Unverified first-login identity | Reject before bucket claim or durable user creation |

## Interactive Authentication

<a id="direct-github-oauth-flow-req-auth-002-req-auth-021"></a>
### Direct GitHub OAuth Flow

The Worker creates a signed OAuth state carrying a nonce and bounded return target, redirects to GitHub, validates the callback state, exchanges the code, and accepts only a verified primary email. An observed GitHub `401` on either lookup can trigger one refresh using the sign-in OAuth client even if the other fetch fails. The callback then verifies both again. A transport failure without a known `401` does not trigger refresh. Sign-in never uses the repository grant, stores sign-in tokens, or returns them to the browser. Successful authentication issues `codeflare_session` with `HttpOnly`, `Secure`, and `SameSite=Lax`; the session has a one-hour lifetime and is refreshed when less than fifteen minutes remain. <!-- @impl: src/routes/github-auth.ts::app -->

Per-source-IP callback rate limiting bounds attempts to replay intercepted state. State signature, expiry, account binding and spent-nonce checks reject invalid states and sequential replay. The current KV read/write pair does not atomically exclude concurrent callbacks carrying different valid provider codes. [Issue #1386](https://github.com/nikolanovoselec/codeflare/issues/1386) records this additional limitation and the deferred complete application-owned auth/authz migration to D1; no nonce-only migration is part of cleanup. Unrecovered provider errors fail the callback; they do not fall back to Cloudflare Access inside the same request. Anonymous and signed-in root dispatch belong to [REQ-LANDING-017](../../sdd/spec/landing.md#req-landing-017-mode-aware-landing-dispatch), not the OAuth callback or provider chooser.
<!-- @impl: src/routes/github-auth.ts::app -->

<a id="auth-flow"></a>
```mermaid
flowchart TD
    A[Request] --> B[Edge routing]
    B --> C[CORS]
    C --> D[Auth Middleware]
    D --> E["getUserFromRequest()"]
    E --> F{Service token?}
    F -->|Yes| G[Return admin user]
    F -->|No| H{SaaS or Onboarding + OIDC?}
    H -->|Yes| I[Verify codeflare_session cookie]
    H -->|No| J[Verify CF Access JWT]
    I --> K[Normalize email]
    J --> K
    K --> L[Resolve user from KV]
    L --> M[Route Handler]
```

### Human Access claims for the Operator Interface

`src/lib/jwt.ts::verifyHumanAccessJWT` shares signature, issuer, audience, time validation and JWKS caching with `verifyAccessJWT`, but requires a nonempty human subject/email, application token type and no service-token `common_name`. It returns only verified subject/email/issuer/audiences and actual issued-at/expiry, never the bearer token. The existing email verifier and ordinary authentication callers retain their accepted claim shape.

This primitive is not operator admission or renewal: callers must still enforce enterprise eligibility, owner resolution and valid authority at each protected effect. Missing/expired human context cannot fall back to service/setup/session credentials. See [REQ-OPERATOR-001](../../sdd/spec/operators.md#req-operator-001-verified-human-access-claims). The primitive alone does not establish Operator admission, deployment or activation; those require the separately authorized runtime and release evidence.

<a id="cf-access-flow"></a>
### Cloudflare Access Flow

The Worker verifies Access JWTs against the configured issuer/JWKS and derives the principal from verified claims. Setup may create the Access application, groups, and policies in applicable modes; exact resource configuration belongs to [Configuration](configuration.md).
<!-- @impl: src/index.ts::app -->

Auth configuration ([REQ-SEC-016](../../sdd/spec/authentication.md#req-sec-016-request-independent-authentication-configuration-caching)) and domain-bound JWKS caches ([REQ-AUTH-003](../../sdd/spec/authentication.md#req-auth-003-cf-access-mode-for-all-other-deployments)) retain completed snapshots only. Cache misses own their I/O instead of awaiting another request's promise, and invalidation fences older reads from replacing newer cached state. Configuration keeps its five-minute populated-domain / 30-second negative TTL; JWKS keeps its one-hour TTL and 30-second key-miss refresh threshold. Authentication failures remain fail-closed.
<!-- @impl: src/lib/access.ts::loadAuthConfig -->
<!-- @impl: src/lib/jwt.ts::getPublicKeys -->

During production bootstrap ([REQ-AUTH-024](../../sdd/spec/authentication.md#req-auth-024-bootstrap-service-error-recovery)), network and server failures show a recoverable account-loading error. Retry reloads the page and starts account bootstrap again. A genuine sign-in redirect takes precedence; pending or blocked entitlement responses go to subscriptions, and an ordinary forbidden response does not mount the protected application. The component fixture simulates document reload by remounting after the error; it is not hosted navigation evidence.
<!-- @impl: web-ui/src/App.tsx::AppContent -->

```mermaid
flowchart TD
    A["Visitor"] --> B["CF Access OAuth"]
    B --> C["Access JWT"]
    C --> D["Worker verifies JWT"]
    D --> E{"User in KV?"}
    E -->|no| F["JIT pending tier"]
    E -->|yes| G["Load tier"]
    F --> H["requireActiveUser"]
    G --> H
    H -->|pending| I["/app/subscribe"]
    H -->|active| J["IDE access"]
    H -->|blocked| K["blocked"]
    I --> L["POST /api/auth/subscribe"]
    L --> J
```

The Access flow diagram illustrates Access-backed SaaS activation. Enterprise admission uses the separate [Enterprise JIT](#enterprise-jit-provisioning) path; deployment modes do not share one pending-subscription transition.

### Session issuance and refresh

Browser JavaScript cannot read either authentication cookie. API requests carry credentials automatically. Session refresh reissues the same secure cookie attributes; identity is normalized before durable lookup.

The Worker applies [REQ-AUTH-008](../../sdd/spec/authentication.md#req-auth-008-session-cookie-auto-refresh) after routing ordinary HTTP responses in configured non-Enterprise SaaS and onboarding modes, including static assets and Vault/IDE proxies. It verifies the app-owned session cookie and renews only while the token is valid and less than 15 minutes remain. The renewed cookie retains its existing scope and secure attributes. Browser cache hits produce no Worker response; WebSocket upgrades and open socket traffic do not renew. Cloudflare Access and provider credentials managed by container interceptors are separate. <!-- @impl: src/index.ts::renewSessionCookie -->

A response that explicitly issues or clears the app session cookie wins over renewal. Renewal appends its cookie without replacing other cookies or buffering the body, and sets `Cache-Control: no-store` without CDN cache-control overrides. A response with no renewal keeps its existing cache behavior. A renewal failure leaves the original response intact.

### Logout

The frontend calls `/auth/logout`. The Worker dispatches session-OIDC deployments to `/auth/github/logout`, which clears `codeflare_session`; default/Enterprise Access deployments use `/cdn-cgi/access/logout`. This avoids sending a session-OIDC return target through Access's incompatible logout redirect rules. For a denied Operator catalog, “Sign in again” uses native navigation to this dispatcher, not SPA navigation to `/` that can retain the denied session. A Cloudflare challenge instead directs you to an administrator and offers neither sign-in nor registration. <!-- @impl: src/routes/auth-redirects.ts::app --> <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement -->

<a id="access-session-expiry-and-restored-pages-req-auth-022"></a>
### Access Session Expiry and Restored Pages

`web-ui/src/api/fetch-helper.ts::redirectExpiredSession` matches `/app`, `/app/*`, `/admin`, `/admin/*` and exact `/operators`. An expired-session 401 on these paths replaces location with `/` and throws `ApiError` tagged `authRedirect`, rather than returning a non-resolving promise ([REQ-AUTH-022](../../sdd/spec/authentication.md#req-auth-022-session-expiry-on-resume-produces-a-clean-sign-in-redirect-never-a-blank-page) AC1).

A Cloudflare 403 with [`cf-mitigated: challenge`](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/) means a security check intercepted the request, not that sign-in expired. The client rejects the request without displaying the challenge HTML, redirecting or resending it. <!-- @impl: web-ui/src/api/fetch-helper.ts::baseFetch -->

Authenticated API clients treat explicit 401, manual/opaque redirects, and HTML login responses as the same expired-session condition. They replace the top-level location with `/` and render a redirecting state until navigation commits. Mobile/bfcache restoration revalidates on visibility return and persisted `pageshow`; valid sessions continue, expired sessions re-enter the normal sign-in path. Fingerprinted application assets remain immutable while HTML remains revalidating, preventing an expired restored page from replacing CSS/JavaScript with login HTML. <!-- @impl: web-ui/src/api/fetch-helper.ts::expiredSessionError --> <!-- @impl: web-ui/src/App.tsx::App -->

<a id="service-automation-auth"></a>
## Service Authentication

Service automation uses `X-Service-Auth` only when the optional Worker `SERVICE_AUTH_SECRET` is configured. Environment-specific source-secret mapping and GitHub Environment placement belong to private [Deployment testing](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/verification/deployment-testing.md).

Current source checks this header before user authentication, compares it in constant time to avoid secret-dependent timing, and returns an admin automation identity when it matches. This path supports deployment end-to-end checks. The stress-mode, SaaS-mode, and hostname restrictions accepted in [AD68](../decisions/README.md#ad68-service-token-admin-bypass-must-be-environment-gated-and-hostname-restricted) are **not implemented** and remain tracked by issue #130. This path must therefore be treated as a privileged residual risk, not described as environment-gated hardening. <!-- @impl: src/lib/access.ts::validateServiceAuthHeader -->

For [REQ-AUTH-004 AC2](../../sdd/spec/authentication.md#req-auth-004-service-token-authentication-for-service-automation), unequal UTF-8 byte lengths are rejected before comparison; equal-length buffers use Workers' `crypto.subtle.timingSafeEqual`. Cloudflare documents this primitive as [resistant to timing attacks](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/#timingsafeequal). The existing service-token tests exercise successful, same-length-mismatch and length-mismatch admission outcomes. Timing resistance is a source-backed platform guarantee, not a latency measurement or a claim that those outcome assertions benchmark timing. <!-- @impl: src/lib/access.ts::validateServiceAuthHeader -->

The automation identity carries an explicit active tier for protected app APIs. Ordinary users without a recognized tier remain pending. <!-- @impl: src/lib/access.ts::validateServiceAuthHeader --> <!-- @impl: src/middleware/auth.ts::requireActiveUser -->

Cloudflare Access service headers remain an edge-auth mechanism where configured; they are not a substitute for Codeflare's custom Worker service-auth contract.

## Identity and Authorization

<a id="user-identity"></a>
<a id="complete-saas-authentication-flow"></a>
### Verified identity

Email identities are trimmed and normalized before durable lookup. A new identity becomes eligible for provisioning only after the active cryptographic verifier succeeds. Bucket authority is resolved server-side through the user/bucket claim boundary; a caller-supplied or merely sanitized bucket name is not authority.

<a id="three-tier-auth-middleware"></a>
### Authorization middleware

| Middleware | Contract |
|---|---|
| `requireIdentity` | Requires an authenticated principal; does not independently grant active entitlement |
| `requireActiveUser` | Requires identity and applies mode-aware active-user/tier gates |
| `requireAdmin` | Requires prior authentication and a durable admin role or current Enterprise Access-group elevation |

Blocked and pending outcomes are explicit authorization failures. Effective entitlement and session-mode policy belong to [Billing](billing.md).

<a id="admin-authorization-admin-by-email-and-admin-by-group"></a>
### Admin authorization

A durable `role: 'admin'` record grants administration. Enterprise may additionally elevate a request through the configured Access admin group. That check runs only on admin-gated routes, short-circuits for a durable admin, and fails closed on a missing token, invalid Access domain, non-membership, or provider error. Elevation is request-local and writes no admin role, so group removal applies on the next request. <!-- @impl: src/middleware/auth.ts::requireAdmin -->

## Mode-aware Routing

<a id="saas-mode"></a>
<a id="root-redirect"></a>
<a id="deployment-modes"></a>
### Root and login routing

The root route chooses the landing, login, authenticated application, or setup path from deployment mode, setup state, and authenticated identity. Session-OIDC login pages remain Worker-owned; Access deployments defer interactive login to Access. Enterprise's public provider projection is empty so SPA root navigation cannot select the marketing login from Access IdPs ([REQ-ENTERPRISE-008](../../sdd/spec/setup.md#req-enterprise-008-enterprise-frontend-surface-suppression)); other deployment modes retain their provider projections. Pending SaaS users route to subscription through provisioning/entitlement policy, not through an alternative authentication mechanism. <!-- @impl: src/index.ts::app -->

<a id="cf-access-resources"></a>
### Setup boundary

Session-OIDC deployments do not create competing Cloudflare Access resources for the same application hostname. Access-backed modes may create and reconcile their Access application/policies during setup. The pre-setup header fallback checks `authConfigured`/`authConfigFetched`, not `setup:complete`. Fetching an auth domain plus a nonempty audience configuration sets the sticky observation for that isolate; later absent configuration does not clear it. `resetAuthConfigCache()` explicitly clears it, and a fresh isolate starts without that history. This is not a new setup-completion security guard. <!-- @impl: src/lib/access.ts::preSetupHeaderFallback --> <!-- @impl: src/lib/access.ts::loadAuthConfig -->

## Provisioning State Model

Provisioning begins only after the active authentication mechanism establishes cryptographic identity. Token presence, caller-supplied email, or a sanitized bucket name is insufficient.

| State / transition | Durable authority | Observable result |
|---|---|---|
| Unknown, verified SaaS identity | `user:{normalized-email}` absent | Create pending user, then route to activation/subscription |
| Unknown, verified Enterprise identity | User absent and optional Access entry gate passes | Create Enterprise JIT user with active initial state |
| Existing user | Durable record | Preserve stored role and fields; apply request-time deployment overrides separately |
| Pending → active | Approved free/direct activation or provider-confirmed paid state | Effective entitlement permits application/session behavior |
| Any → blocked | Durable administrator/provider transition | Authentication may succeed, but active-user authorization fails |
| Offboarding | Durable user plus cleanup handoffs | Revoke credentials, destroy sessions, remove scoped storage/control state |

Bucket ownership is resolved through the strongly consistent user/bucket claim boundary before durable provisioning uses it. Storage mechanics remain in [Storage & Sync](storage-and-sync.md). <!-- @impl: src/lib/access.ts::authenticateRequest -->

<a id="jit-user-provisioning"></a>
## SaaS JIT Provisioning

1. The configured Access or session-OIDC verifier produces a normalized, verified identity.
2. The resolver checks `user:{email}` and refuses first-login persistence when verifier provenance is absent.
3. The bucket claim boundary resolves durable ownership.
4. `resolveOrProvisionUser()` creates the initial pending record when the user is unknown.
5. `requireActiveUser` prevents pending application access and routes the browser to activation/subscription. <!-- @impl: src/lib/access.ts::resolveOrProvisionUser -->

This flow is provider-independent: a verified Cloudflare Access-backed SaaS identity is eligible just as a verified GitHub OAuth identity is.

### Concurrent first login

Workers KV is eventually consistent. Simultaneous first requests may both observe no record and write the same initial state; identical writes converge, but there is no per-key serialization. Bucket authority and welcome delivery use their own stronger boundaries so duplicate first-login observations do not grant another user's storage or send repeated welcome messages. Welcome serialization and retry ownership are [REQ-AUTH-012 AC1–4](../../sdd/spec/authentication.md#req-auth-012-welcome-email-on-first-login), not KV per-key serialization. <!-- @impl: src/timekeeper/index.ts::handleWelcome -->

<a id="welcome-delivery-consistency-req-auth-012"></a>
### Welcome-delivery handoff

After successful first provisioning, login awaits submission to the per-user Timekeeper. Its concurrency boundary encloses provider send and accepted-state persistence; the provider receives a deterministic idempotency key. Accepted state prevents another send; rejected or unconfigured-provider delivery remains unclaimed and retryable on a later JIT-user login. Failure is logged without failing login or rolling back the durable user record, rather than tracked by a `welcome-sent:*` KV flag. [REQ-AUTH-012 AC1–4](../../sdd/spec/authentication.md#req-auth-012-welcome-email-on-first-login). <!-- @impl: src/lib/access.ts::queueWelcomeEmail --> <!-- @impl: src/timekeeper/index.ts::handleWelcome -->

<a id="enterprise-mode-provisioning"></a>
## Enterprise JIT Provisioning

Enterprise provisioning runs before the SaaS branch for a verified Access identity.

1. `resolveOrProvisionEnterpriseUser()` returns an existing durable record without rewriting or downgrading it. Request-time Enterprise overrides are applied separately. <!-- @impl: src/lib/access.ts::resolveOrProvisionEnterpriseUser -->
2. For an unknown identity, apply the optional live group-admission gate described below before provisioning.
3. On admission, the durable record uses `addedBy: 'enterprise-jit'`, role `user`, initial advanced access fields, and unlimited subscription projection. No subscription or welcome email runs. The new account starts with `onboardingComplete: false` for managed Guided Setup.
4. Effective tier and mode resolvers force the active Enterprise behavior independently of stale stored compatibility fields.

For an unknown identity, a nonempty configured user-entry group list enables a live gate against the union of user-entry and admin groups. Membership in either list admits the identity. An empty user-entry list leaves this additional gate off, even if admin groups are configured; a required check with non-membership, missing/invalid Access token, unsafe Access domain, or provider error fails closed and creates no user. <!-- @impl: src/lib/access.ts::resolveOrProvisionEnterpriseUser -->

### Existing-user preservation and admin union

A setup administrator remains a durable admin. An Enterprise admin Access group may elevate an admitted request for admin routes without persisting role changes. When the user-entry gate is enabled, admin-group membership also satisfies admission. Admission and admin elevation remain separate decisions: admission does not itself grant administration, and admin elevation does not rewrite stored role or session-limit role resolution. [Admin authorization](#admin-authorization) owns the check.

### Fail-closed outcomes

| Failure | Result |
|---|---|
| Unverified identity | Reject before lookup/provisioning side effects |
| Configured entry group and non-member | Reject; no user write |
| Access identity lookup error or unsafe domain | Treat as non-member; no user write |
| Concurrent identical JIT writes | May both write; deterministic initial state converges |
| Existing record | Return without destructive normalization |

## Approval and Activation

<a id="self-service-subscription-flow"></a>
### Pending activation

Pending users may choose the configured activation path. When Stripe is configured, every non-free paid selection uses checkout; direct `/api/auth/subscribe` does not activate those paid tiers. Free or intentionally provider-free deployment flows follow the route's configured direct behavior.

Direct activation uses the route’s conditional Turnstile check. For new paid Stripe checkout, missing Turnstile configuration or failed verification blocks checkout; the handler exempts a stored `billingStatus` of `active` or `trialing`, without checking live Stripe status. Rejected verification creates no checkout session or checkout billing writes. Exact payment and entitlement behavior belongs to [Billing](billing.md); request/response envelopes belong to the [API Reference](api-reference.md#auth-saas-mode). <!-- @impl: src/routes/billing.ts::app.post('/checkout', -->

### Approval transitions

Administrator approval, provider-confirmed checkout, onboarding admission, and block/unblock actions must preserve verified identity and unrelated durable fields. A transition becomes visible through active-user middleware and effective entitlement; frontend selection alone cannot activate a user.

### First active login and Guided Setup

[Guided Setup](../../sdd/spec/authentication.md#req-auth-015-guided-onboarding-flow) is optional session preparation, not an approval step. The app consults `GET /api/user` after authentication and entitlement checks. A new active account goes to `/app/onboarding`; an inactive applicant cannot complete setup to gain access. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: src/middleware/auth.ts::requireActiveUser -->

- Deployment Setup and Administration → Access initialize `onboardingComplete: false` only when creating a new user record. Reapplying configuration preserves the previous flag, including its absence. Enterprise JIT initializes the same flag after Access admission. <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @impl: src/lib/admin-configuration.ts::storeAccessUsers --> <!-- @impl: src/lib/access.ts::resolveOrProvisionEnterpriseUser -->
- Public requests do not activate accounts. Individual and bulk approvals mark unmarked pending accounts incomplete. Changing an active account’s tier preserves completion. SaaS keeps its activation and checkout gates. <!-- @impl: src/routes/users.ts::app -->
- Outside SaaS, an existing unmarked account skips the automatic redirect. In SaaS only confirmed completion skips the normal first-login flow. Reopen Guided Setup from **Profile** or **Settings → Guided Tours** without changing access or tour progress. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: src/routes/user-profile.ts::app --> <!-- @impl: web-ui/src/components/settings/GuidedToursSection.tsx::GuidedToursSection -->

**Skip for now** and **Continue to Codeflare** both save through `POST /api/user/onboarding-complete` before returning home. A failed save offers Retry. After success, a short-lived tab hint for that bucket covers stale KV reads, never authentication or authorization. Completion uses `guided-setup:{normalized-email}` outside the `user:` allowlist. Existing completion flags remain valid. Finishing setup never rewrites access, even during a concurrent block or removal. <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @impl: src/routes/user-profile.ts::app --> <!-- @impl: src/lib/kv-keys.ts::getGuidedSetupKey -->

The completion marker uses the account’s creation date when available. Setup and Administration → Access preserve existing dates without filling in missing ones. An account without a date has a different marker from an identity without an account. Completion before account creation does not carry over to the new account. <!-- @impl: src/lib/guided-setup.ts::guidedSetupMarker --> <!-- @impl: src/routes/setup/index.ts::runSetupConfiguration --> <!-- @impl: src/lib/admin-configuration.ts::storeAccessUsers -->

<a id="session-mode-authorization"></a>
### Entitlement alias

Configured tier modes, paid `subscribedMode`, stored next-session preference, downgrade policy, and Enterprise override are owned by [Billing](billing.md#concurrent-session-and-mode-gates). When an administrator assigns `advanced`, `max`, or `unlimited`, source may initialize `sessionMode: 'advanced'`; that preference does not bypass effective entitlement. <!-- @impl: src/routes/users.ts::app -->

## Offboarding Handoff

**Requirement:** [REQ-SETUP-013 AC6](../../sdd/spec/setup.md#req-setup-013-managed-environment-configuration)

Managed environment Setup is deployment configuration, not an entitlement source. Enabling, replacing, disabling, or omitting its fields does not infer offboarding or invoke the user-cleanup path. Destructive offboarding requires the explicit authorized user-removal workflow, never an inferred change in a Setup payload. <!-- @impl: src/routes/setup/index.ts::default -->

Provisioning owns orchestration; specialist owners perform each operation. Explicit account cleanup is not the same contract as an individual session Stop/Delete.

| Handoff | Current result contract |
|---|---|
| Historical accounting | D1 tombstone must succeed before live account cleanup; failure returns `503 history_delete_unavailable` before live data removal |
| MCP credentials | Before destruction, close admission and atomically invalidate owner grants/pending authorization; retain closure on failure and permanently prohibit legacy import after offboarding |
| Active sessions | Confirm each owned container cleanup before deleting eligible D1 owner rows; unconfirmed cleanup fails with `503 user_cleanup_incomplete` |
| GitHub provider binding | Strict App/OAuth revocation precedes storage destruction; failure retains outstanding credentials and stops cleanup. Manual PATs clear locally without provider revocation |
| Cloudflare provider binding | OAuth revocation must succeed before storage destruction; failure retains outstanding retry credentials |
| R2 token | Revoke only after provider handoffs succeed; retain cached identity until bucket cleanup also succeeds |
| R2 objects and bucket | Empty/delete after provider and scoped-token revocation; unconfirmed bucket deletion fails with `503 user_cleanup_incomplete` |
| User/bucket KV | Remove scoped-token identity, the owner’s Guided Setup fallback and bucket control keys after confirmed bucket cleanup; delete the user record last |
| Usage/accounting state | Remove the live KV usage projection; preserve retained historical accounting under Billing |

The deletion route awaits `cleanupUserData` before success and Access-policy synchronization. Provider rejection leaves remaining user data, scoped access, the user record and outstanding provider credentials available for authorized retry; MCP admission stays closed and its invalidated grants are not restored. A previously confirmed provider revocation need not be undone. Provider credentials live in the per-bucket `deploy-keys` and `deploy-github` KV records, not R2; provider disconnects can clear credentials before bucket deletion, and final KV cleanup removes both records. A failed revocation retains the outstanding credential for retry. [Credential protection](security.md#credential-controls) depends on the configured KV encryption key. There is no atomic cross-provider transaction: inspect partial effects before retry. <!-- @impl: src/routes/users.ts::default --> <!-- @impl: src/lib/user-cleanup.ts::runOwnedUserCleanup -->

The existing owner serializes live cleanup. <!-- @impl: src/container/index.ts::cleanupOwnedUser --> It refuses new Cloudflare credential writes and waits for admitted writes before revocation. A Cloudflare callback binds to the owner epoch before exchanging its code and cannot save the grant if that epoch has since retired ([REQ-AUTH-026](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding)). <!-- @impl: src/container/index.ts::writeOwnedCloudflareDeployKeys --> Cleanup waits for all started parallel deletions before releasing exclusion, including after a rejection. <!-- @impl: src/lib/user-cleanup.ts::deleteUserKvEntries --> The public deletion contract remains email-based rather than account-incarnation/idempotency-based. A fresh authorized deletion can therefore target a recreated account. <!-- @impl: src/routes/users.ts::default --> Ordinary GitHub disconnect remains best effort; Cloudflare disconnect and manual PAT behavior keep their provider-specific contracts. A session count alone is not teardown proof. <!-- @impl: src/lib/user-cleanup.ts::cleanupUserData -->

## Compatibility and Migration

<a id="legacy-compatibility"></a>
- Legacy `accessTier` remains a read fallback while `subscriptionTier` is preferred.
- Tier mutation writes `subscriptionTier` and a compatible legacy `accessTier`; newer tier names map to legacy `advanced` where the old schema has no equivalent.
- Auth status without either stored tier preserves the legacy `advanced` fallback.
- General tier resolution uses the configured tier marked `isDefault`; `isActiveTier(undefined)` remains active for backward compatibility.
- Migration must not invent entitlement beyond those explicit compatibility defaults.
- Enterprise request-time overrides do not require rewriting older durable records.
- Normalized email remains the durable identity key input.
- Eventual consistency is explicit; no prose may claim KV per-key serialization.

<a id="cf-access-configuration-strategy"></a>
### Authentication and configuration alias

Access application creation, policy/group configuration, and deployment-mode selection belong to [Authentication Modes](#authentication-modes) and [Configuration](configuration.md).

<a id="frontend-components"></a>
### Frontend alias

Subscription, pending, administration, and Enterprise-suppression components render backend state. Component composition is not provisioning authority. The [original composition account](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/architecture-internals.md#saas-and-frontend-composition) records historical implementation; current behavior is owned by this lane, [Billing](billing.md), and the frontend sources.

## Integration Aliases

<a id="connect-github"></a>
<a id="connect-github-link-mode"></a>
<a id="connect-cloudflare-per-user-oauth-non-enterprise"></a>
### Provider account connections

Connecting GitHub or Cloudflare after authentication binds provider capability to the already verified user. Provider OAuth/PAT transport and token containment are owned by [Security](security.md#api-token-containment), [GitHub integration](api-reference.md#github-integration), and [Configuration](configuration.md). GitHub connections authorized before the `gist` scope was added must be disconnected and reconnected before gist-backed features are available.

<a id="per-user-bucket-naming"></a>
<a id="per-user-bucket-naming-req-stor-001"></a>
<a id="bucket-auto-creation"></a>
### Bucket ownership

Authentication supplies verified identity and owns the durable provisioning transition; [Storage & Sync](storage-and-sync.md) owns bucket persistence. This lane does not duplicate bucket algorithms or creation procedures.

<a id="environment-variables-for-saas-mode"></a>
### Configuration

Public activation flags, identity-provider settings, cookie secrets, email credentials, and their consumers are catalogued in [Configuration](configuration.md). Exact non-default values and environment placement belong to private [Onboarding and SaaS modes](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/onboarding-and-saas.md) and [user OAuth registration](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/integrations/user-oauth.md).

<a id="header-user-dropdown"></a>
### Frontend identity surfaces

Header/dropdown components render the current principal and invoke the canonical logout route. Component composition remains frontend implementation; it is not a second authentication authority.

<a id="common-pitfalls"></a>
### Current invariants and residual risks

- Entered authentication branches never fall through after verifier failure.
- Workers KV is eventually consistent; identical concurrent first-login writes may converge, but KV provides no per-key serialization.
- Access-group admin elevation is request-local and does not alter stored role or session-limit role resolution.
- AD68 service-auth restrictions remain unimplemented.
- Authentication success alone does not imply active entitlement, provisioning completion, or storage readiness.

## Authentication acceptance

Use existing disposable targets and identities with current authorization for protected access, authentication and any state changes. Record redacted outcomes, never credentials. Missing prerequisites leave the affected check unverified. These methods grant no additional permission or execution evidence.

### Logout mode acceptance

For REQ-AUTH-009 AC1/AC4, use approved signed-in SaaS/onboarding OIDC and Access deployments. Activate the account Logout control and inspect redacted navigation. Pass only if each starts at `/auth/logout`, the backend selects `/auth/github/logout` for session-OIDC or the configured Access logout endpoint otherwise, clears the session and ends at the mode-appropriate login page with security headers. Service authentication cannot substitute for human logout; an OIDC return target must not go through Access.

### Verified primary email acceptance

For REQ-AUTH-002 AC6, use owner-approved existing GitHub identities with a verified primary email and without one. Complete a fresh normal OAuth flow once per identity. Pass only if the first resolves its verified primary email and the second reaches `/?error=no-verified-email` without a session. Secondary-only or unverified primary addresses must not be accepted. Never reuse callback codes/state, capture exchanged tokens, create accounts or alter email settings for this check.

### Account dropdown layout acceptance

For [REQ-AUTH-016 AC3](../../sdd/spec/authentication.md#req-auth-016-header-user-dropdown), use an approved, already signed-in workspace and open the Header account menu at a narrow mobile viewport. It must appear as a sheet anchored to the bottom of the viewport. For desktop placement and fallback (AC4), follow [Workspace header acceptance](terminal-and-ide.md#workspace-header-acceptance). The component tests separately cover opening and the mode-specific action set, not the rendered position.

For [REQ-AUTH-028](../../sdd/spec/authentication.md#req-auth-028-workspace-profile-sheet-dismissal), tap unused space inside the sheet and confirm it stays open. With the sheet closed, confirm a harmless Chat control such as Events changes state, then restore it. With Profile open, tap the same control: the sheet must close, focus must return to Profile, and the control must stay unchanged. Reopen Profile and confirm the icon still toggles it closed.

Record the banner and header-entry cases separately. Use the same baseline and dismissal check over a harmless banner control. For the entry case, open Profile while the header is entering, then tap the previously checked Chat control. Profile should close without activating it, and the header must not fade or shift again. Only exercise these cases where a safe target and the required state are observable.

Open Profile from the keyboard and confirm the first reachable action receives focus. Press Escape from an ordinary account action, then repeat from overflowed Operators when available. Each time, the sheet must close and focus must return to Profile.

With focus inside the sheet, widen into inline placement: the sheet must close and focus must return to Profile. Repeat with focus on a harmless outside control, without activating it. The inline menu should stay open and the outside control should retain focus.

For all Profile checks, record the browser engine and version and mark each unexercised case unverified.

### Access redirect acceptance

For REQ-AUTH-003 AC1, open a protected application page and API endpoint on the approved Access deployment from a signed-out browser without service-auth headers. Inspect navigation without submitting credentials. Pass only if Access redirects to the configured identity provider without exposing protected content. Finishing authentication requires separate approval; a Worker 401 alone does not establish the Access redirect.

### Provisioning and onboarding acceptance

On phone and desktop, check that Guided Setup opens with the centered Codeflare logo and name over the blue gradient. The available cards should be numbered in sequence, with no gap for a missing connection. Check both connected and disconnected cards: a long account identity must wrap without pushing an action off screen. Skip and Continue must remain reachable with enlarged text.

After live authentication, GitHub and Cloudflare connections started in [Guided Setup](../../sdd/spec/authentication.md#req-auth-015-guided-onboarding-flow) (AC1, AC5) return to `/app/onboarding` only with valid, unused, bucket-bound state. This also applies when users reopen setup manually. The signed state selects a fixed route, never a caller-supplied URL. Cloudflare account selection stays on the setup card. When an expired GitHub return lands at `/app/`, the first-login redirect preserves the error for display in setup.

Only non-Enterprise SaaS shows [subscription cards](../../sdd/spec/authentication.md#req-auth-025-guided-setup-agent-subscription-cards) for the profile’s eligible coding agents. Bash, unavailable agents and unknown profiles produce no links. For the public demo, verify guidance to run `/login` in Vibe or Code using a personal subscription or API key, and that Operators require separate permission. For Dispatcher on onboarding, use the app-owned GitHub session and active account, not Cloudflare Access. A login does not authorize repository operations or grant Operator access. Enterprise explains managed access without AI subscription promotion. Configured GitHub and Cloudflare connections remain optional in both modes.

For [REQ-AUTH-030](../../sdd/spec/authentication.md#req-auth-030-guided-setup-admission), use approved identities to check first login after public approval, Enterprise Access admission and new account creation through Setup or Administration. Verify an existing unmarked non-SaaS account stays at home. With separate write approval, exercise each exit, confirm a subsequent login stays at home, then reopen Guided Setup from Settings. In Enterprise, check **Profile → Guided Setup** on the dashboard and in a workspace, including the mobile Profile sheet. A failed save must keep the page open for retry.

For REQ-AUTH-007 AC3/AC5 and REQ-AUTH-015 AC3/AC4, use existing approved pending, first-time-active and onboarding-complete SaaS identities. Sign in normally: pending must reach subscriptions; first-time active must reach Guided Setup. With separate write approval, complete onboarding and sign in again; the completed identity must not return to onboarding. Pass only if all transitions occur. Missing states or completion prerequisites remain unverified; this check authorizes no KV edits, payment, provider connection or entitlement changes.

For [REQ-AUTH-021](../../sdd/spec/authentication.md#req-auth-021-onboarding-mode-sign-in-choices-and-access-request-flow) AC3, compare retained SaaS and Enterprise sign-in records with onboarding configured: neither may enter the onboarding access-request branch or stamp a request through it. The route fixture covers the SaaS case. For AC6, the first-request and retry fixtures cover normal mail delivery and suppression after stamping; the separate error handlers establish the failure branches in source, not executed mail-failure evidence. <!-- @impl: src/routes/github-auth.ts::onboardingAccessRequest -->

The GitHub callback checks the stored `subscriptionTier`. For an existing record with that field absent, the legacy compatibility predicate treats the record as active and redirects to `/app/`, without stamping an access request. The API gate separately resolves the effective tier using the legacy `accessTier` supplied by identity resolution. For a legacy pending or blocked record, the callback points to `/app/` even though the API gate denies protected requests. The redirect alone does not establish that the shell loads. The active-user redirect fixture sets an explicit `subscriptionTier` and does not exercise this divergence. <!-- @impl: src/routes/github-auth.ts::onboardingAccessRequest --> <!-- @impl: src/lib/subscription.ts::isActiveTier --> <!-- @impl: src/middleware/auth.ts::requireActiveUser -->

### Session refresh acceptance

Use approved non-Enterprise SaaS and onboarding sessions. In separate observations, let a session age into the final fifteen minutes and inspect an API response, a network-fetched asset, or authorized Vault/IDE HTTP traffic. A renewal passes if the original response remains usable and the cookie retains its scope and security attributes with a new one-hour lifetime; record attributes and timing, not token values. Repeat with a fresh session to confirm no renewal and unchanged asset caching.

Trace the exported Worker fetch boundary for route coverage. Renewal must not undo a logout, introduce a redirect, cache a renewed credential, or alter a successful WebSocket upgrade. Open socket traffic and browser cache hits do not exercise the renewal boundary. Do not forge cookies, replay expired sessions, or treat one response as universal or deployed acceptance.

### Protected login first-paint acceptance

For REQ-AUTH-013 AC4, use the existing agent-driven browser-e2e lane against the protected deployment after access/authentication approval. Navigate freshly to SaaS login and inspect the initial painted frame before entrance effects finish. Pass only if branding, provider choices and Continue are visible immediately, without entrance opacity or transform hiding them. A component test, settled screenshot or public landing capture is not first-paint acceptance. Record target/revision and observation, not cookies or login data.

### Gravatar fallback acceptance

Enterprise uses the local account-shield avatar in Header and Dashboard. It does not send an email hash to Gravatar ([REQ-AUTH-017 AC5](../../sdd/spec/authentication.md#req-auth-017-gravatar-integration)).

For REQ-AUTH-017 AC2, use a non-Enterprise deployment and an approved existing identity with no Gravatar. Open Header and Dashboard and let avatar lookup finish. Pass only if both show the account-shield fallback, not a broken image or blank avatar. Do not alter Gravatar profiles, expose the address or simulate network failure as proof of the no-Gravatar case.

### Admin user panel acceptance

For [REQ-AUTH-023](../../sdd/spec/authentication.md#req-auth-023-admin-user-browsing-and-mode-specific-controls) AC1–AC4 and [REQ-AUTH-018](../../sdd/spec/authentication.md#req-auth-018-user-management-admin-panel) AC1–AC5, use approved SaaS and onboarding admin deployments with existing disposable users across tiers and known capacity. Open `/admin/users`, compare tier headings and current/maximum counts, then search for a known user.

With separately approved mutations, approve pending users, change SaaS tier/session mode, and use onboarding Approve/Block and bulk approval. The bulk action shows the count of pending users in the current search. It must not include filtered-out accounts or allow a second approval while those accounts are updating. Pass each operation only when its successful response updates visible state; onboarding approval must grant unlimited/advanced full access. Preserve admin-only/mode gates.

For [REQ-AUTH-032](../../sdd/spec/authentication.md#req-auth-032-hosted-access-approval-email), compare captured request and approval emails for a disposable onboarding account. Both should have the same coral wordmark, heading and body type, paragraph spacing and team signature. The first confirms a queued request. After individual or bulk approval, each newly approved recipient should get **Codeflare access request**, not a plan update. Check that both greetings read “Hey there,” without a name or email address. Verify the approval’s same-account link, provider `/login` instructions, Zero Trust limitations and feedback invitation. A repeated grant should not send another approval. Use captured mail unless delivery to a test inbox is explicitly authorized.

For [REQ-AUTH-026](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding) AC1, check that **Delete data** identifies the intended account in the confirmation. Cancel and verify the row remains. Then delete only an explicitly authorized disposable user and verify a successful response updates the displayed state. A disappeared row does not establish AC2–3's independent cleanup and revocation outcomes.

### Account status API acceptance

For REQ-AUTH-019 AC2–AC6, require owner-supplied disposable states: stored/absent user records, cached token absent/present, incomplete setup and provisioning failure. Separately authorize writes/provider calls. POST `/api/user/onboarding-complete` and read back completion through `GET /api/user`. For an absent user record, verify the identity-scoped fallback persists without adding a `user:` record or changing a different account. Do not conflate that handler check with JIT provisioning. GET `/api/user/r2-status` must report cached credential presence without returning the credential or claiming provider validation.

POST `/api/user/ensure-r2-token`: require ready on success, 503 for incomplete setup, and 500 for provisioning failure. To verify 401 for absent identity, satisfy earlier request guards; a failed write CSRF check returns 403 first. With working limiting and no stress bypass, verify that request six in a minute for the same owner returns 429 without another provisioning operation. Missing states block that branch; do not manufacture them through credential/KV changes, new infrastructure, or fault harnesses.

### Admin group mode isolation acceptance

For [REQ-ENTERPRISE-014](../../sdd/spec/authentication.md#req-enterprise-014-admin-access-via-cloudflare-access-groups) AC5 and [REQ-ENTERPRISE-312](../../sdd/spec/setup.md#req-enterprise-312-admin-access-group-configuration) AC3, require approved Enterprise/non-Enterprise targets, administrator/non-administrator identities and an owner-identified same-input pre-change baseline. Compare Setup prefill/configure bytes and admin authorization in each mode, redacting credentials consistently. Pass only if group reads/writes are Enterprise-gated and non-Enterprise shapes/authorization remain unchanged.

No durable role write may result from request-local elevation. Missing/invalid tokens, unsafe Access domains or provider failures must never elevate. Missing baselines or mode targets mean blocked acceptance, not a fabricated historical snapshot or permission to change roles/configuration. Definition of this method does not establish its execution.

## Requirement and Source Map

Exhaustive requirement status remains in active SDD domains. This is navigation, not a coverage or acceptance ledger.

| Concern | Requirements / decisions | Implementation / behavioral evidence |
|---|---|---|
| Mode selection and credential order | [REQ-AUTH-001](../../sdd/spec/authentication.md#req-auth-001-two-authentication-modes), [REQ-AUTH-011](../../sdd/spec/authentication.md#req-auth-011-auth-resolution-order) | `src/lib/access.ts::authenticateRequest`; `src/__tests__/lib/access*.test.ts` |
| GitHub OAuth and verified email | [REQ-AUTH-002](../../sdd/spec/authentication.md#req-auth-002-saas-mode-uses-direct-github-oauth) | `src/routes/github-auth.ts`; `src/__tests__/routes/github-auth*.test.ts` |
| Logout and expiry recovery | [REQ-AUTH-009](../../sdd/spec/authentication.md#req-auth-009-logout-dispatches-by-mode), [REQ-AUTH-022](../../sdd/spec/authentication.md#req-auth-022-session-expiry-on-resume-produces-a-clean-sign-in-redirect-never-a-blank-page) | `src/routes/auth-redirects.ts`, `web-ui/src/api/fetch-helper.ts`, `web-ui/src/App.tsx`; redirect/restored-session suites |
| Service automation residual | [REQ-AUTH-004](../../sdd/spec/authentication.md#req-auth-004-service-token-authentication-for-service-automation), [AD68](../decisions/README.md#ad68-service-token-admin-bypass-must-be-environment-gated-and-hostname-restricted) | `src/lib/access.ts::validateServiceAuthHeader`; issue #130 and access/service-auth suites |
| Admin authorization | [REQ-AUTH-018](../../sdd/spec/authentication.md#req-auth-018-user-management-admin-panel), [REQ-AUTH-023](../../sdd/spec/authentication.md#req-auth-023-admin-user-browsing-and-mode-specific-controls), [REQ-ENTERPRISE-014](../../sdd/spec/authentication.md#req-enterprise-014-admin-access-via-cloudflare-access-groups) | `src/middleware/auth.ts::requireAdmin`; Enterprise access-group suites. Original provisioning map named `src/lib/access.ts::requireAdmin`; retain that original pointer as historical, not current handler authority |
| Verified SaaS JIT | [REQ-AUTH-007](../../sdd/spec/authentication.md#req-auth-007-jit-user-provisioning-in-saas-mode) | `src/lib/access.ts::resolveOrProvisionUser`; access/JIT suites |
| Enterprise JIT and entry group | [REQ-ENTERPRISE-010](../../sdd/spec/authentication.md#req-enterprise-010-access-gated-jit-user-provisioning) | `src/lib/access.ts::resolveOrProvisionEnterpriseUser`; Enterprise access-group suites |
| Activation/subscription handoff | [REQ-SETUP-009](../../sdd/spec/setup.md#req-setup-009-subscribe-page-with-tier-selection), [Subscription SDD](../../sdd/spec/subscription.md) | auth/billing routes; subscribe/checkout suites |
| Offboarding | [REQ-AUTH-026](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding), [REQ-GITHUB-005](../../sdd/spec/github.md#req-github-005-disconnect-and-offboarding-revocation) (ordinary disconnect) | user cleanup and specialist owners; cleanup/revocation suites |

<a id="specification-coverage"></a>
## Related Documentation

- [Billing](billing.md) — effective entitlement and payment lifecycle
- [Security](security.md) — credential containment and residual risks
- [Configuration](configuration.md) — settings, Access resources, routine Administration
- [Storage & Sync](storage-and-sync.md) — durable bucket behavior
- [API Reference](api-reference.md) — authentication, provider, and user/admin contracts
- [Architecture](architecture.md) — cross-component identity and provisioning flows
