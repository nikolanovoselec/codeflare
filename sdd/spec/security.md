# Security

Security requirements for authentication enforcement, credential isolation, encryption, rate limiting, input validation, and hardening.

**Domain owner:** Worker middleware layer

### Key Concepts

- **Authentication Gate** -- Middleware that rejects unauthenticated requests to protected surfaces (application pages, API endpoints, and the setup wizard).
- **Rate Limiting** -- Per-user request throttling backed by persistent storage with in-memory fallback. Keyed by authenticated user identity, with client IP as fallback for unauthenticated requests. Fail-closed for security endpoints, fail-open for resource endpoints.
- **Encryption at Rest** -- Authenticated AES-256-GCM encryption of credential values stored in persistent storage. Ciphertext carries a version prefix so future schemes can be added without breaking reads.
- **SSE-C** -- Server-Side Encryption with Customer-Provided Keys. R2 objects are encrypted via the SSE-C scheme. Files are visible in the dashboard but contents are unreadable without the key.
- **Security Headers** -- Standard HTTP response headers (HSTS, CSP, X-Frame-Options, etc.) applied globally to prevent common web attacks.

### Out of Scope

- WAF rules and DDoS protection (handled by Cloudflare's edge network)
- Penetration testing automation (pentest.yml is a lightweight probe suite, not a full pentest tool)
- Certificate management (handled by Cloudflare's edge TLS termination)
- R2 bulk-nuke workflow for SSE-C encryption migration (removed; vault bootstrap-hop handles per-session key setup without bulk wipe)

### Domain Dependencies

- **Authentication** -- Auth enforcement ([REQ-SEC-001](#req-sec-001-authenticated-endpoints-reject-unauthenticated-requests)) depends on auth mode resolution from the Authentication domain
- **Storage** -- R2 encryption ([REQ-SEC-005](#req-sec-005-r2-files-encrypted-at-rest-with-sse-c-when-operator-configures-an-encryption-key)) depends on R2 bucket operations from the Storage domain
- **Subscription** -- Tier-based rate limits and blocked-user enforcement ([REQ-SEC-015](#req-sec-015-blocked-user-cannot-self-upgrade-subscription)) depend on effective tier resolution from the Subscription domain

---

### REQ-SEC-001: Authenticated endpoints reject unauthenticated requests

**Intent:** Protected API data and mutation boundaries, including Setup APIs after first configuration, must deny unauthenticated access. The static SPA shell may remain publicly deliverable; it exposes no protected data and its API calls still authenticate.

**Applies To:** User

**Acceptance Criteria:**

1. Unauthenticated requests to protected API and post-setup configuration endpoints receive 401, 302, or 403 responses. Static application routes may return the public SPA shell, but protected data is unavailable until its API requests authenticate. <!-- @impl: src/lib/access.ts::authenticateRequest --> <!-- @impl: src/index.ts::default --> <!-- @test: src/__tests__/lib/access.test.ts (access.ts / REQ-AUTH-001 (two authentication modes) / REQ-AUTH-007 (JIT user provisioning in SaaS) / REQ-AUTH-012 (welcome email on provisioning)) -->
2. In CF Access mode, requests without a valid CF Access session credential are rejected. <!-- @impl: src/lib/access.ts::getUserFromRequest --> <!-- @test: src/__tests__/lib/access.test.ts (access.ts / REQ-AUTH-001 (two authentication modes) / REQ-AUTH-007 (JIT user provisioning in SaaS) / REQ-AUTH-012 (welcome email on provisioning)) -->
3. In SaaS mode, requests without a valid SaaS session credential are rejected. <!-- @impl: src/lib/access.ts::getUserFromRequest --> <!-- @test: src/__tests__/lib/access.test.ts (access.ts / REQ-AUTH-001 (two authentication modes) / REQ-AUTH-007 (JIT user provisioning in SaaS) / REQ-AUTH-012 (welcome email on provisioning)) --> <!-- @test: src/__tests__/lib/access.test.ts (REQ-SEC-001 AC3: configured SaaS sessions reject missing, malformed, and wrong-signer cookies without granting bucket ownership) -->
4. Injecting the pre-setup header-trust signal does not bypass authentication after setup is complete. <!-- @impl: src/lib/access.ts::getUserFromRequest --> <!-- @test: src/__tests__/lib/access.test.ts (access.ts / REQ-AUTH-001 (two authentication modes) / REQ-AUTH-007 (JIT user provisioning in SaaS) / REQ-AUTH-012 (welcome email on provisioning)) --> <!-- @test: src/__tests__/lib/auth-config-fetch-dedup.test.ts (REQ-SEC-001 AC4: a request arriving between domain and audience reads cannot trust an unsigned header) -->
5. Transient storage failures during auth-config fetch do not permanently degrade authentication to the pre-setup trust model. Incomplete or failed fetches cannot publish partial configuration that enables unsigned identity admission. <!-- @impl: src/lib/access.ts::getUserFromRequest --> <!-- @test: src/__tests__/lib/access.test.ts (access.ts / REQ-AUTH-001 (two authentication modes) / REQ-AUTH-007 (JIT user provisioning in SaaS) / REQ-AUTH-012 (welcome email on provisioning)) --> <!-- @impl: src/lib/access.ts::loadAuthConfig --> <!-- @test: src/__tests__/lib/auth-config-fetch-dedup.test.ts (REQ-SEC-001 AC5: failure reading %s cannot publish partial auth config for a repeated request) -->
6. The setup-status endpoint is always public and returns only configuration status, no secrets. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @manual -->

**Constraints:**

- Pre-setup configuration endpoints required before first-run completion are intentionally public ([AD10](../../documentation/decisions/README.md#ad10-bootstrap-window-pre-setup-endpoints-csrf-and-worker-name-derivation)).
- A dedicated service-token authentication path is checked first in all modes.
- Concurrent authentication configuration publication uses complete reads under [REQ-SEC-016](authentication.md#req-sec-016-request-independent-authentication-configuration-caching) AC2/AC4.

**Priority:** P0

**Dependencies:** [REQ-AUTH-001](authentication.md#req-auth-001-two-authentication-modes), [REQ-AUTH-010](authentication.md#req-auth-010-auth-bypass-prevention)

**Verification:** Automated: [auth-config-fetch-dedup.test.ts](../../src/__tests__/lib/auth-config-fetch-dedup.test.ts), [access](../../src/__tests__/lib/access.test.ts); Manual: [Authentication-gate probe](../../documentation/lanes/ci-cd.md#authentication-gate-probe)

**Status:** Implemented

---

### REQ-SEC-002: API tokens never enter containers

**Intent:** The master Cloudflare API token must never be exposed inside container environments. Containers receive only scoped, per-user credentials.

**Applies To:** User

**Acceptance Criteria:**

1. The master Cloudflare API token is never exposed inside container environments. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-SEC-002 AC1/AC2: no deployment credential enters the container environment (strict=%s)) -->
2. Containers receive only per-user scoped R2 credentials (access key pair), never the master API token. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: src/lib/r2-admin.ts::getOrCreateScopedR2Token --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-SEC-002 AC1/AC2: no deployment credential enters the container environment (strict=%s)) -->
3. R2 credentials passed to containers are scoped to the user's bucket (Object Read + Write only). <!-- @impl: src/lib/r2-admin.ts::getOrCreateScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (r2-admin / REQ-SEC-003 (per-user R2 tokens scoped to user bucket) / REQ-SESSION-003 (R2 bucket mounted and synced on start) / REQ-STOR-001 AC2 (createBucketIfNotExists is idempotent and race-safe)) -->

**Constraints:**

- The Worker/DO acts as a security boundary between the API token and container-executed user code.
- Per-user Cloudflare OAuth tokens never enter non-enterprise containers; only a placeholder does, and the Worker injects refreshed credentials at the Cloudflare API boundary ([REQ-AGENT-078](agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary)).
- This boundary mirrors enterprise Browser Rendering credential isolation in [REQ-BROWSER-008](browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container).

**Priority:** P0

**Dependencies:** [REQ-SEC-003](#req-sec-003-per-user-r2-tokens-scoped-to-user-bucket)

**Verification:** Automated: [container environment](../../src/__tests__/container/container-env.test.ts), [R2 credential scope](../../src/__tests__/lib/r2-admin.test.ts)

**Status:** Implemented

---

### REQ-SEC-003: Per-user R2 tokens scoped to user bucket

**Intent:** Each user's container receives an R2 API token restricted to that user's storage bucket, preventing cross-user data access.

**Applies To:** User

**Acceptance Criteria:**

1. The system creates a per-user Cloudflare API token scoped to that user's R2 bucket (Object Read + Write only). <!-- @impl: src/lib/r2-admin.ts::createScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (r2-admin / REQ-SEC-003 (per-user R2 tokens scoped to user bucket) / REQ-SESSION-003 (R2 bucket mounted and synced on start) / REQ-STOR-001 AC2 (createBucketIfNotExists is idempotent and race-safe)) -->
2. Token credentials are derived deterministically so the token ID and a hash of the token value form an S3-compatible credential pair. <!-- @impl: src/lib/r2-admin.ts::createScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (r2-admin / REQ-SEC-003 (per-user R2 tokens scoped to user bucket) / REQ-SESSION-003 (R2 bucket mounted and synced on start) / REQ-STOR-001 AC2 (createBucketIfNotExists is idempotent and race-safe)) -->
3. Tokens are cached per user (encrypted when operator-provided encryption is configured). <!-- @impl: src/lib/r2-admin.ts::getOrCreateScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (should return cached token from KV r2token:{email} if exists and token is valid) --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (REQ-SEC-003 AC3: configured encryption stores the scoped credentials and reuses their ciphertext) -->
4. Cached tokens are validated before use; only a definitive 404 from the token-existence check invalidates the cache. <!-- @impl: src/lib/r2-admin.ts::getOrCreateScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (r2-admin / REQ-SEC-003 (per-user R2 tokens scoped to user bucket) / REQ-SESSION-003 (R2 bucket mounted and synced on start) / REQ-STOR-001 AC2 (createBucketIfNotExists is idempotent and race-safe)) -->
5. Transient verification errors assume the token is still valid to prevent unnecessary downstream auth failures. <!-- @impl: src/lib/r2-admin.ts::getOrCreateScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (r2-admin / REQ-SEC-003 (per-user R2 tokens scoped to user bucket) / REQ-SESSION-003 (R2 bucket mounted and synced on start) / REQ-STOR-001 AC2 (createBucketIfNotExists is idempotent and race-safe)) -->
6. Tokens are revoked on user deletion after confirmed container cleanup and provider revocation, before bucket/local cleanup; failed provider revocation retains scoped access and user bytes for retry. <!-- @impl: src/lib/user-cleanup.ts::cleanupUserData --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AUTH-018 AC3 / REQ-SEC-003 AC6: provider %s preserves storage authority until revocation and retry converges) --> <!-- @impl: src/lib/r2-admin.ts::deleteScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (should DELETE to CF API /accounts/{id}/tokens/{tokenId} (not /r2/tokens)) -->
7. Token creation requires the upstream API permission to manage tokens on the deploy credential. <!-- @impl: src/lib/r2-admin.ts::createScopedR2Token --> <!-- @test: src/__tests__/lib/r2-admin.test.ts (r2-admin / REQ-SEC-003 (per-user R2 tokens scoped to user bucket) / REQ-SESSION-003 (R2 bucket mounted and synced on start) / REQ-STOR-001 AC2 (createBucketIfNotExists is idempotent and race-safe)) -->

**Constraints:**

- Token verification runs on every cache hit, not just on creation.
- Verification failures due to transient errors do not delete the cached token.

**Priority:** P0

**Dependencies:** [REQ-SEC-004](#req-sec-004-credential-encryption-at-rest-cryptographic-contract)

**Verification:** Automated: [user-cleanup.test.ts](../../src/__tests__/lib/user-cleanup.test.ts), [r2-admin.test.ts](../../src/__tests__/lib/r2-admin.test.ts)

**Status:** Implemented

---

### REQ-SEC-004: Credential encryption-at-rest cryptographic contract

**Intent:** When an operator provides an encryption key, the cryptographic contract for encryption-at-rest (key import shape, algorithm, ciphertext format, AAD binding, isolate caching) is fixed and pentest-verifiable.

**Applies To:** User

**Acceptance Criteria:**

1. The operator-provided encryption key must be a base64-encoded 256-bit value (exactly 32 bytes decoded). Non-base64 or wrong-length values are rejected at startup. <!-- @impl: src/lib/kv-crypto.ts::importEncryptionKey --> <!-- @impl: src/index.ts::fetch --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (kv-crypto / REQ-SEC-004 (credential encryption-at-rest cryptographic contract) / REQ-SEC-006 (transparent KV encryption migration)) -->
2. Credential values (LLM keys, deploy keys, R2 tokens) are encrypted at rest with authenticated encryption. <!-- @impl: src/lib/kv-crypto.ts::encryptForKV --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (kv-crypto / REQ-SEC-004 (credential encryption-at-rest cryptographic contract) / REQ-SEC-006 (transparent KV encryption migration)) -->
3. Ciphertext carries a version prefix and a random IV per write, so re-encrypting the same plaintext produces a different ciphertext. <!-- @impl: src/lib/kv-crypto.ts::encryptForKV --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (encryptForKV / decryptFromKV / REQ-SEC-004 AC3 (v1: prefix ciphertext format) / REQ-SEC-004 AC4 (AAD binding to KV key)) -->
4. The storage key name is bound as additional authenticated data, preventing ciphertext from being copied between storage keys. <!-- @impl: src/lib/kv-crypto.ts::encryptForKV --> <!-- @test: src/__tests__/security/kv-crypto-security.test.ts (REQ-SEC-004 AC4: KV key name bound as AAD) -->
5. A completed encryption-key import is cached and reused for the worker instance's lifetime. Concurrent initial calls may each import the same configured key; key rotation remains unsupported. <!-- @impl: src/lib/kv-crypto.ts::getOrImportKey --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (kv-crypto / REQ-SEC-004 (credential encryption-at-rest cryptographic contract) / REQ-SEC-006 (transparent KV encryption migration)) --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (REQ-SEC-004 AC5: repeated same-source calls return the same CryptoKey; invalid input cannot replace it) -->

**Constraints:**

- `ENCRYPTION_KEY` is immutable for a deployment.
- Changing it requires wiping and redeploying Codeflare; encryption-key rotation and migration are deliberately unsupported.
- Legacy plaintext encryption under the unchanged key is a separate operation ([REQ-SEC-006](#req-sec-006-transparent-kv-encryption-migration)).
- Operational masking, missing-key warning, and non-secret allowlist live in [REQ-SEC-018](#req-sec-018-credential-encryption-operational-policy).

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [kv-crypto.test.ts](../../src/__tests__/lib/kv-crypto.test.ts), [kv-crypto-security.test.ts](../../src/__tests__/security/kv-crypto-security.test.ts)

**Status:** Implemented

---

### REQ-SEC-005: R2 files encrypted at rest with SSE-C when operator configures an encryption key

**Intent:** Protect eligible R2 object contents with the operator’s customer key when the committed bucket regime requires SSE-C, subject to the documented migration exceptions.

**Applies To:** User

**Acceptance Criteria:**

1. R2 object operations use SSE-C headers when required by the bucket regime, subject to the verified empty-object exception in [REQ-ENTERPRISE-020](storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine). <!-- @impl: src/lib/r2-sse.ts::getSseHeaders --> <!-- @test: src/__tests__/lib/r2-sse.test.ts (r2-sse / REQ-SEC-005 (R2 credentials never logged or exposed)) --> <!-- @test: src/__tests__/routes/storage-upload.test.ts (REQ-SEC-005: %s emits SSE-C only for the committed encrypted regime) --> <!-- @test: src/__tests__/lib/r2-migration.test.ts (REQ-ENTERPRISE-020 AC5: independently proves a plain empty object alongside SSE-C objects (%s)) -->
2. The SSE-C scheme uses AES-256; the request carries the customer-provided key and a key-hash so the storage layer can verify integrity. <!-- @impl: src/lib/r2-sse.ts::getSseHeaders --> <!-- @test: src/__tests__/lib/r2-sse.test.ts (returns 3 SSE-C headers when ENCRYPTION_KEY is set) -->
3. The encryption key is propagated from Worker to Durable Object to container as part of the session environment. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (buildEnvVars (REQ-SESSION-016 AC3) / REQ-MEM-010 AC4 (USER_TIMEZONE feeds capture pipeline) / REQ-AGENT-031 (LLM API keys + agent-specific keys propagated to container env)) -->
4. In containers, R2 traffic subject to SSE-C carries the customer-provided key. <!-- @impl: entrypoint.sh::create_rclone_config --> <!-- @test: host/__tests__/entrypoint-governed-sync.test.js (REQ-ENTERPRISE-018: rclone.conf under Governed Mode (entrypoint.sh create_rclone_config)) -->
5. All bidirectional sync operations (initial restore, periodic sync, shutdown sync) transparently encrypt and decrypt without user action. <!-- @impl: entrypoint.sh::create_rclone_config --> <!-- @manual: Use the SSE-C case in session replacement storage acceptance to observe encrypted initial restore, periodic and shutdown transfers, and same-bucket restored digests without a prompt. -->
6. SSE-C object names, sizes and metadata are visible in the R2 dashboard, but their contents are unreadable without the key. <!-- @manual: Follow the R2 provider SSE-C metadata and read-protection procedure. -->
7. When no operator encryption key is configured, ordinary R2 operations proceed without SSE-C. <!-- @impl: src/lib/r2-sse.ts::getSseHeaders --> <!-- @test: src/__tests__/routes/storage-upload.test.ts (succeeds with valid key and content) --> <!-- @test: src/__tests__/lib/r2-migration.test.ts (REQ-SEC-005 AC7: HEAD and GET of a plain object work without a configured encryption key) -->

**Constraints:** [REQ-ENTERPRISE-018](storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface), [REQ-ENTERPRISE-301](storage.md#req-enterprise-301-container-regime-propagation-and-governed-sync-configuration), [CON-STOR-001](constraints.md#con-stor-001-r2-regime-migration-boundaries).

**Priority:** P0

**Dependencies:** [REQ-STOR-001](storage.md#req-stor-001-dedicated-per-user-r2-bucket)

**Verification:** Automated: [r2-sse](../../src/__tests__/lib/r2-sse.test.ts), [container-env](../../src/__tests__/container/container-env.test.ts), [entrypoint-governed-sync](../../host/__tests__/entrypoint-governed-sync.test.js), [storage-upload.test.ts](../../src/__tests__/routes/storage-upload.test.ts), [plain object read and HEAD](../../src/__tests__/lib/r2-migration.test.ts); Manual: [R2 provider SSE-C protection](../../documentation/lanes/storage-and-sync.md#r2-provider-sse-c-protection), [Same-bucket and SSE-C lifecycle acceptance](../../documentation/lanes/storage-and-sync.md#session-replacement-storage-acceptance)

**Status:** Implemented

---

### REQ-SEC-006: Transparent KV encryption migration

**Intent:** Enabling encryption on an existing deployment with plaintext KV data must be seamless, with no downtime and no data loss.

**Applies To:** User

**Acceptance Criteria:**

1. Encrypted values (identified by the version prefix) are decrypted transparently on read. <!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (getAndDecrypt / REQ-SEC-006 AC1 (v1: detection) / REQ-SEC-006 AC2 (plaintext legacy parse) / REQ-SEC-006 AC3 (fire-and-forget re-encrypt) / REQ-SEC-006 AC5 (write-back failure resilience)) -->
2. Legacy plaintext values without a version prefix are parsed directly. <!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (getAndDecrypt / REQ-SEC-006 AC1 (v1: detection) / REQ-SEC-006 AC2 (plaintext legacy parse) / REQ-SEC-006 AC3 (fire-and-forget re-encrypt) / REQ-SEC-006 AC5 (write-back failure resilience)) -->
3. Plaintext reads trigger a background re-encryption write-back, except for deploy credentials and GitHub Setup client secrets, which are encrypted on explicit write to prevent stale reads from overwriting replacements. <!-- @impl: src/lib/kv-crypto.ts::readCredentialValue --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (a legacy plaintext read cannot overwrite a newer encrypted deploy credential) --> <!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (getAndDecrypt / REQ-SEC-006 AC1 (v1: detection) / REQ-SEC-006 AC2 (plaintext legacy parse) / REQ-SEC-006 AC3 (fire-and-forget re-encrypt) / REQ-SEC-006 AC5 (write-back failure resilience)) --> <!-- @impl: src/lib/github-token.ts::getProviderFromKv --> <!-- @test: src/__tests__/routes/admin-configuration-preview.test.ts (REQ-SEC-006: GitHub Setup secret remains unchanged after %s) -->
4. An entry migrated on read is subsequently decrypted without another migration write-back. <!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (plaintext JSON + encryption key -> returns data AND re-encrypts (migration)) -->
5. If the re-encryption write-back fails (transient error, rate limit), the caller still receives correct data. <!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt --> <!-- @test: src/__tests__/security/kv-crypto-security.test.ts (REQ-SEC-006 AC5: write-back failure returns correct data to caller) -->
6. Two concurrent requests reading the same plaintext entry can both write encrypted copies safely (the result is equivalent regardless of which write wins). <!-- @impl: src/lib/kv-crypto.ts::getAndDecrypt --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (kv-crypto / REQ-SEC-004 (credential encryption-at-rest cryptographic contract) / REQ-SEC-006 (transparent KV encryption migration)) --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (REQ-SEC-006: concurrent legacy reads preserve the original data in readable ciphertext) -->
7. Direct credential writes always store encrypted data without going through a migration path. <!-- @impl: src/lib/kv-crypto.ts::encryptAndStore --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (kv-crypto / REQ-SEC-004 (credential encryption-at-rest cryptographic contract) / REQ-SEC-006 (transparent KV encryption migration)) -->

**Constraints:**

- Eligible entries migrate on read; existing plaintext deploy credentials and GitHub Setup client secrets remain plaintext until explicitly rewritten with encryption enabled or removed.
- No downtime or manual intervention required.

**Priority:** P0

**Dependencies:** [REQ-SEC-004](#req-sec-004-credential-encryption-at-rest-cryptographic-contract)

**Verification:** Automated: [kv-crypto.test.ts](../../src/__tests__/lib/kv-crypto.test.ts), [kv-crypto-security.test.ts](../../src/__tests__/security/kv-crypto-security.test.ts), [cloudflare-token.test.ts](../../src/__tests__/lib/cloudflare-token.test.ts)

**Status:** Implemented

---

### REQ-SEC-007: Rate-limiting infrastructure

**Intent:** The general rate-limit infrastructure (factory, key derivation, KV-with-in-memory-fallback storage, 429 response shape, advisory headers) underpins every per-endpoint policy in the system.

**Applies To:** User

**Acceptance Criteria:**

1. Rate limiting is keyed by authenticated user identity, with client IP as fallback for unauthenticated requests. <!-- @impl: src/middleware/rate-limit.ts::createRateLimiter --> <!-- @test: src/__tests__/middleware/rate-limit.test.ts (createRateLimiter / REQ-SEC-007 AC1 (factory keyed by bucketName with CF-Connecting-IP fallback) / REQ-SEC-007 AC2 (KV primary + in-memory fallback with TTL) / REQ-SEC-007 AC3 (429 with RATE_LIMIT_ERROR) / REQ-SEC-007 AC4 (X-RateLimit headers) / REQ-SEC-019 AC5 (STRESS_TEST_MODE bypass)) --> <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (CON-SEC-004 / REQ-SEC-007 AC1/3/4: unwrapped %s shares the authenticated mutation bound) -->
2. Primary storage is persistent storage with automatic TTL expiry; the fallback is per-isolate in-memory with periodic cleanup. <!-- @test: src/__tests__/middleware/rate-limit-fallback.test.ts (REQ-SEC-007 AC2: fallback denies until the exact window boundary and then resets admission) --> <!-- @impl: src/lib/rate-limit-core.ts::checkRateLimit --> <!-- @test: src/__tests__/middleware/rate-limit-fallback.test.ts (rate-limit fallback on KV failure / REQ-SEC-007 AC2 (KV primary, in-memory fallback with periodic cleanup) / REQ-SEC-019 AC4 (general resource-protection endpoints fail open)) -->
3. The shared HTTP limiter returns 429 with a stable error code and retry-time message. Terminal-upgrade throttling returns an empty 429 response with Retry-After. <!-- @impl: src/lib/rate-limit-core.ts::checkRateLimit --> <!-- @impl: src/middleware/rate-limit.ts::createRateLimiter --> <!-- @impl: src/lib/error-types.ts::RateLimitError --> <!-- @test: src/__tests__/security/rate-limit-security.test.ts (REQ-SEC-007 AC3: 429 response body contains RATE_LIMIT_ERROR code) --> <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (CON-SEC-004 / REQ-SEC-007 AC1/3/4: unwrapped %s shares the authenticated mutation bound) -->
4. Shared HTTP limiter responses include the standard rate-limit advisory headers. Terminal-upgrade throttling supplies only Retry-After among those advisory headers. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: src/middleware/rate-limit.ts::createRateLimiter --> <!-- @test: src/__tests__/middleware/rate-limit.test.ts (createRateLimiter / REQ-SEC-007 AC1 (factory keyed by bucketName with CF-Connecting-IP fallback) / REQ-SEC-007 AC2 (KV primary + in-memory fallback with TTL) / REQ-SEC-007 AC3 (429 with RATE_LIMIT_ERROR) / REQ-SEC-007 AC4 (X-RateLimit headers) / REQ-SEC-019 AC5 (STRESS_TEST_MODE bypass)) --> <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (CON-SEC-004 / REQ-SEC-007 AC1/3/4: unwrapped %s shares the authenticated mutation bound) -->

**Constraints:**

- Per-endpoint policy + fail-closed/fail-open semantics + stress-test bypass live in [REQ-SEC-019](#req-sec-019-per-endpoint-rate-limit-policy); WS-upgrade pre-rate-limit short-circuits live in [REQ-SEC-020](#req-sec-020-ws-upgrade-rate-limit-short-circuits).

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [deploy-keys.test.ts](../../src/__tests__/routes/deploy-keys.test.ts), [rate-limit-fallback.test.ts](../../src/__tests__/middleware/rate-limit-fallback.test.ts), [rate-limit.test.ts](../../src/__tests__/middleware/rate-limit.test.ts), [rate-limit-security.test.ts](../../src/__tests__/security/rate-limit-security.test.ts)

**Status:** Implemented

---

### REQ-SEC-008: Security headers on every response

**Intent:** Every HTTP response must include standard security headers to prevent common web attacks (clickjacking, MIME sniffing, mixed content, leaked referrer, fingerprintable server software).

**Applies To:** User

**Acceptance Criteria:**

1. `Strict-Transport-Security` (HSTS) is present on all responses, including redirects and OPTIONS preflight responses. <!-- @test: src/__tests__/security/security-headers.test.ts (REQ-SEC-008 AC1: HSTS survives $method $path with status $status) --> <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/security-headers.test.ts (REQ-SEC-008 AC1: Strict-Transport-Security is present on all responses) -->
2. `Content-Security-Policy` is set. <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/security-headers.test.ts (REQ-SEC-008 AC2: Content-Security-Policy is set) -->
3. `X-Content-Type-Options: nosniff` is set. <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/security-headers.test.ts (REQ-SEC-008: Security headers on every worker response) -->
4. Normal responses use `X-Frame-Options: DENY`; authenticated SilverBullet, Browser IDE, and Pi Chat proxy responses may use `SAMEORIGIN`. <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/early-return-security.test.ts (CF-001: security headers on pre-Hono early-return responses) -->
5. `Referrer-Policy: strict-origin-when-cross-origin` is set. <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/security-headers.test.ts (REQ-SEC-008: Security headers on every worker response) -->
6. Successful HTML asset responses at `/app` or under `/app/` allow the microphone only for the same origin; other responses subject to this policy deny it. Camera and geolocation remain denied. The policy does not authenticate the user or grant browser permission. <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/index.test.ts (permits the SPA Vault bootstrap frame, Gravatar probe, and same-origin microphone at %s) --> <!-- @test: src/__tests__/index.test.ts (keeps microphone denied outside successful app HTML responses at %s) -->
7. `X-Powered-By` is stripped from applicable early-return, Hono and static Assets responses without losing unrelated headers. <!-- @test: src/__tests__/security/early-return-security.test.ts (REQ-SEC-008 AC7: strips upstream disclosure on proxy and asset responses without losing other headers) --> <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/security-headers.test.ts (REQ-SEC-008 AC7: X-Powered-By header is absent) -->

**Constraints:**

- [REQ-SEC-025](#req-sec-025-pi-chat-response-restrictions) owns the Pi Chat proxy exception.
- Headers are applied in owning response paths; 101 upgrades retain the protocol no-op exception.
- The MCP OAuth callback retains `Referrer-Policy: no-referrer`.
- Preflight (OPTIONS) responses receive HSTS directly in the CORS middleware.
- Coverage of non-standard response paths (redirect responses, helper-emitted responses) lives in [REQ-SEC-021](#req-sec-021-hsts-coverage-on-redirect-response-paths).
- Proxied SilverBullet vault content uses `X-Frame-Options: SAMEORIGIN` and `Content-Security-Policy: frame-ancestors 'self'` to permit same-origin prewarm and block cross-site framing.
- Vault route-validation errors and `/api/vault/:sid/status` still carry the full default security header set.
- Successful Vault documents and worker scripts report only whether a report-only CSP header was present at Worker exit. This marker neither rewrites the policy nor echoes its contents. <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/security/early-return-security.test.ts (reports whether CSP report-only policy on %s reached the Worker boundary) -->

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [index.test.ts](../../src/__tests__/index.test.ts), [early-return-security.test.ts](../../src/__tests__/security/early-return-security.test.ts), [security-headers.test.ts](../../src/__tests__/security/security-headers.test.ts)

**Status:** Implemented

---

### REQ-SEC-025: Pi Chat response restrictions

**Intent:** Keep stock Pi response restrictions effective through the Codeflare proxy.

**Applies To:** User

**Acceptance Criteria:**

1. Proxied Pi Chat responses preserve all upstream content security policies, including on non-success responses. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/security/early-return-security.test.ts (Pi Chat retains upstream policies and enforces $frame on HTTP $status after Host normalization) -->
2. Successful Pi Chat responses permit framing only by the same origin and never override upstream denial. Conflicting upstream frame options deny framing. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @impl: src/index.ts::withSecurityHeaders --> <!-- @test: src/__tests__/security/early-return-security.test.ts (Pi Chat retains upstream policies and enforces $frame on HTTP $status after Host normalization) -->
3. Proxied non-success Pi Chat responses deny framing. <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/security/early-return-security.test.ts (Pi Chat retains upstream policies and enforces $frame on HTTP $status after Host normalization) -->
4. Worker-generated Pi Chat errors keep the default security headers. <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/security/early-return-security.test.ts (Pi Chat Worker-generated errors retain the standard deny policy) -->

**Constraints:** None.

**Priority:** P0

**Dependencies:** [REQ-SEC-008](#req-sec-008-security-headers-on-every-response)

**Verification:** Automated: [Worker response policy](../../src/__tests__/security/early-return-security.test.ts)

**Status:** Planned

---

### REQ-SEC-009: Input validation at system boundaries

**Intent:** All external input (user requests, API parameters, file paths) must be validated before processing to prevent injection, traversal, and corruption.

**Applies To:** User

**Acceptance Criteria:**

1. Request bodies are validated before handler logic executes. <!-- @test: src/__tests__/routes/setup.test.ts (REQ-SEC-009 AC1: invalid setup body %s returns JSON validation before provisioning) --> <!-- @impl: src/lib/request-helpers.ts::parseJsonBody --> <!-- @test: src/__tests__/lib/request-helpers.test.ts (returns the validated typed value when a schema is given and the body is valid) --> <!-- @test: src/__tests__/lib/request-helpers.test.ts (throws the validation error when a schema is given and the body is invalid) --> <!-- @test: src/__tests__/lib/request-helpers.test.ts (throws ValidationError on malformed JSON before schema validation runs) -->
2. Setup wizard inputs (domain, emails, origins) are validated with shape-specific patterns. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @manual -->
3. Session IDs are validated against the canonical format (8-24 lowercase alphanumeric characters) on every entry point. Invalid IDs are rejected with 400 before any session-side interaction. <!-- @impl: src/lib/constants.ts::SESSION_ID_PATTERN --> <!-- @test: src/__tests__/routes/terminal.test.ts (returns 400 errorResponse for invalid session ID format) -->
4. Malformed base64 inputs are rejected with 400 immediately. <!-- @manual -->
5. API routes enforce a 64 KiB body limit except storage uploads and the 88 KiB JSON envelope for the branding PUT. The decoded icon limit remains 64 KiB. <!-- @test: src/__tests__/index.test.ts (REQ-SEC-009: bound the branding envelope separately from other API routes) --> <!-- @test: src/__tests__/lib/brand-icon.test.ts (rejects noncanonical PNG data URLs, malformed base64 and oversized binaries) --> <!-- @impl: src/index.ts::bodyLimit --> <!-- @manual -->
6. Email addresses are normalized before any lookup, comparison, or derivation operation. <!-- @impl: src/lib/access.ts::getBucketName --> <!-- @test: src/__tests__/lib/access.test.ts (normalizes authenticated email before allowlist lookup) -->

**Constraints:**

- Validation errors return structured error responses with a stable validation error code and HTTP 400.
- Validation rules are enforced independently at each tier (Worker and UI).

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [body limits](../../src/__tests__/index.test.ts), [icon sizes](../../src/__tests__/lib/brand-icon.test.ts), [request-helpers.test.ts](../../src/__tests__/lib/request-helpers.test.ts), [terminal.test.ts](../../src/__tests__/routes/terminal.test.ts), [access.test.ts](../../src/__tests__/lib/access.test.ts), [setup.test.ts](../../src/__tests__/routes/setup.test.ts); Manual: [Boundary and storage policy acceptance](../../documentation/lanes/security.md#boundary-and-storage-policy-acceptance)

**Status:** Implemented

---

### REQ-SEC-010: Path traversal prevention on storage endpoints

**Intent:** Storage API endpoints must prevent directory traversal attacks that could access files outside the user's bucket scope.

**Applies To:** User

**Acceptance Criteria:**

1. Storage paths are URI-decoded before the parent-directory traversal check so encoded traversal sequences are caught. <!-- @impl: src/routes/storage/validation.ts::validateKey --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-010 AC1/AC2: URI-decoded traversal attacks are caught) -->
2. Decode once: reject encoded parent-directory segments (`..`), but use double-encoded `%252E%252E` as inert literal `%2E%2E` in the R2 key without re-decoding. <!-- @impl: src/routes/storage/validation.ts::validateKey --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-010 AC2: double-encoded %252E%252E decodes once to an inert literal, used verbatim and never re-decoded) -->
3. Malformed URI encoding is rejected with a validation error. <!-- @impl: src/routes/storage/validation.ts::validateKey --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-010 AC3: malformed URI encoding throws ValidationError) -->
4. The validator returns the decoded key. <!-- @impl: src/routes/storage/validation.ts::validateKey --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-010 AC4: validateKey returns decoded key for callers) -->
5. The browse endpoint validates the prefix parameter against parent-directory traversal. <!-- @impl: src/routes/storage/validation.ts::validateKey --> <!-- @test: src/__tests__/routes/storage-browse.test.ts (rejects prefix with path traversal (..) with 400) -->
6. Before signing or fetching, storage encodes raw URL segments, verifying the final parsed bucket and path. Literal percent escapes, Unicode and query/fragment characters remain object bytes; unrepresentable literal-dot segments are rejected before object I/O. <!-- @impl: src/lib/r2-client.ts::getR2Url --> <!-- @test: src/__tests__/lib/r2-client.test.ts (REQ-SEC-010: final signed URL identity) -->
7. Migration preserves exact object identity at fetch and copy, including legal leading slashes, literal percent escapes, Unicode and query/fragment bytes. It verifies the encoded bucket/path and rejects unrepresentable literal-dot segments before object I/O. <!-- @impl: src/lib/r2-migration.ts::objectUrl --> <!-- @test: src/__tests__/lib/r2-migration.test.ts (REQ-SEC-010: migration refuses literal dot normalization before object I/O) --> <!-- @test: src/__tests__/lib/r2-migration.test.ts (REQ-SEC-010: migration preserves leading slash and escaped object identity at fetch and copy) -->

**Constraints:**

- A protected-paths allowlist is supported but empty by default; all storage paths are accessible via the web storage API.

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [r2-client.test.ts](../../src/__tests__/lib/r2-client.test.ts), [r2-migration.test.ts](../../src/__tests__/lib/r2-migration.test.ts), [storage-browse.test.ts](../../src/__tests__/routes/storage-browse.test.ts), [storage-security.test.ts](../../src/__tests__/security/storage-security.test.ts)

**Status:** Implemented

---

### REQ-SEC-011: Container image scanned for CVEs before deploy

**Intent:** Every container image must be scanned for known vulnerabilities before being deployed to production.

**Applies To:** User

**Acceptance Criteria:**

1. Container images are scanned for HIGH and CRITICAL severity vulnerabilities in the reusable container-image workflow invoked by every deploy. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @impl: .github/workflows/deploy.yml::container --> <!-- @manual -->
2. Known vulnerability exceptions are tracked in a project-level allowlist. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (Trivy bounded exception gate) --> <!-- @manual -->
3. The deploy pipeline refuses image publication for unexcepted fixable HIGH/CRITICAL vulnerabilities, invalid bounded exceptions or runtimes below their required security floors. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyCodeServerRuntime --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (Trivy bounded exception gate) --> <!-- @manual -->
4. Scanning occurs after image build and before push to the container registry; a pushed image is therefore always scanned-green at push time. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @manual -->
5. Vulnerabilities with no available upstream fix are excluded from the deployment gate automatically. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (Trivy bounded exception gate) -->
6. Every unexpected-finding diagnostic includes Trivy's package path and package URL when the scanner supplies them. <!-- @impl: scripts/ci/validate-trivy-result.mjs::validateTrivyResult --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (reports every unexpected finding together) -->
7. A successful gate emits the scanner-provided package path and package URL for every accepted occurrence so reviewed identities can be audited and path-bound without weakening the exception. <!-- @impl: scripts/ci/validate-trivy-result.mjs::main --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (REQ-SEC-011 AC7: emits scanner path and PURL for every accepted fixture occurrence) --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (emits no accepted identities for an exception-free image) -->

**Notes:** Runtime package floors and exception-identity rules are documented in [Security](../../documentation/lanes/security.md#container-image-scanning-req-sec-011).

**Constraints:**

- Image scanning is part of the deploy pipeline, not a runtime check.
- The vulnerability-exception allowlist is reviewed periodically.
- Retire a tuple when its runtime dependency is patched; absence then passes, while recurrence is an unexpected finding. <!-- @test: host/__tests__/trivy-exception-gate.test.js (accepts a patched image without the retired npm brace finding) --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (rejects recurrence of the retired npm brace vulnerability) --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (accepts a patched image without the retired basic-ftp finding) --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (rejects recurrence of the retired basic-ftp finding with scanner identities) -->
- Identical-input deploys reuse the already-pushed (already-scanned) image without rescanning; the input-hash tag carries a weekly salt and reused images require a green scan within the past seven days.
- Retained images cannot be reused at or after their scan exception cutoff. <!-- @impl: scripts/ci/select-container-reuse.sh::validate-trivy-result.mjs --> <!-- @test: host/__tests__/trivy-exception-gate.test.js (refuses retained-image reuse at the scan exception deadline) --> <!-- @impl: .github/workflows/deploy.yml::Deploy to Cloudflare --> <!-- @test: host/__tests__/container-image-reuse-provenance.test.js (stops deploying a selected retained digest when a retry crosses the exception cutoff) -->

**Priority:** P1

**Dependencies:** [REQ-OPS-001](operations.md#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline)

**Verification:** Automated: [trivy-exception-gate.test.js](../../host/__tests__/trivy-exception-gate.test.js); Manual: [Image acceptance record inspection](../../documentation/lanes/ci-cd.md#image-acceptance-record-inspection)

**Status:** Implemented

---

### REQ-SEC-012: Container auth token per DO lifecycle

**Intent:** Each Durable Object lifecycle generates and retains a unique auth token for container communication, then clears it before the next lifecycle.

**Applies To:** User

**Acceptance Criteria:**

1. A unique auth token is generated per Durable Object lifecycle and injected into the container environment. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/container/index.test.ts (container DO class / REQ-SESSION-002 (one container per session)) -->
2. The token survives container hibernate/wake cycles within a single Durable Object lifecycle, so a rehydrated session still authenticates successfully without recreating the container. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/container/index.test.ts (container DO class / REQ-SESSION-002 (one container per session)) -->
3. On Durable Object destruction the persisted token is cleared so the next lifecycle starts with a fresh token. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SEC-012 AC3: destroy() clears persisted containerAuthToken so next session under same DO ID starts fresh) -->

**Constraints:**

- The token is unique per DO lifecycle, persisted across hibernate/wake cycles within that lifecycle.
- Token is never exposed to the client.

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [index.test.ts](../../src/__tests__/container/index.test.ts)

**Status:** Implemented

---

<a id="req-sec-022-terminal-server-bearer-authentication"></a>
### REQ-SEC-022: Container proxy bearer validation

**Intent:** Worker-to-container requests carry a lifecycle token that the terminal server validates before serving non-exempt paths.

**Applies To:** User

**Acceptance Criteria:**

1. Every Worker-to-container proxied request carries the stored lifecycle Bearer credential. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SEC-022 AC1: proxied non-internal request gets Authorization: Bearer <containerAuthToken> injected before super.fetch) --> <!-- @test: src/__tests__/container/index.test.ts (REQ-SEC-022 AC1: missing lifecycle credentials refuse protected forwarding (%s)) -->
2. The container's terminal server validates the bearer credential on every non-exempt HTTP path. <!-- @impl: host/src/auth-check.ts::checkContainerAuth --> <!-- @test: host/__tests__/server-auth-check.test.js (REQ-SEC-022 AC2: protected paths require a matching Bearer token) -->
3. Anonymous GET `/health` returns fixed `{ "status": "healthy" }` before protected reads. The legacy helper also exempts headerless non-GET health requests, which routing rejects as unsupported. Supplied invalid credentials are denied; rich health and activity require the lifecycle bearer. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: host/__tests__/server-auth-check.test.js (REQ-SEC-022: host inventory and heartbeat boundaries (RQ0044)) -->
4. The terminal server validates bearer credentials before non-exempt WebSocket upgrades. Legacy health/activity paths remain exempt before their unsupported upgrades are rejected. <!-- @impl: host/src/upgrade-dispatcher.ts::createUpgradeDispatcher --> <!-- @test: host/__tests__/browser-ide-upgrade.test.js (REQ-SEC-022 AC4: rejects a missing container bearer before opening a code-server socket) -->
5. Raw-port notification drains set the stored lifecycle token as an explicit Bearer header; a missing or wrong header is rejected before the body is parsed, and the drain path never joins the auth-exempt set. <!-- @impl: src/container/container-metrics.ts::drainAgentEvents --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @test: src/__tests__/container/container-metrics-drain.test.ts (POSTs the exact request with the stored lifecycle Bearer and bounded signal) --> <!-- @test: host/__tests__/request-router.test.js (returns 401 before parsing a headerless drain body) --> <!-- @manual: On a deployed live container, submit a headerless drain and confirm 401 occurs before body parsing, then confirm the DO-issued Bearer reaches the same route. -->

**Notes:** The remaining live-container qualification is documented in [Boundary and storage policy acceptance](../../documentation/lanes/security.md#boundary-and-storage-policy-acceptance).

**Constraints:**

- The token is unique per DO lifecycle, persisted across hibernate/wake cycles within that lifecycle.
- Token is never exposed to the client.
- Router policy narrows the legacy pure auth helper's exemption set; that helper alone does not define effective endpoint access.

**Priority:** P0

**Dependencies:** [REQ-SEC-012](#req-sec-012-container-auth-token-per-do-lifecycle)

**Verification:** Automated: [index.test.ts](../../src/__tests__/container/index.test.ts), [server-auth-check.test.js](../../host/__tests__/server-auth-check.test.js), [browser-ide-upgrade.test.js](../../host/__tests__/browser-ide-upgrade.test.js), [container-metrics-drain.test.ts](../../src/__tests__/container/container-metrics-drain.test.ts), [request-router.test.js](../../host/__tests__/request-router.test.js); Manual: [Boundary and storage policy acceptance](../../documentation/lanes/security.md#boundary-and-storage-policy-acceptance)

**Status:** Implemented

---

### REQ-SEC-023: Agent notification capability boundaries

**Intent:** Notification routes isolate each user's Push capabilities and expose no private sender or subscription material.

**Applies To:** User

**Acceptance Criteria:**

1. Notification enrollment and removal require authenticated user context. <!-- @impl: src/routes/notifications.ts::app --> <!-- @test: src/__tests__/routes/notifications.test.ts (REQ-TERM-025 AC1-AC6 / REQ-SEC-023 AC1-AC4/AC7: notification routes) -->
2. One user cannot read or change another user's device capabilities. <!-- @impl: src/routes/notifications.ts::app --> <!-- @impl: src/lib/kv-keys.ts::getPushSubKey --> <!-- @test: src/__tests__/routes/notifications.test.ts (REQ-TERM-025 AC1-AC6 / REQ-SEC-023 AC1-AC4/AC7: notification routes) --> <!-- @manual -->
3. Malformed, oversized, insecure, or unsupported subscriptions are rejected before they can be stored or used for delivery. <!-- @impl: src/routes/notifications.ts::parsePushSubscription --> <!-- @test: src/__tests__/routes/notifications.test.ts (rejects unknown providers, insecure endpoints, malformed keys, extra fields, and oversized bodies) --> <!-- @test: src/__tests__/routes/notifications.test.ts (REQ-SEC-023: accepts exactly 4096 body bytes and rejects excess UTF-8 bytes without changing subscriptions) -->
4. Application logs, analytics, responses, and route errors never contain Push endpoints or encryption keys. <!-- @impl: src/routes/notifications.ts::app --> <!-- @test: src/__tests__/routes/notifications.test.ts (does not log or return endpoint and key capability material on validation failure) -->
5. User deletion removes all notification enrollments owned by that user. <!-- @impl: src/lib/user-cleanup.ts::deleteUserKvEntries --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AUTH-018 AC3: follows paginated push-subscription cursors until complete) -->
6. The VAPID private key exists only as a deployment secret. <!-- @impl: src/types.ts::Env --> <!-- @impl: .github/workflows/deploy.yml::deploy --> <!-- @test: host/__tests__/deploy-requires-tests.test.js (sources every VAPID field from Actions secret context so step metadata stays masked) --> <!-- @manual -->
7. The authenticated notification config route returns only the public key when all sender fields exist, and reports unavailable without exposing secret state when any field is absent. <!-- @impl: src/routes/notifications.ts::app --> <!-- @test: src/__tests__/routes/notifications.test.ts (returns only the public VAPID key from authenticated config) --> <!-- @test: src/__tests__/routes/notifications.test.ts (reports config unavailable when the %s is absent) --> <!-- @manual -->

**Constraints:**

- The container receives no Worker, user, or Push subscription credential.
- Sender secrets and subscription capabilities never enter response or log data.

**Priority:** P0

**Dependencies:** [REQ-SEC-022](#req-sec-022-terminal-server-bearer-authentication), [REQ-AUTH-026](authentication.md#req-auth-026-admin-user-offboarding)

**Verification:** Automated: [deploy-requires-tests.test.js](../../host/__tests__/deploy-requires-tests.test.js), [user-cleanup.test.ts](../../src/__tests__/lib/user-cleanup.test.ts), [notifications.test.ts](../../src/__tests__/routes/notifications.test.ts); Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

### REQ-SEC-024: Agent notification delivery trust boundaries

**Intent:** Drained events, sender dependency, payloads, and fan-out remain fixed, bounded, and derived from trusted Codeflare records.

**Applies To:** User

**Acceptance Criteria:**

1. The DO rejects invalid or display-shaped drain fields and enriches valid events only from its session ID and owner-scoped D1 session record. <!-- @impl: src/container/container-metrics.ts::validateAgentEvents --> <!-- @impl: src/container/container-metrics.ts::loadTrustedTickSession --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-SEC-024 AC1 / D3: rejects $eventId independently without delivery, ACK or payload logging) --> <!-- @test: src/__tests__/container-metrics.test.ts (D3: rejects an over-cap response instead of delivering a truncated attacker-controlled batch) -->
2. Provider-accepted and expired-subscription outcomes are terminal. <!-- @test: src/__tests__/lib/push-sender.test.ts (REQ-SEC-024 AC2: a provider 404 removes the subscription and acknowledges the event even without an expired flag) --> <!-- @impl: src/lib/push-sender.ts::sendAgentEventPushes --> <!-- @test: src/__tests__/lib/push-sender.test.ts (deletes 404/410 subscriptions and treats that terminal outcome as processed) -->
3. The sender wrapper never logs library errors containing capability material. <!-- @impl: src/lib/push-sender.ts::sendAgentEventPushes --> <!-- @test: src/__tests__/lib/push-sender.test.ts (retains transient failures for re-offer and never deletes their subscription) -->
4. Queue, drain, subscription, payload, and fan-out bounds confine fixed notifications to the originating user. <!-- @impl: host/src/agent-events.ts::AGENT_EVENT_LIMITS --> <!-- @impl: src/lib/push-sender.ts::sendAgentEventPushes --> <!-- @test: host/__tests__/agent-events.test.js (REQ-TERM-028 AC1-AC4 / H4 and queue lifecycle bounds) --> <!-- @test: src/__tests__/lib/push-sender.test.ts (bounds events, subscriptions, and total fan-out) --> <!-- @manual -->
5. Transient or timed-out provider outcomes remain eligible for bounded retry. <!-- @impl: src/lib/push-sender.ts::sendAgentEventPushes --> <!-- @test: src/__tests__/lib/push-sender.test.ts (retains transient failures for re-offer and never deletes their subscription) --> <!-- @test: src/__tests__/lib/push-sender.test.ts (aborts a provider request that never settles and retains the event for re-offer) -->

**Constraints:**

- The host queue remains authoritative until ACK; DO pending-ACK state is instance-local.
- Terminal OSC is configuration provenance, not cryptographic provenance.
- Push delivery uses standard WebCrypto and outbound HTTPS fetch only.
- [REQ-TERM-027](terminal.md#req-term-027-service-worker-notification-display-and-navigation) owns payload validation and canonical same-origin click navigation.
- The sender dependency remains exact-pinned to integrity-backed `edgepush@0.1.1`. <!-- @impl: package-lock.json::node_modules/edgepush --> <!-- @test: host/__tests__/dockerfile-dependency-integrity.test.js (REQ-SEC-024 dependency constraint: edgepush is exact-pinned with committed integrity) -->

**Priority:** P0

**Dependencies:** [REQ-SEC-022](#req-sec-022-terminal-server-bearer-authentication), [REQ-SEC-023](#req-sec-023-agent-notification-capability-boundaries)

**Verification:** Automated: [agent-events.test.js](../../host/__tests__/agent-events.test.js), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [push-sender.test.ts](../../src/__tests__/lib/push-sender.test.ts), [dockerfile-dependency-integrity.test.js](../../host/__tests__/dockerfile-dependency-integrity.test.js); Manual: [Notification device and deployment acceptance](../../documentation/lanes/security.md#notification-device-and-deployment-acceptance)

**Status:** Implemented

---

### REQ-SEC-013: Content-Disposition hardening on downloads

**Intent:** File download responses must prevent header injection attacks via sanitized filenames.

**Applies To:** User

**Acceptance Criteria:**

1. Attachment and permitted inline responses apply the same Content-Disposition sanitization without changing the fetched object key. <!-- @impl: src/routes/storage/download.ts::buildContentDisposition --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-013: Content-Disposition is built safely) --> <!-- @test: src/__tests__/routes/storage-download.test.ts (REQ-SEC-013: %s preserves Unicode object identity and emits no HTTP controls) -->
2. The legacy filename fallback replaces quotes/backslashes and percent-encodes non-Latin-1 characters; RFC 5987 `filename*` retains the full sanitized Unicode name. <!-- @impl: src/routes/storage/download.ts::buildContentDisposition --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-013: Content-Disposition is built safely) -->
3. C0, DEL and C1 controls are replaced with underscores in suggested filenames; constructed headers contain no raw HTTP controls. <!-- @impl: src/routes/storage/download.ts::buildContentDisposition --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-013: Content-Disposition is built safely) --> <!-- @test: src/__tests__/security/storage-security.test.ts (REQ-SEC-013 AC3: removes HTTP controls without losing Unicode identity) -->

**Constraints:**

- Applies to all file download endpoints in storage routes.

**Priority:** P0

**Dependencies:** [REQ-SEC-009](#req-sec-009-input-validation-at-system-boundaries)

**Verification:** Automated: [storage-download.test.ts](../../src/__tests__/routes/storage-download.test.ts), [storage-security.test.ts](../../src/__tests__/security/storage-security.test.ts)

**Status:** Implemented

---

### REQ-SEC-014: SaaS service-token header not trusted in SaaS mode

**Intent:** The `cf-access-client-id` header must not be trusted as an authentication mechanism in SaaS mode where no CF Access edge validates it.

**Applies To:** User

**Acceptance Criteria:**

1. The CF Access client-id header is only trusted in non-SaaS deployments where a CF Access edge actually validates it. <!-- @impl: src/lib/access.ts::getUserFromRequest --> <!-- @test: src/__tests__/security/access-security.test.ts (REQ-SEC-014 AC1: cf-access-client-id IS trusted in non-SaaS mode (baseline)) --> <!-- @manual -->
2. In SaaS mode the header is attacker-controlled and is ignored. <!-- @impl: src/lib/onboarding.ts::isSaasModeActive --> <!-- @test: src/__tests__/security/access-security.test.ts (REQ-SEC-014 AC2: cf-access-client-id is ignored when SAAS_MODE=active (attacker-controlled)) -->

**Constraints:**

- This guard applies only to the CF Access client ID header; service-token validation is governed separately.
- Administrators own Access coverage and enabled deployment hostnames. This guard neither configures those choices nor certifies their live enforcement.

**Priority:** P0

**Dependencies:** [REQ-AUTH-001](authentication.md#req-auth-001-two-authentication-modes)

**Verification:** Automated: [access-security.test.ts](../../src/__tests__/security/access-security.test.ts); Manual: [Access service identity evidence](../../documentation/lanes/security.md#access-service-identity-evidence)

**Status:** Implemented

---

### REQ-SEC-015: Blocked user cannot self-upgrade subscription

**Intent:** Users with a blocked subscription tier must not be able to bypass the block by accessing subscription endpoints.

**Applies To:** User

**Acceptance Criteria:**

1. The subscribe endpoint rejects blocked users at handler entry. <!-- @impl: src/lib/subscription.ts::getEffectiveTier --> <!-- @test: src/__tests__/routes/auth-subscribe.test.ts (POST /auth/subscribe) -->
2. Effective session mode is clamped against billing tier before managed-release status, reconciliation, container start, and preference persistence. <!-- @impl: src/lib/session-mode.ts::resolveEffectiveSessionMode --> <!-- @test: src/__tests__/routes/session-ancillary-status.test.ts (reports upgrading when a downgraded SaaS user has advanced managed content applied) --> <!-- @test: src/__tests__/routes/storage-seed-managed.test.ts (reconciles and stamps the entitlement-clamped mode for a downgraded SaaS user) --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (blocks a downgraded SaaS user whose applied managed release still uses advanced mode) -->
3. A canceled user with a stale advanced-mode preference is downgraded to default mode because their effective tier no longer permits advanced. <!-- @impl: src/lib/session-mode.ts::clampSessionModeToTier --> <!-- @test: src/__tests__/lib/session-mode.test.ts (clampSessionModeToTier / REQ-SEC-015 (AC2 clamp at container start + AC3 canceled-user stale advanced => default)) --> <!-- @test: src/__tests__/routes/storage-seed-managed.test.ts (reconciles and stamps the entitlement-clamped mode for a downgraded SaaS user) -->
4. Both container start and preferences save resolve the effective tier from billing state, not from a stored or token-side tier value. <!-- @impl: src/lib/subscription.ts::getEffectiveTier --> <!-- @test: src/__tests__/routes/auth-subscribe.test.ts (POST /auth/subscribe) --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-SEC-015 AC4: saves advanced mode only for current active billing despite a legacy paid mode) --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (blocks a downgraded SaaS user whose applied managed release still uses advanced mode) -->

**Constraints:**

- Tier enforcement is in the Worker, not in the container.
- Effective tier resolution accounts for both subscription status and billing state.

**Priority:** P0

**Dependencies:** [REQ-SUB-012](subscription.md#req-sub-012-billing-status-enforcement-effective-tier)

**Verification:** Automated: [session-mode.test.ts](../../src/__tests__/lib/session-mode.test.ts), [auth-subscribe.test.ts](../../src/__tests__/routes/auth-subscribe.test.ts), [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts), [session-ancillary-status.test.ts](../../src/__tests__/routes/session-ancillary-status.test.ts), [storage-seed-managed.test.ts](../../src/__tests__/routes/storage-seed-managed.test.ts), [preferences.test.ts](../../src/__tests__/routes/preferences.test.ts)

**Status:** Implemented

---

### REQ-SEC-018: Credential encryption operational policy

**Intent:** The encryption-at-rest contract needs operational hardening at the API and observability layers: responses always mask secrets, missing-key configuration is loud enough to catch in production logs, and the plaintext-allowlist is explicit so future KV keys are categorised on purpose, not by accident.

**Applies To:** User

**Acceptance Criteria:**

1. API responses always return masked values (last 4 characters only); the plaintext value is never returned. <!-- @impl: src/lib/request-helpers.ts::maskSecret --> <!-- @test: src/__tests__/lib/request-helpers.test.ts (maskSecret / REQ-SEC-018 AC1 (API responses always return masked values)) --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (REQ-ENTERPRISE-009 AC7 / REQ-AGENT-010: flag-unset %s retains deploy credential write, masked read and delete) --> <!-- @test: src/__tests__/routes/llm-keys.test.ts (returns masked keys when keys exist) --> <!-- @test: src/__tests__/routes/llm-keys.test.ts (stores a new key and returns masked) -->
2. When no operator encryption key is configured, the first request to reach the encryption-key check in API middleware emits a CRITICAL warning once per isolate. <!-- @impl: src/index.ts::warnIfNoEncryptionKey --> <!-- @impl: src/lib/kv-crypto.ts::warnIfNoEncryptionKey --> <!-- @test: src/__tests__/lib/warn-if-no-encryption-key.test.ts (warnIfNoEncryptionKey / REQ-SEC-018 AC2 (CRITICAL log fires once per isolate when ENCRYPTION_KEY absent)) -->
3. Non-secret KV entries (preferences, user records, setup state, storage stats) remain plaintext. Session records follow the separate [D1 ownership contract](session-lifecycle.md#req-session-028-session-authority-has-no-kv-compatibility-path). <!-- @test: src/__tests__/lib/warn-if-no-encryption-key.test.ts (stores configured secret ciphertext bound to its KV name while unrelated preferences stay plaintext) --> <!-- @manual -->

**Constraints:**

- The plaintext allowlist is explicit; New KV namespaces are encrypted by default; adding to the plaintext allowlist requires a security-review sign-off.

**Priority:** P0

**Dependencies:** [REQ-SEC-004](#req-sec-004-credential-encryption-at-rest-cryptographic-contract)

**Verification:** Automated: [request-helpers.test.ts](../../src/__tests__/lib/request-helpers.test.ts), [warn-if-no-encryption-key.test.ts](../../src/__tests__/lib/warn-if-no-encryption-key.test.ts), [masked deploy-key responses](../../src/__tests__/routes/deploy-keys.test.ts), [masked model-key responses](../../src/__tests__/routes/llm-keys.test.ts); Manual: [Boundary and storage policy acceptance](../../documentation/lanes/security.md#boundary-and-storage-policy-acceptance)

**Status:** Implemented

---

<a id="req-sec-019-websocket-connection-rate-limiting"></a>
### REQ-SEC-019: Per-endpoint rate-limit policy

**Intent:** Specific endpoint families have specific limits (WebSocket, session caps), and security-critical endpoints fail closed while resource-protection endpoints fail open. Stress-test mode bypasses everything with a warning so load testing can saturate without changing code.

**Applies To:** User

**Acceptance Criteria:**

1. WebSocket connections are rate-limited at 30 per 60-second window per user. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (WebSocket rate limit enforced when STRESS_TEST_MODE is unset) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SEC-019: permits 30 upgrades, isolates users, resets at 60 seconds, and bypasses only the stress limiter) -->
2. Per-user concurrent-session limits are checked best effort: the default role-based values are 3 for standard users and 10 for stored admins, while simultaneous starts may exceed the observed limit because counting and admission are not atomic. <!-- @impl: src/lib/constants.ts::getMaxSessions --> <!-- @impl: src/routes/container/lifecycle-validation.ts::validateSessionAndCheckLimits --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (Session limits / REQ-SUB-013 (concurrent session caps from MAX_SESSIONS_USER/MAX_SESSIONS_ADMIN with env overrides) / REQ-SEC-019 AC2 (per-user concurrent session caps)) --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-SESSION-007 AC6 / REQ-SUB-013 AC5: simultaneous starts can exceed the best-effort limit) -->
3. Security-critical endpoints (request-access, Turnstile verification) use fail-closed rate limiting: on persistent-storage failure the request is denied with a 429 rate-limit error (`RATE_LIMIT_ERROR`) instead of being allowed through. <!-- @impl: src/lib/rate-limit-core.ts::checkRateLimit --> <!-- @test: src/__tests__/middleware/rate-limit-fallback.test.ts (checkRateLimit failClosed semantics / REQ-SEC-019 AC3 (security-critical endpoints fail closed when KV is unavailable instead of fail-open)) -->
4. General resource-protection endpoints use fail-open rate limiting (per [AD6](../../documentation/decisions/README.md#ad6-kv-read-modify-write-races-and-collectmetrics-atomicity)). <!-- @impl: src/lib/rate-limit-core.ts::checkRateLimit --> <!-- @test: src/__tests__/middleware/rate-limit-fallback.test.ts (rate-limit fallback on KV failure / REQ-SEC-007 AC2 (KV primary, in-memory fallback with periodic cleanup) / REQ-SEC-019 AC4 (general resource-protection endpoints fail open)) -->
5. In stress-test deployment mode, HTTP and WebSocket rate limits are bypassed. [REQ-OPS-164](operations.md#req-ops-164-integration-stress-mode-runtime-boundary) AC2 owns the shared warning. <!-- @impl: src/middleware/rate-limit.ts::createRateLimiter --> <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/middleware/rate-limit.test.ts (createRateLimiter / REQ-SEC-007 AC1 (factory keyed by bucketName with CF-Connecting-IP fallback) / REQ-SEC-007 AC2 (KV primary + in-memory fallback with TTL) / REQ-SEC-007 AC3 (429 with RATE_LIMIT_ERROR) / REQ-SEC-007 AC4 (X-RateLimit headers) / REQ-SEC-019 AC5 (STRESS_TEST_MODE bypass)) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SEC-019: permits 30 upgrades, isolates users, resets at 60 seconds, and bypasses only the stress limiter) -->

6. Manual starter-documentation and agent-config recreation use the storage-seed rate limit of three requests per 60 seconds per owner. <!-- @impl: src/routes/storage/seed.ts::storageSeedRateLimiter = maxRequests: 3 --> <!-- @impl: src/routes/storage/seed.ts::app --> <!-- @test: src/__tests__/routes/storage-seed-rate-limit.test.ts (REQ-AGENT-032 AC2: storage-seed rate limiter (3/min)) --> <!-- @test: src/__tests__/routes/rate-limits.test.ts (POST /seed/getting-started - storage-seed (3/min)) -->

**Constraints:**

- Stress-test mode must not be active in SaaS deployments; the combination returns 503 to all requests. <!-- @impl: src/index.ts::requestRouter --> <!-- @test: src/__tests__/index.test.ts (REQ-SEC-019 / REQ-OPS-164 AC3: returns secured 503 for $surface with $mode SaaS and active stress) -->
- The session limit is a resource-protection check, not an atomic security boundary; [REQ-SESSION-007](session-lifecycle.md#req-session-007-running-session-count-limited-per-tier) owns its semantics.

**Priority:** P0

**Dependencies:** [REQ-SEC-007](#req-sec-007-rate-limiting-infrastructure)

**Verification:** Automated: [WebSocket rate limit](../../src/__tests__/routes/terminal-ws.test.ts), [session admission](../../src/__tests__/routes/container-lifecycle.test.ts), [failure policy](../../src/__tests__/middleware/rate-limit-fallback.test.ts), [stress bypass](../../src/__tests__/middleware/rate-limit.test.ts), [storage-seed rate limit](../../src/__tests__/routes/storage-seed-rate-limit.test.ts), [endpoint limits](../../src/__tests__/routes/rate-limits.test.ts)

**Status:** Implemented

---

### REQ-SEC-020: WS-upgrade rate-limit short-circuits

**Intent:** WebSocket reconnect storms during container hibernation or warm-up must not exhaust the user's 30/60s WS budget. Owner-scoped D1 lifecycle alone confirms a stop; Container SDK state and current readiness gate retryable transport before rate limiting. The container forward is time-bounded so a hung or unreachable container fails fast instead of leaving the client connecting for tens of seconds.

**Applies To:** User

**Acceptance Criteria:**

1. A verified surviving workload after coordinator reconstruction forwards through no-start despite a transient SDK stopped flag, following authenticated owner-scoped D1 authorization. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC4: a surviving runtime with stale SDK stopped state forwards health and authenticated terminal without starting) -->
2. Owner-scoped D1 `stopping` or `stopped` produces definitive 4503 before any SDK probe, container forward, or WS rate-limit use, even if the SDK would report healthy. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC3 / REQ-SEC-020 AC2: D1 %s closes 4503 without probing a healthy SDK container) -->
3. A running or healthy container whose terminal service is not ready returns retryable close code 1013 before rate limiting and forwarding. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (returns 1013 close without burning rate-limit when /health reports terminalServiceReady=false) -->
4. A failed no-start health verification returns retryable 1013 without forwarding the WebSocket or consuming its rate-limit budget. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: src/lib/container-helpers.ts::safeCheckContainerHealth --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (returns retryable 1013 without rate-limit use when the existing runtime is unavailable) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (REQ-SESSION-012 AC2 / REQ-SEC-020 AC4: D1 %s remains retryable despite transient SDK stop) --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (returns retryable 1013 without forwarding or rate-limit use when /health fails) -->
5. A healthy container's WebSocket forward answers or fails within ten seconds. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: src/lib/constants.ts::CONTAINER_WS_FORWARD_TIMEOUT_MS --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (fast-fails with a 101 close (not an indefinite hang) when the container WS forward never answers) -->
6. Terminal-ID authorization runs only after authentication and persisted session lookup: classic permits IDs `1` through `6`, Herdr permits only `1`, and missing/invalid mode resolves classic. <!-- @impl: src/routes/terminal.ts::isTerminalIdAllowed --> <!-- @test: src/__tests__/routes/terminal-route-validate.test.ts (mode-aware terminal authorization) -->
7. A D1 read failure cannot invent a definitive stopped close. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @test: src/__tests__/routes/terminal-ws.test.ts (D1 read outage does not invent an authoritative stopped close) -->

**Constraints:**

- Authenticate and check owner-scoped D1 before the no-start probe, verify survival before rate limiting, and bound the forward.
- Reading persisted Container SDK state must not start or wake the container; SDK state alone cannot veto verified survival or authorize a definitive stop.

**Priority:** P0

**Dependencies:** [REQ-SEC-007](#req-sec-007-rate-limiting-infrastructure), [REQ-SEC-019](#req-sec-019-per-endpoint-rate-limit-policy)

**Verification:** Automated: [terminal-route-validate.test.ts](../../src/__tests__/routes/terminal-route-validate.test.ts), [terminal-ws.test.ts](../../src/__tests__/routes/terminal-ws.test.ts)

**Status:** Implemented

---

### REQ-SEC-021: HSTS coverage on redirect response paths

**Intent:** The HSTS coverage in [REQ-SEC-008](#req-sec-008-security-headers-on-every-response) AC1 must extend to every direct or middleware redirect path.

**Applies To:** User

**Acceptance Criteria:**

1. All redirect responses carry the full security header set, including HSTS. <!-- @impl: src/index.ts::redirectWithHeaders --> <!-- @test: src/__tests__/redirect-with-headers.test.ts (redirectWithHeaders) -->

**Constraints:**

- All redirect responses must carry the full security header set.

**Priority:** P0

**Dependencies:** [REQ-SEC-008](#req-sec-008-security-headers-on-every-response)

**Verification:** Automated: [redirect-with-headers.test.ts](../../src/__tests__/redirect-with-headers.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-009: Enterprise Backend Route Hardening

**Intent:** Enterprise prevents direct use of hidden self-service subscription and access routes while retaining session preference updates. Admin routes follow [REQ-ENTERPRISE-308](#req-enterprise-308-enterprise-administration-route-boundary); payment routes follow [REQ-ENTERPRISE-307](#req-enterprise-307-enterprise-stripe-route-boundary).

**Applies To:** User

**Acceptance Criteria:**

1. In Enterprise, self-serve subscription and access requests return 403 before their route-specific limiters and send no email. <!-- @impl: src/routes/auth.ts::default --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (REQ-ENTERPRISE-009 AC3: self-serve auth routes 403 with no email) --> <!-- @test: src/__tests__/routes/auth-subscribe.test.ts (DEEP-22-005: enterprise subscribe guard remains 403 after the SaaS limiter budget) --> <!-- @test: src/__tests__/routes/auth-subscribe.test.ts (DEEP-22-005: enterprise request-access guard runs before its fail-closed limiter) -->
2. Enterprise users can select Pro in preferences without the SaaS advanced-mode entitlement check. <!-- @impl: src/routes/preferences.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (accepts a sessionMode change from a non-Pro user without a 403/400) -->
3. Enterprise forces effective session mode to Pro regardless of the saved preference. <!-- @impl: src/lib/session-mode.ts::resolveSessionMode --> <!-- @test: src/__tests__/routes/preferences-enterprise.test.ts (AC2 (REQ-ENTERPRISE-001): PATCH response reports advanced under enterprise while persisting the raw preference) -->
4. With the Enterprise binding unset, eligible subscription requests retain ordinary authorization, validation, signup, and email. <!-- @impl: src/routes/auth.ts::app --> <!-- @test: src/__tests__/routes/auth-subscribe.test.ts (DEEP-22-005: SaaS subscribe requests remain rate-limited) --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (POST /api/auth/subscribe to free tier succeeds and sends email) -->
5. With the Enterprise binding unset, preferences retain ordinary authorization, validation, and persistence of the requested eligible session mode. <!-- @impl: src/routes/preferences.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (PATCH /api/preferences persists sessionMode when the flag is unset) -->

**Constraints:**

- All guards consult the single `isEnterpriseMode(env)` resolver ([REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode) AC4); no route reads the raw binding.
- These guards are defense-in-depth behind the frontend suppression in [REQ-ENTERPRISE-008](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression); neither layer alone is sufficient.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-ENTERPRISE-002](subscription.md#req-enterprise-002-subscription-ui-hidden-and-subscribe-route-guarded), [REQ-ENTERPRISE-008](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression)

**Verification:** Automated: [auth-subscribe.test.ts](../../src/__tests__/routes/auth-subscribe.test.ts), [enterprise-route-hardening.test.ts](../../src/__tests__/routes/enterprise-route-hardening.test.ts), [preferences-enterprise.test.ts](../../src/__tests__/routes/preferences-enterprise.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-308: Enterprise administration route boundary

**Intent:** Enterprise disables direct user and tier administration through the application, including when a client calls hidden routes directly.

**Applies To:** Admin

**Acceptance Criteria:**

1. Enterprise user-management reads, replacements, deletions and partial updates return 403 without mutation; Cloudflare Access owns user administration. <!-- @impl: src/routes/users.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (REQ-ENTERPRISE-009 AC1: /api/users fails closed in enterprise mode) -->
2. Enterprise admin tier and subscription configuration routes return 403. <!-- @impl: src/routes/admin/tiers.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (REQ-ENTERPRISE-009 AC5: admin tier config routes 403 in enterprise mode) -->
3. Default, Onboarding and SaaS user-management routes retain ordinary authorization, validation and responses. <!-- @impl: src/routes/users.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (GET /api/users works for an admin (200, not 403)) -->
4. With the Enterprise binding unset, admin tier reads retain ordinary authorization, validation and JSON responses; SaaS retains Subscription Tiers behavior. <!-- @impl: src/routes/admin/tiers.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (GET /api/admin/tiers works for an admin (200, not 403)) -->

**Constraints:**

- Consult the shared Enterprise-mode resolver, not the raw binding.
- The guards supplement [REQ-ENTERPRISE-008](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression); neither layer alone suffices.
- Effective tier remains `unlimited` under [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode).

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-ENTERPRISE-008](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression)

**Verification:** Automated: [enterprise-route-hardening.test.ts](../../src/__tests__/routes/enterprise-route-hardening.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-307: Enterprise Stripe route boundary

**Intent:** Enterprise disables SaaS billing effects while preserving successful polling and webhook acknowledgement.

**Applies To:** User

**Acceptance Criteria:**

1. In Enterprise, checkout, portal, and subscription-switch actions return 403 before their route-specific limiters. <!-- @impl: src/routes/billing.ts::app --> <!-- @test: src/__tests__/routes/billing.test.ts (DEEP-22-004: enterprise billing guards precede action limiters) -->
2. In Enterprise, billing-status reads return an empty disabled state with 200 without contacting Stripe. <!-- @impl: src/routes/billing.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (GET /api/billing/status returns 200 all-null without contacting Stripe) -->
3. In Enterprise, the Stripe webhook acknowledges before the SaaS limiter without mutating any user's tier or billing state. With the Enterprise binding unset, unsigned webhooks remain rejected. <!-- @impl: src/routes/stripe-webhook.ts::app --> <!-- @test: src/__tests__/routes/stripe-webhook.test.ts (DEEP-22-006: enterprise webhook acknowledgement precedes limiter) --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (acks {received:true} without verifying the signature or mutating KV) --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (Stripe webhook without a signature 400s (no enterprise short-circuit)) -->
4. With the Enterprise binding unset, billing actions retain their ordinary authorization and Stripe configuration checks. <!-- @impl: src/routes/billing.ts::app --> <!-- @test: src/__tests__/routes/enterprise-route-hardening.test.ts (billing action routes reach normal logic, not the enterprise guard) -->

**Constraints:**

- Use the shared Enterprise-mode resolver; do not read the raw binding in the route.
- Billing-status polling remains successful for clients that still poll it.
- These guards supplement [Enterprise frontend suppression](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression); neither layer alone suffices.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-ENTERPRISE-002](subscription.md#req-enterprise-002-subscription-ui-hidden-and-subscribe-route-guarded), [REQ-ENTERPRISE-008](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression)

**Verification:** Automated: [billing.test.ts](../../src/__tests__/routes/billing.test.ts), [enterprise-route-hardening.test.ts](../../src/__tests__/routes/enterprise-route-hardening.test.ts), [stripe-webhook.test.ts](../../src/__tests__/routes/stripe-webhook.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-306: Enterprise direct deploy credential boundary

**Intent:** Enterprise permits managed credential connections, not direct deploy credential management.

**Applies To:** User

**Acceptance Criteria:**

1. Authenticated Enterprise `GET`, `PUT` and `DELETE` requests to `/api/deploy-keys` return 403 for all roles, including administrators, before route-specific parsing, credential reads, provider validation or mutations. The direct router neither discloses, substitutes nor clears credentials. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (REQ-ENTERPRISE-009 AC8: enterprise deploy credentials are disabled) -->
2. Both configured GitHub provider types remain supported through their managed connection flows. <!-- @impl: src/lib/github-token.ts::getGithubProvider --> <!-- @impl: src/routes/github-auth.ts::app --> <!-- @test: src/__tests__/lib/github-token.test.ts (enterprise resolves the GitHub App provider + credentials from KV by type) --> <!-- @test: src/__tests__/lib/github-token.test.ts (enterprise resolves the OAuth App provider from KV when type is oauth) -->

**Constraints:**

- The denial does not migrate, enumerate, revoke or invalidate previously stored credentials.
- Use the shared Enterprise-mode resolver; do not read the raw binding in the route.
- This guard remains a backstop to [Enterprise frontend surface suppression](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression); neither layer alone suffices.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-ENTERPRISE-008](setup.md#req-enterprise-008-enterprise-frontend-surface-suppression), [REQ-GITHUB-001](github.md#req-github-001-github-token-capture-and-storage)

**Verification:** Automated: [deploy-keys.test.ts](../../src/__tests__/routes/deploy-keys.test.ts), [github-token.test.ts](../../src/__tests__/lib/github-token.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-016: Strict Gateway Egress

**Intent:** Strict policy routes direct-internet HTTP/HTTPS through the customer's Cloudflare Gateway without altering the customer's policy. With strict policy off, transport and configuration retain their existing behavior.

**Applies To:** System

**Acceptance Criteria:**

1. Non-Enterprise deployments disable strict egress without reading policy. Enterprise deployments disable it only for successfully read absent or explicitly inactive policy; active, unreadable, unbound or invalid policy enables strict egress without throwing. <!-- @impl: src/lib/controller-egress.ts::hasStrictGatewayEgress --> <!-- @test: src/__tests__/lib/controller-egress.test.ts (REQ-ENTERPRISE-016: hasStrictGatewayEgress) -->
2. Strict egress attempts catch-all registration after all hostname-specific interceptors, including on Resume, before starting the container; ordinary registration errors can be logged without failing startup. Disabled and non-enterprise modes register no catch-all. <!-- @impl: src/container/container-interception.ts::resolveStrictEgress --> <!-- @impl: src/container/container-interception.ts::wireContainerInterception --> <!-- @test: src/__tests__/container/enterprise-llm.test.ts (enterprise LLM interception wiring (REQ-ENTERPRISE-011)) --> <!-- @test: src/__tests__/container/session-stop.test.ts (REQ-ENTERPRISE-016: Resume keeps dedicated handlers with strict catch-all failure %s) -->
3. Disabling strict egress does not change GitHub transport, session configuration, or other egress policies. <!-- @impl: src/lib/controller-egress.ts::hasStrictGatewayEgress --> <!-- @impl: src/container/container-interception.ts::wireContainerInterception --> <!-- @test: src/__tests__/container/enterprise-llm.test.ts (REQ-ENTERPRISE-016: does NOT wire the EgressController and omits strict from props when the toggle is OFF (byte-identical per-host path)) --> <!-- @test: src/__tests__/container/enterprise-llm.test.ts (REQ-ENTERPRISE-016: leaves enableInternet at the platform default (not false) when strict egress is OFF) --> <!-- @test: src/__tests__/container/enterprise-llm.test.ts (REQ-ENTERPRISE-016: leaves enableInternet at the platform default (not false) on a non-enterprise start) --> <!-- @test: src/__tests__/github-interceptor.test.ts (uses global fetch (not EGRESS) when strict is off, even with the binding present) -->
4. Strict startup disables the container's direct-internet access. <!-- @impl: src/container/index.ts::container --> <!-- @test: src/__tests__/container/enterprise-llm.test.ts (REQ-ENTERPRISE-016: forces enableInternet=false when strict egress is ON) -->

**Constraints:**

- Read deployment-wide policy directly from KV, never session configuration; [REQ-ENTERPRISE-310](setup.md#req-enterprise-310-configure-strict-gateway-egress) owns Setup writes and prefill.
- [Hermes uploads](memory.md#req-mem-042-retain-ten-recent-session-memory-stores) use their own write fence regardless of strict mode. <!-- @impl: src/container/container-interception.ts::wireContainerInterception --> <!-- @test: src/__tests__/container/session-stop.test.ts (REQ-MEM-042 AC6: a fresh Advanced launch writes through its configured R2 transport (strict %s)) -->
- Per-host LLM/GitHub precede the transparent catch-all; SDK denied/allowed-host precedence stays unchanged.
- Customer Gateway policies remain authoritative and unmodified.
- Own R2 and eligible own-account APIs bypass `EGRESS`; Browser namespace descendants require Gateway or refuse, but bare namespace roots are not excluded by the selector ([AD86](../../documentation/decisions/README.md#ad86-platform-native-cloudflare-primitives-bypass-strict-gateway-egress-only-direct-internet-egress-takes-cf1network)). <!-- @impl: src/lib/controller-egress.ts::isAccountScopedDestination -->
- Browser namespace exclusion grants no administrator authority.
- Unknown/other accounts use Gateway.
- LLM remains direct; GitHub/other external destinations require `EGRESS`.
- Commit Workers VPC `EGRESS` commented out; inject through `deploy.yml` only when `ENTERPRISE_MODE=active`; default/fork/test deployments remain unaffected; unavailable egress fails closed.
- Strict-mode platform egress permits only mediated HTTP/HTTPS on ports 80/443 and platform-controlled DNS.
- Strict-mode raw TCP/UDP internet egress is denied beyond container control.
- `EGRESS` carries HTTP, HTTPS and WebSockets; retain the fresh-socket bridge ([REQ-ENTERPRISE-023](#req-enterprise-023-strict-gateway-egress-controller-transport)).

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway), [REQ-ENTERPRISE-006](setup.md#req-enterprise-006-deploy-time-aig-secrets-and-enterprise_mode-var), [REQ-ENTERPRISE-012](setup.md#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-BROWSER-008](browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)

**Verification:** Automated: [controller-egress.test.ts](../../src/__tests__/lib/controller-egress.test.ts), [enterprise-llm.test.ts](../../src/__tests__/container/enterprise-llm.test.ts), [github-interceptor.test.ts](../../src/__tests__/github-interceptor.test.ts)

**Status:** Implemented

---

Task #114 excludes both Browser namespaces in the existing selector after [21 observed RED failures](https://github.com/nikolanovoselec/codeflare/actions/runs/40255590866). Task #155 changes only AC4's unreadable/invalid Enterprise policy resolution to strict; explicit OFF, absent-key defaults, valid policy behavior, and lifecycle ACs remain unchanged. Final exact-head GREEN and live Gateway evidence are pending.

---

### REQ-ENTERPRISE-023: Strict Gateway Egress Controller Transport

**Intent:** When Strict Gateway Egress is active, the catch-all egress controller transparently proxies direct-internet and Browser endpoint traffic through Gateway while preserving own R2 and unrelated own-account Cloudflare API direct paths.

**Applies To:** System

**Acceptance Criteria:**

1. Ordinary HTTP strict forwarding preserves caller credentials, strips hop headers and uses manual redirects, except scoped R2 signing, [MCP credentials](mcp.md#req-agent-229-worker-mediated-mcp-portal-transport) and [Access stamping](operators.md#req-operator-019-automatic-human-access-jwt-stamping). WebSocket forwarding takes an earlier path without the HTTP redirect/header normalization. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-ENTERPRISE-016 / AD86: EgressController account-scoped exemption (own account direct, all else Gateway) / REQ-ENTERPRISE-026) -->
2. Own-account R2 and eligible account APIs bypass Gateway. Browser Rendering/Run namespace descendants are excluded from that exemption, but their bare roots are not. Other-account traffic requires Gateway. <!-- @impl: src/lib/controller-egress.ts::isAccountScopedDestination --> <!-- @test: src/__tests__/lib/controller-egress.test.ts (REQ-ENTERPRISE-016 / AD86: isAccountScopedDestination (own account only)) --> <!-- @test: src/__tests__/lib/controller-egress.test.ts (own-account %s fallback uses Gateway or 503, never direct or administrator identity) --> <!-- @test: src/__tests__/egress-controller.test.ts (bridges own-account CDP through Gateway with a fresh client and bidirectional text/binary) -->
3. **WebSocket proxying (bridged).** WebSocket upgrades reaching the strict-egress catch-all are forwarded **transparently** through the account-scoped selector, then **bridged** through a fresh client/server pair that forwards messages, closure, and errors in both directions. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @impl: src/lib/controller-egress.ts::controllerFetch --> <!-- @test: src/__tests__/egress-controller.test.ts (REQ-ENTERPRISE-016: EgressController bridges WebSocket upgrades (catch-all fallback)) -->
4. **Container holds no real R2 key (strict only).** When strict is active, a non-secret placeholder R2 access key/secret is emitted into the container instead of the real key. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: src/lib/constants.ts::ENTERPRISE_R2_KEY_PLACEHOLDER --> <!-- @test: src/__tests__/container/container-env.test.ts (buildEnvVars (REQ-SESSION-016 AC3) / REQ-MEM-010 AC4 (USER_TIMEZONE feeds capture pipeline) / REQ-AGENT-031 (LLM API keys + agent-specific keys propagated to container env)) -->
5. Before any upstream send, the strict-egress controller rejects loopback, RFC 1918/private, link-local (including `169.254.169.254`), unspecified, and IPv4-mapped prohibited IPv6 targets with `403 EGRESS_TARGET_BLOCKED` and performs no fetch. Public IPv6 literals remain permitted. <!-- @impl: src/lib/controller-egress.ts::isDisallowedEgressHost --> <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/lib/controller-egress.test.ts (REQ-ENTERPRISE-016: isDisallowedEgressHost SSRF guard) -->
6. Unbound `EGRESS` returns `503 EGRESS_UNAVAILABLE` for Gateway-selected direct-internet, GitHub and Browser-descendant traffic, without direct or alternate-identity retry. Bare own-account namespace roots retain the selector exemption. <!-- @impl: src/lib/controller-egress.ts::controllerFetch --> <!-- @test: src/__tests__/lib/controller-egress.test.ts (REQ-ENTERPRISE-016: controllerFetch transport selection) --> <!-- @test: src/__tests__/egress-controller.test.ts (own-account Browser fallback upgrade=%s refuses missing Gateway without a direct send) --> <!-- @test: src/__tests__/egress-controller.test.ts (surfaces a non-101 Gateway CDP refusal unchanged without direct retry) -->

**Constraints:**

- Ordinary `EgressController` traffic remains transparent; configured MCP portals delegate credential handling exclusively to [REQ-AGENT-229](mcp.md#req-agent-229-worker-mediated-mcp-portal-transport).
- [REQ-OPERATOR-019](operators.md#req-operator-019-automatic-human-access-jwt-stamping) strips caller assertions and adds only current verified human authority to eligible HTTPS requests after network authorization, granting neither destination access nor new authority.
- Account-scoped selection follows AC2, including its bare Browser-root exemption; namespace recognition grants no administrator authentication.
- Namespace recognition never authorizes administrator authentication.
- Gateway refusals remain refusals, never a direct or alternate-identity retry.
- Own R2, unrelated own-account Cloudflare APIs and LLM routing remain independent of the binding.
- Gateway-selected transport fails closed when strict egress is active and the binding is unavailable; failure permits no direct retry.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-016](#req-enterprise-016-strict-gateway-egress), [REQ-ENTERPRISE-026](#req-enterprise-026-strict-r2-interception-preserves-user-bucket-authority), [REQ-BROWSER-008](browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)

**Verification:** Automated: [controller-egress.test.ts](../../src/__tests__/lib/controller-egress.test.ts), [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts)

**Status:** Implemented

---

Task #114 implementation candidate follows [21 observed RED failures](https://github.com/nikolanovoselec/codeflare/actions/runs/40255590866); final exact-head GREEN remains pending. Both Browser namespaces now use the existing Gateway selector; AC3 bridging, R2 signing/authority and transparent credentials remain unchanged, without claiming live compatibility or AV/DLP qualification.

---

### REQ-ENTERPRISE-026: Strict R2 Interception Preserves User-Bucket Authority

**Intent:** Strict egress re-signs own-account R2 traffic only for the session's bound bucket and only with that user's scoped credential, preserving the per-user storage boundary outside the root container.

**Applies To:** System

**Acceptance Criteria:**

1. Path-style and virtual-hosted own-account R2 requests are accepted only when they identify the session's exact bound bucket. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (accepts the bound bucket in virtual-hosted R2 form and signs with its scoped key) --> <!-- @test: src/__tests__/egress-controller.test.ts (re-signs the bound bucket with scoped credentials and trusted parent SSE-C while preserving streaming) -->
2. A request for another path-style or virtual-hosted bucket returns `403 EGRESS_R2_BUCKET_FORBIDDEN` before signing or forwarding. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (rejects another virtual-hosted bucket in the same account before signing or forwarding) --> <!-- @test: src/__tests__/egress-controller.test.ts (rejects another path-style bucket in the same account before signing or forwarding) -->
3. An accepted request is re-signed only with the session's bucket-scoped credential; the placeholder signature is discarded and deployment-wide R2 credentials are never used. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @impl: src/container/container-interception.ts::resolveStrictEgress --> <!-- @test: src/__tests__/egress-controller.test.ts (re-signs the bound bucket with scoped credentials and trusted parent SSE-C while preserving streaming) -->
4. Re-signing reuses the request’s existing streaming payload hash. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (re-signs the bound bucket with scoped credentials and trusted parent SSE-C while preserving streaming) -->
5. Missing scoped credentials return `503 EGRESS_R2_NOT_CONFIGURED` before any upstream send and never fall back to deployment-wide credentials. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (fails closed when scoped credentials are missing instead of falling back to deployment credentials) -->
6. Only authenticated, unranged HEAD or GET retries on the bound bucket can omit SSE-C for [exact session Markdown](memory.md#req-mem-041-session-isolated-hermes-markdown) or a [fixed master](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown). Verify emptiness before granting success; retain the same credentials and grant no write access. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (strict egress relays only verified zero-byte Hermes fallback reads) -->
7. When SSE-C applies, re-signing replaces caller-provided SSE-C headers with trusted parent-owned values. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (re-signs the bound bucket with scoped credentials and trusted parent SSE-C while preserving streaming) -->

**Constraints:**

- Credential installation and replacement follow [REQ-ENTERPRISE-311](#req-enterprise-311-strict-r2-credential-replacement).
- Scoped credentials and the bound bucket remain Worker-side interceptor props; the strict container receives placeholders only.
- Governed Mode controls SSE-C behavior, not R2 signer authority.

**Priority:** P0

**Dependencies:** [REQ-ENTERPRISE-016](#req-enterprise-016-strict-gateway-egress), [REQ-SEC-003](security.md#req-sec-003-per-user-r2-tokens-scoped-to-user-bucket), [REQ-ENTERPRISE-311](#req-enterprise-311-strict-r2-credential-replacement)

**Verification:** Automated: [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-311: Strict R2 credential replacement

**Intent:** Strict interception moves to a validated replacement pair only after its installation succeeds.

**Applies To:** System

**Acceptance Criteria:**

1. A validated complete replacement pair becomes the authority for subsequent intercepted requests, including after a Durable Object wake or in an already-wired warm container. <!-- @impl: src/container/container-router.ts::handleSetBucketName --> <!-- @impl: src/container/container-interception.ts::refreshStrictEgressInterception --> <!-- @test: src/__tests__/container/container-router.test.ts (restores scoped R2 credentials from the validated restart payload after a Durable Object wake) --> <!-- @test: src/__tests__/container/container-router.test.ts (REQ-ENTERPRISE-026: refreshes warm strict interception with a changed scoped pair) -->
2. For a live container, the in-memory pair changes only after a complete validated replacement is installed as the warm catch-all; otherwise the prior pair remains unchanged. For a stopped session, Resume stages the validated pair in memory for fresh startup wiring. <!-- @impl: src/container/container-router.ts::handleSetBucketName --> <!-- @impl: src/container/container-interception.ts::refreshStrictEgressInterception --> <!-- @test: src/__tests__/container/container-router.test.ts (rejects invalid restart credentials without replacing the in-memory scoped pair) --> <!-- @test: src/__tests__/container/container-router.test.ts (rejects a partial restart credential pair without mutating prior credentials: %o) --> <!-- @test: src/__tests__/container/container-router.test.ts (REQ-ENTERPRISE-026: preserves the prior pair when warm catch-all replacement fails) --> <!-- @impl: src/container/index.ts::configureSessionStart --> <!-- @test: src/__tests__/container/session-stop.test.ts (REQ-ENTERPRISE-311/027: stopped Resume uses the replacement pair and protected R2 policy) -->

**Constraints:** Credential replacement grants no other bucket or deployment-wide authority under [REQ-ENTERPRISE-026](#req-enterprise-026-strict-r2-interception-preserves-user-bucket-authority).

**Priority:** P0

**Dependencies:** [REQ-ENTERPRISE-016](#req-enterprise-016-strict-gateway-egress), [REQ-SEC-003](#req-sec-003-per-user-r2-tokens-scoped-to-user-bucket)

**Verification:** Automated: [container-router.test.ts](../../src/__tests__/container/container-router.test.ts), [session-stop.test.ts](../../src/__tests__/container/session-stop.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-024: Strict Gateway Egress Host-Specific Interceptor Routing

**Intent:** Host-specific interceptors keep their credential-stamping responsibilities under Strict Gateway Egress: GitHub rides the Gateway, while Cloudflare AI Gateway remains a platform-native direct path.

**Applies To:** System

**Acceptance Criteria:**

1. With strict egress enabled, upstream GitHub traffic uses the configured Gateway; with it off, traffic goes direct. Credential injection, no-spoof scoping, manual redirects and response hygiene are unchanged. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-ENTERPRISE-016: strict gateway egress transport swap / REQ-ENTERPRISE-024) -->
2. Intercepted AI Gateway requests to `api.cloudflare.com` and `gateway.ai.cloudflare.com` go directly to the platform service, independent of the strict-egress setting and binding ([AD86](../../documentation/decisions/README.md#ad86-platform-native-cloudflare-primitives-bypass-strict-gateway-egress-only-direct-internet-egress-takes-cf1network)). <!-- @impl: src/llm-interceptor.ts::LlmInterceptor --> <!-- @test: src/__tests__/llm-interceptor.test.ts (REQ-ENTERPRISE-016 / AD86: AI Gateway is platform-native — always direct egress, never cf1:network) -->

**Constraints:**

- GitHub is external direct-internet egress and fails closed when strict egress is active without an `EGRESS` binding.
- AI Gateway remains platform-native Cloudflare control-plane egress and never depends on the `EGRESS` binding.

**Priority:** P2

**Dependencies:** [REQ-ENTERPRISE-016](#req-enterprise-016-strict-gateway-egress), [REQ-ENTERPRISE-023](#req-enterprise-023-strict-gateway-egress-controller-transport), [REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway)

**Verification:** Automated: [github-interceptor.test.ts](../../src/__tests__/github-interceptor.test.ts), [llm-interceptor.test.ts](../../src/__tests__/llm-interceptor.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-027: Managed-resource admission and transport

**Intent:** Enterprise sessions admit protected managed resources only from verified applied identity and transport that identity without moving authority into the container.

**Applies To:** Enterprise

**Acceptance Criteria:**

1. Admission validates applied release, sequence, mode, projection and policy against desired identity before bucket or container work, with valid extension/path digests and no stale mutable-path identity. Mismatches report managed-update-pending; only the documented verified mutable fallback is exempt. <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (blocks a desired and applied resource-policy mismatch before bucket work) -->
2. Protected start requires Enterprise Strict Gateway Egress and its binding, then requires fresh verification of exact user-bucket policy identity before container work. <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @impl: src/lib/managed-r2-policy.ts::readVerifiedManagedR2Policy --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (verifies protected bucket policy without cache and transports only its identity) --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (blocks corrupt protected policy before container work) -->
3. Authenticated lifecycle transport uses one normalized policy enum, one path digest, and the existing curation release digest. <!-- @impl: src/lib/container-config-schema.ts::SetBucketNameBodySchema --> <!-- @impl: src/routes/container/lifecycle-init.ts::buildSetBucketNameBody --> <!-- @test: src/__tests__/lib/container-config-schema.test.ts (accepts mutable only with a null managed path identity) -->
4. Invalid policy identity combinations do not cross the Worker-to-DO boundary. <!-- @impl: src/lib/container-config-schema.ts::SetBucketNameBodySchema --> <!-- @impl: src/container/container-router.ts::handleSetBucketName --> <!-- @test: src/__tests__/lib/container-config-schema.test.ts (requires the curation release and managed path digests for both protected modes) --> <!-- @test: src/__tests__/container/container-router.test.ts (REQ-ENTERPRISE-027: rejects injected policy digests when policy mode is omitted) -->
5. With a live container, a warm Durable Object refreshes strict interception before committing changed bucket, scoped credential, policy, release, or path-digest security state. Resume of a stopped session stages the validated state for fresh startup wiring. <!-- @impl: src/container/container-router.ts::handleSetBucketName --> <!-- @impl: src/container/container-interception.ts::refreshStrictEgressInterception --> <!-- @test: src/__tests__/container/container-router.test.ts (refreshes warm strict interception when only policy identity changes) --> <!-- @impl: src/container/index.ts::configureSessionStart --> <!-- @test: src/__tests__/container/session-stop.test.ts (REQ-ENTERPRISE-311/027: stopped Resume uses the replacement pair and protected R2 policy) -->
6. Explicit mutable identity clears stale protected state. <!-- @impl: src/container/container-env.ts::applyPrefsOnRestart --> <!-- @test: src/__tests__/container/container-env.test.ts (clears protected state and env on an explicit mutable warm reset) -->
7. The container receives only non-authoritative policy identity hints; policy bytes and scoped credentials remain Worker-side. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (emits protected identity without exposing Worker-held scoped credentials) -->

**Constraints:** Durable Objects do not persist policy bytes or make authorization decisions. The previously applied, verified mutable-release fallback follows [REQ-AGENT-162](agents.md#req-agent-162-session-start-managed-release-snapshot) AC2; unavailable desired state never authorizes protected-policy fallback.

**Priority:** P0

**Dependencies:** [REQ-ENTERPRISE-016](#req-enterprise-016-strict-gateway-egress), [REQ-STOR-030](storage.md#req-stor-030-managed-resource-policy-loading)

**Verification:** Automated: [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts), [container-router.test.ts](../../src/__tests__/container/container-router.test.ts), [container-config-schema.test.ts](../../src/__tests__/lib/container-config-schema.test.ts), [managed-r2-policy.test.ts](../../src/__tests__/lib/managed-r2-policy.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [session-stop.test.ts](../../src/__tests__/container/session-stop.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-028: Managed-resource request classification

**Intent:** The Worker classifies every own-bucket S3 mutation before scoped signing without changing ordinary reads or adjacent personal paths.

**Applies To:** Enterprise

**Acceptance Criteria:**

1. The classifier allows reads and listing for the bound user bucket. <!-- @impl: src/lib/managed-r2-policy.ts::classifyManagedR2Request --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (allows reads and listing while denying cross-bucket targets) -->
2. Exact-path and exclusive-root mutations are denied across path-style, virtual-host, multipart, tagging, metadata-replacement, and copy destinations. <!-- @impl: src/lib/managed-r2-policy.ts::classifyManagedR2Request --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (denies protected mutation %s %s) -->
3. Malformed, ambiguous, bucket-level, or noncanonical mutation targets fail closed without double decoding. <!-- @impl: src/lib/managed-r2-policy.ts::classifyManagedR2Request --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (decodes exactly once and rejects malformed, noncanonical, backslash, duplicate-control, and empty mutations) -->
4. Multi-delete accepts bounded, uncompressed XML with no namespace or the canonical S3 namespace and at most 1,000 keys. Its optional declaration parser is permissive and can admit malformed declarations. <!-- @impl: src/lib/managed-r2-policy.ts::classifyManagedR2Request --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (denies a whole mixed multi-delete and forwards exact ordinary bytes) --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (fails closed above the multi-delete byte and key-count bounds) --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (fails closed on malformed, compressed, or ambiguous multi-delete) -->
5. A protected or uncertain multi-delete key denies the whole request. <!-- @impl: src/lib/managed-r2-policy.ts::classifyManagedR2Request --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (denies a whole mixed multi-delete and forwards exact ordinary bytes) -->
6. Approved multi-delete bytes are forwarded unchanged. <!-- @impl: src/lib/managed-r2-policy.ts::classifyManagedR2Request --> <!-- @test: src/__tests__/lib/managed-r2-request.test.ts (denies a whole mixed multi-delete and forwards exact ordinary bytes) -->

**Constraints:** Classification runs before scoped signing and decodes keys exactly once.

**Priority:** P0

**Dependencies:** [REQ-STOR-028](storage.md#req-stor-028-canonical-managed-resource-persistence-policy), [REQ-STOR-032](storage.md#req-stor-032-exclusive-managed-resource-boundaries)

**Verification:** Automated: [managed-r2-request.test.ts](../../src/__tests__/lib/managed-r2-request.test.ts)

**Status:** Implemented

---

### REQ-ENTERPRISE-029: Managed-resource Egress enforcement

**Intent:** Egress applies verified policy with the exact scoped user credential and fails closed before forwarding protected mutations.

**Applies To:** Enterprise

**Acceptance Criteria:**

1. Egress derives policy location and identity only from Worker state. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (loads policy with scoped credentials and denies protected mutation before user forwarding) --> <!-- @test: src/__tests__/egress-controller.test.ts (rejects a mismatched policy despite forged caller identity before protected object access) -->
2. Policy reads use only the scoped user key. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (loads policy with scoped credentials and denies protected mutation before user forwarding) -->
3. Approved user requests use only the scoped user key. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (signs approved adjacent mutation only with the scoped user key) -->
4. Missing or mismatched policy returns S3 XML `503` without forwarding the mutation. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (returns S3 503 and never forwards mutation when policy loading fails) -->
5. Protected mutation returns S3 XML `403` before user forwarding. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (loads policy with scoped credentials and denies protected mutation before user forwarding) --> <!-- @test: src/__tests__/egress-controller.test.ts (managed protection still denies an operator-authorized write while an adjacent write succeeds) -->
6. Policy decisions log only operation, identity/hash prefixes, request ID, and reason. <!-- @impl: src/egress-controller.ts::EgressController --> <!-- @test: src/__tests__/egress-controller.test.ts (loads policy with scoped credentials and denies protected mutation before user forwarding) --> <!-- @test: src/__tests__/egress-controller.test.ts (signs approved adjacent mutation only with the scoped user key) --> <!-- @test: src/__tests__/egress-controller.test.ts (returns S3 503 and never forwards mutation when policy loading fails) -->

**Constraints:** Worker interception immediately before scoped signing is authoritative.

**Priority:** P0

**Dependencies:** [REQ-ENTERPRISE-016](#req-enterprise-016-strict-gateway-egress), [REQ-ENTERPRISE-026](#req-enterprise-026-strict-r2-interception-preserves-user-bucket-authority), [REQ-ENTERPRISE-027](#req-enterprise-027-managed-resource-admission-and-transport), [REQ-ENTERPRISE-028](#req-enterprise-028-managed-resource-request-classification), [REQ-STOR-030](storage.md#req-stor-030-managed-resource-policy-loading)

**Verification:** Automated: [egress-controller.test.ts](../../src/__tests__/egress-controller.test.ts)

**Status:** Implemented

---
