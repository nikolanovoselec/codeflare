# Configuration

Environment variables, secrets, CORS configuration, and API token permissions, organized by deployment mode.

**Audience:** Operators

**Owns:** public settings, defaults, configuration source, consumers, and security consequences. **Does not own:** request flows, credential-containment mechanics, migration state machines, or private non-default deployment values.

Codeflare runs in four deployment modes. **Default mode** is self-contained — a single-developer fork needs only the configuration in that section. **Onboarding**, **SaaS**, and **Enterprise** are additive layers that document only the extra configuration each requires on top of Default. The **Reference** section (user token scopes and tooling) applies to every mode.

---

## Contents

- [Configuration Sources and Precedence](#configuration-sources-and-precedence)
- [Default mode](#default-mode)
- [Onboarding mode](#onboarding-mode)
- [SaaS mode](#saas-mode)
- [Enterprise mode](#enterprise-mode)
- [Reference](#reference)
- [Routine Administration](#routine-administration)
- [Module-Level Caches](#module-level-caches)
- [Requirement and Source Map](#requirement-and-source-map)
- [Related Documentation](#related-documentation)

---

## Configuration Sources and Precedence

| Source | Scope | Change mechanism | Precedence / authority |
|---|---|---|---|
| Source defaults and `wrangler.toml` | Public baseline | Reviewed source change and deployment | Lowest runtime precedence |
| GitHub repository/environment variables | Deployment/build selection | Repository or environment administration | Applied by the reviewed workflow |
| Worker secrets | Credential/config material that must not be public | GitHub deployment workflow or setup-owned secret operation | Runtime secret binding; exact non-default placement remains private |
| Setup KV (`setup:*`) | Runtime-reconfigurable deployment policy | Authenticated setup/admin flow | Preferred runtime value where the consumer defines KV-first resolution |
| User preferences/records | Per-user behavior and entitlement projection | Authenticated user/admin flow | Bounded to the verified user's authority |
| Generated container environment | Per-session projection | Worker/DO constructs from authoritative sources | Never an independent configuration source |

Every table below identifies default, required state, consumer, and requirement. Sensitive values are never written into public documentation. When a setting exists in more than one source, its row or specialist owner states the exact precedence; do not infer a global fallback rule.

## Default mode

### Worker Environment

| Variable | Purpose | Default | Required | Consumed by | Implements |
|----------|---------|---------|----------|-------------|------------|
| `SERVICE_TOKEN_EMAIL` | Email for service token auth | - | no | Optional | [REQ-AUTH-003](../../sdd/spec/authentication.md#req-auth-003-cf-access-mode-for-all-other-deployments), [REQ-SETUP-003](../../sdd/spec/setup.md#req-setup-003-three-deployment-modes) |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions deployment, D1 provisioning and migrations, plus runtime R2 bucket creation | - | yes | Repository or deployment-environment secret; uploaded as the existing Worker secret | [REQ-OPS-056](../../sdd/spec/operations.md#req-ops-056-non-destructive-d1-deployment-boundary), [REQ-SETUP-001](../../sdd/spec/setup.md#req-setup-001-first-time-setup-requires-zero-pre-configuration), [REQ-SETUP-002](../../sdd/spec/setup.md#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile) |
| `R2_ACCESS_KEY_ID` | R2 auth for containers | setup-generated | runtime-required; not preconfigured | Setup-generated Worker secret | [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket), [REQ-SETUP-002](../../sdd/spec/setup.md#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile) |
| `R2_SECRET_ACCESS_KEY` | R2 auth for containers | setup-generated | runtime-required; not preconfigured | Setup-generated Worker secret | [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket), [REQ-SETUP-002](../../sdd/spec/setup.md#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile) |
| `R2_ACCOUNT_ID` | R2 endpoint construction | - | no | Dynamic (env with KV fallback) | [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket), [REQ-SETUP-002](../../sdd/spec/setup.md#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile) |
| `R2_ENDPOINT` | S3-compatible endpoint | - | no | Dynamic (env with KV fallback) | [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket), [REQ-SETUP-002](../../sdd/spec/setup.md#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile) |
| `ALLOWED_ORIGINS` | CORS patterns (comma-separated), checked before additive KV origins | - | no | `src/lib/cors-cache.ts::isAllowedOrigin`, Worker CORS middleware | Source-only origin-selection mapping; REQ-SEC-008 owns response headers, not origin policy |
| `LOG_LEVEL` | Min log level (default: "info") | `info` | no | wrangler.toml | [REQ-OPS-008](../../sdd/spec/operations.md#req-ops-008-stress-testing-validates-rate-limits-and-concurrency) |
| `REVIEW_LANE_TIMEOUT` | Seconds a PR-boundary review lane subprocess may run before it is reaped. A zero, empty, or non-numeric value resolves to the default rather than disabling the bound (`timeout 0` means no timeout at all). Expiry escalates to `SIGKILL` 30s after `SIGTERM`. | `1800` | no | Lane process env | [REQ-AGENT-102](../../sdd/spec/agents.md#req-agent-102-claude-reviewer-headless-lane-transport) |
| `REVIEW_LANE_WAVE_BUDGET` | Turns a review lane may use before the runner notes it on stderr. Advisory only — a lane is never stopped, because truncating a review mid-investigation is a worse failure than an expensive one. | `4` | no | Lane process env | [REQ-AGENT-105](../../sdd/spec/agents.md#req-agent-105-review-lane-turn-economy) |
| `REVIEW_LANE_TRIAGE_MAX_BYTES` | Largest Phase 0 triage block inlined into a lane's opening prompt; an oversized one would sit in the prompt prefix of every turn. Above this, `config.raw` is shed first and resolved decisions kept; still over the cap, the lane derives Phase 0 itself. | `32768` | no | Lane process env | [REQ-AGENT-103](../../sdd/spec/agents.md#req-agent-103-deterministic-lane-triage) |
| `REVIEW_LANE_PACKET_MAX_BYTES` | Largest review packet inlined into a lane's opening prompt. Above this the lane builds its own packet, so a very large diff cannot force an oversized prompt onto a lane that may exit early. | `131072` | no | Lane process env | [REQ-AGENT-102](../../sdd/spec/agents.md#req-agent-102-claude-reviewer-headless-lane-transport) |
| `CLOUDFLARE_WORKER_NAME` | Worker name override for forks (set at deploy time via `--var`, also used at runtime by worker code) | `codeflare` | no | GitHub Actions variable / Worker runtime env <!-- @impl: .github/workflows/deploy.yml::prepare --> | [REQ-AUTH-001](../../sdd/spec/authentication.md#req-auth-001-two-authentication-modes), [REQ-SETUP-001](../../sdd/spec/setup.md#req-setup-001-first-time-setup-requires-zero-pre-configuration) |
| `CODING_AGENTS` | Canonical non-empty coding-agent selection for image installation and Worker R2 projection. Accepted values: `claude-code`, `codex`, `copilot`, `antigravity`, `opencode`, `pi`; unset selects all. Invalid explicit values fail before user-bucket mutation. | all six coding agents | no | Environment-scoped GitHub Actions variable / Worker runtime env <!-- @impl: scripts/ci/coding-agent-selection-core.mjs::resolveCodingAgents --> | [REQ-OPS-038](../../sdd/spec/operations.md#req-ops-038-build-selected-coding-agent-clis), [REQ-OPS-040](../../sdd/spec/operations.md#req-ops-040-selected-coding-agent-packaging), [REQ-OPS-039](../../sdd/spec/operations.md#req-ops-039-reduced-image-capability-preservation) |
| `VAPID_SUBJECT` | Optional stable Web Push sender contact URI (`mailto:` or `https:`) shared by every deployment environment. When any VAPID field is set, all three are required and validated together. It is public protocol metadata but uses Actions secret context so step metadata remains masked. | - | no | Repository-level GitHub Actions secret / Worker runtime env | [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries), [REQ-OPS-173](../../sdd/spec/operations.md#req-ops-173-deployment-notification-sender-validation) |
| `VAPID_PUBLIC_KEY` | Optional unpadded-base64url 65-byte uncompressed P-256 public key paired and validated against `VAPID_PRIVATE_KEY`. Although public at runtime, it uses repository secret context and the bulk secret file so Actions masks deployment metadata; the authenticated notification config route may return it. | - | no | Repository-level GitHub Actions secret / Worker runtime binding | [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries), [REQ-OPS-173](../../sdd/spec/operations.md#req-ops-173-deployment-notification-sender-validation) |
| `VAPID_PRIVATE_KEY` | Optional unpadded-base64url 32-byte P-256 private key validated against `VAPID_PUBLIC_KEY`. Secret-only: never place it in `wrangler.toml`, logs, responses, or an environment override. | - | no | Repository-level GitHub Actions secret / Worker secret | [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries), [REQ-OPS-173](../../sdd/spec/operations.md#req-ops-173-deployment-notification-sender-validation) |
| `CONTAINER_SSH_PUBLIC_KEY` | Optional single-line OpenSSH `ssh-ed25519` public key. A repository value enables Wrangler SSH with one `codeflare-operator` authorized key across deployment environments; absence keeps SSH disabled. The matching private key remains outside GitHub and the deployment. | - | no | Repository-level GitHub Actions secret; same-name environment secrets must remain absent because GitHub gives them precedence | [REQ-OPS-060](../../sdd/spec/operations.md#req-ops-060-optional-persistent-container-ssh-authorization) |
| `MAX_SESSIONS_USER` | Per-user session cap (default: 3) | `3` | no | wrangler.toml | [REQ-SESSION-001](../../sdd/spec/session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type), [REQ-OPS-007](../../sdd/spec/operations.md#req-ops-007-container-specs-configurable-per-environment) |
| `MAX_SESSIONS_ADMIN` | Per-admin session cap (default: 10) | `10` | no | wrangler.toml | [REQ-SESSION-001](../../sdd/spec/session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type), [REQ-OPS-007](../../sdd/spec/operations.md#req-ops-007-container-specs-configurable-per-environment) |
| `MAX_USERS` | **Removed** - replaced by KV key `setup:max_users` (admin-configurable via User Management page). | - | no | - | [REQ-AUTH-018](../../sdd/spec/authentication.md#req-auth-018-user-management-admin-panel), [REQ-SUB-003](../../sdd/spec/subscription.md#req-sub-003-free-tier-requires-no-payment) |
| `SERVICE_AUTH_SECRET` | Worker secret for service automation auth (stress tests/CLI, `X-Service-Auth` header) | - | no | Worker secret (optional) | [REQ-AUTH-003](../../sdd/spec/authentication.md#req-auth-003-cf-access-mode-for-all-other-deployments), [REQ-SETUP-003](../../sdd/spec/setup.md#req-setup-003-three-deployment-modes) |
| `STRESS_TEST_MODE` | `"active"` disables all rate limits (integration only) | inactive | no | Worker env var | [REQ-OPS-007](../../sdd/spec/operations.md#req-ops-007-container-specs-configurable-per-environment), [REQ-SEC-019](../../sdd/spec/security.md#req-sec-019-per-endpoint-rate-limit-policy) |
| `ENCRYPTION_KEY` | AES-256-GCM key for protected KV values and R2 SSE-C; also the HKDF master input for the per-bucket Vault key. Without it, AD32 permits plaintext fallback for the covered values; current source emits a critical warning, and Vault bootstrap fails with HTTP `500`. | - | conditionally required | Optional Wrangler secret | [REQ-SEC-002](../../sdd/spec/security.md#req-sec-002-api-tokens-never-enter-containers), [REQ-SEC-005](../../sdd/spec/security.md#req-sec-005-r2-files-encrypted-at-rest-with-sse-c-when-operator-configures-an-encryption-key), [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key), [AD32](../decisions/README.md#ad32-encryption_key-is-optional) |

There is no development authentication-bypass variable or separate bypass path. Development and production requests use the same identity and authorization middleware in `src/middleware/auth.ts`; admin routes additionally use `requireAdmin`. <!-- @impl: src/middleware/auth.ts::requireAdmin -->

### Container Environment

| Variable | Purpose | Default | Required | Consumed by | Implements |
|----------|---------|---------|----------|-------------|------------|
| `R2_BUCKET_NAME` | User's personal bucket | - | no | Worker -> DO via `setBucketName` | [REQ-SESSION-003](../../sdd/spec/session-lifecycle.md#req-session-003-r2-bucket-mounted-and-synced-on-start), [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket) |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | Direct storage uses only a complete bucket-scoped pair; a missing or incomplete pair leaves sync unavailable. Strict egress and restricted Operator sessions receive non-secret `codeflare-enterprise` placeholders; the Worker re-signs only for the admitted scope. Deployment credentials are never a container fallback. | - | no | Worker -> DO | [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket), [REQ-ENTERPRISE-016](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress), [REQ-ENTERPRISE-026](../../sdd/spec/security.md#req-enterprise-026-strict-r2-interception-preserves-user-bucket-authority) |
| `R2_ACCOUNT_ID` / `R2_ENDPOINT` | rclone endpoint | - | no | Worker -> DO or `getR2Config()` fallback | [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket) |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | **Not emitted in any mode.** S3-compat duplicates of the R2 keys with no consumer (rclone reads rclone.conf built from `R2_*`); their only effect was surfacing Pi's `amazon-bedrock` provider in `/model`, so they were dropped ([REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC6). `R2_*` are authoritative. | - | no | (removed) | [REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket), [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | Non-enterprise PAT sessions send their token. OAuth sessions receive `codeflare-oauth`, refreshed worker-side at `api.cloudflare.com` only for absent/exact-placeholder credentials ([REQ-AGENT-078](../../sdd/spec/agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary); [security](security.md#non-enterprise-cloudflare-oauth-token)). Enterprise sends no deploy token: only `codeflare-enterprise` ([REQ-BROWSER-008](../../sdd/spec/browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)) and the non-secret Browser Rendering account id. | - | no | Worker -> DO | [REQ-AGENT-078](../../sdd/spec/agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary), [REQ-BROWSER-008](../../sdd/spec/browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container), [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls), [REQ-SEC-002](../../sdd/spec/security.md#req-sec-002-api-tokens-never-enter-containers) |
| `CLOUDFLARE_OAUTH_ACCOUNT_ID` | Non-secret selected account from the owning user's stored OAuth connection, independent of Browser Run. Absent for PAT, disconnected, unselected/invalid connections and restricted Operators. It is a potentially stale startup hint, not authorization. | absent | no | Owner record -> Worker -> DO transient state -> ordinary session environment | [REQ-AGENT-240](../../sdd/spec/agents.md#req-agent-240-selected-cloudflare-oauth-account-startup-hint) |
| `TERMINAL_PORT` | Always 8080 | `8080` | no | Hardcoded | [REQ-TERM-002](../../sdd/spec/terminal.md#req-term-002-websocket-connection-to-container-pty) |
| `GIT_CLONE_TOTAL_BUDGET_SECONDS` | Time budget for starting tracked-repository restore attempts; does not stop an attempt already in progress | `180` seconds | no | `entrypoint.sh` restore | [REQ-GITHUB-016](../../sdd/spec/github.md#req-github-016-tracked-repository-restoration) AC3 |
| `GIT_CLONE_PER_REPO_TIMEOUT_SECONDS` | Timeout for each started restore; `0` disables it and larger values are not clamped | `120` seconds | no | `entrypoint.sh` restore | [REQ-GITHUB-016](../../sdd/spec/github.md#req-github-016-tracked-repository-restoration) AC4 |
| `SILVERBULLET_HOST` | Optional nondefault bind address for the session’s Vault editor | `127.0.0.1` | no | `entrypoint.sh` SilverBullet supervisor | [REQ-VAULT-005](../../sdd/spec/vault.md#req-vault-005-worker-proxy-exposes-the-in-container-vault-editor) AC2 |
| `SYNC_MODE` | Workspace scope (`none`, `full`, or `metadata`). Derived from `workspaceSyncEnabled`: `false` -> `none`, `true` -> `full`. `metadata` is a legacy value not currently selectable from the UI. | `none` | no | Worker -> DO | [REQ-STOR-003](../../sdd/spec/storage.md#req-stor-003-bidirectional-sync-every-15-minutes-with-manual-triggers) |
| `SYNC_POLICY_MODE` | Deployment-wide Data governance persistence policy, available to administrators in all deployment modes: `exclude` keeps compatible admission outside explicit restrictions; `include` admits only approved durable locations. Both retain workspace/session gates and managed protection. Saving applies to new or restarted sessions, without automatically restarting sessions or deleting existing stored files. | `exclude` | no | Administration KV -> Worker -> DO | [REQ-STOR-011](../../sdd/spec/storage.md#req-stor-011-sync-mode-controls-workspace-scope), [REQ-SETUP-018](../../sdd/spec/setup.md#req-setup-018-stateless-environment-preview-and-bounded-execution), [REQ-STOR-055](../../sdd/spec/storage.md#req-stor-055-home-persistence-admission-and-scope-transitions), [REQ-SETUP-028](../../sdd/spec/setup.md#req-setup-028-administration-persistence-policy-selection) |
| `WORKSPACE_SYNC_ENABLED` | Whether workspace sync is enabled (`'true'`/`'false'`). User-toggleable in Settings; opt-in because syncing `~/workspace/` slows every bisync cycle. | `'false'` | no | Worker via `setBucketName` | [REQ-STOR-003](../../sdd/spec/storage.md#req-stor-003-bidirectional-sync-every-15-minutes-with-manual-triggers) |
| `CODEFLARE_TERMINAL_MODE` | Immutable session terminal ownership (`classic` or `herdr`); missing/invalid stored values resolve classic before transport | `classic` | no | Worker -> DO -> container host | [AD146](../decisions/README.md#ad146-terminal-mode-is-an-immutable-per-session-choice) <!-- @impl: src/container/container-env.ts::buildEnvVars --> |
| `TAB_CONFIG` | JSON configured-session-command snapshot; classic carries entries `1`-`6`, Herdr carries only entry `1`; also supplies Browser IDE agent inventory | - | no | Worker -> DO; terminal host; Herdr launcher; Browser IDE setup | [REQ-AGENT-002](../../sdd/spec/agents.md#req-agent-002-agent-selection-at-session-creation), [REQ-AGENT-003](../../sdd/spec/agents.md#req-agent-003-agent-cli-auto-started-in-tab-1), [REQ-TERM-005](../../sdd/spec/terminal.md#req-term-005-herdr-runtime-and-configured-agent-startup) |
| `TERMINAL_ID` | Unique ID for this terminal instance | - | no | Host terminal server | [REQ-TERM-002](../../sdd/spec/terminal.md#req-term-002-websocket-connection-to-container-pty) |
| `CONTAINER_AUTH_TOKEN` | Auth token for container API calls, scoped to one DO lifecycle. See [security.md](./security.md#container-auth-token-req-sec-012-req-sec-022). | - | no | DO-generated; container host | [REQ-SEC-012](../../sdd/spec/security.md#req-sec-012-container-auth-token-per-do-lifecycle), [REQ-SEC-022](../../sdd/spec/security.md#req-sec-022-container-proxy-bearer-validation), [REQ-SESSION-002](../../sdd/spec/session-lifecycle.md#req-session-002-one-container-per-session-isolation) |
| `MANUAL_TAB` | Browser IDE Bash-profile compatibility flag; `1` skips configured-agent shell autostart | - | no | Browser IDE terminal profile; shell initialization | [REQ-IDE-047](../../sdd/spec/browser-ide.md#req-ide-047-bash-first-browser-ide-terminals) |
| `FAST_CLI_START` | Disables auto-update for all 6 AI tools when `'true'` (default); when `'false'`, update suppressors are removed and installed Pi/Codex CLIs update explicitly during startup | `'true'` | no | Worker -> DO | [REQ-AGENT-012](../../sdd/spec/agents.md#req-agent-012-fast-cli-start-configurable) |
| `PI_OFFLINE` | Fast Start sets `1` to suppress Pi’s native package and catalog checks; [eligible sessions](container.md#fast-start) refresh public catalogs separately. Unset with Fast Start OFF | `1` (via entrypoint) | no | Dockerfile ENV / entrypoint | [REQ-AGENT-012](../../sdd/spec/agents.md#req-agent-012-fast-cli-start-configurable) |
| `PI_SKIP_VERSION_CHECK` | Suppresses Pi version check when `1`; set by entrypoint when `FAST_CLI_START=true` | `1` (via entrypoint) | no | Dockerfile ENV / entrypoint | [REQ-AGENT-012](../../sdd/spec/agents.md#req-agent-012-fast-cli-start-configurable) |
| `CONTEXT_MODE_BRIDGE_IDLE_MS` | Not force-set by Codeflare. `context-mode-runtime.ts` clears inherited overrides and limits context-mode ownership to one Pi session per process; in-process subagents use native transports | unset (context-mode default) | no | entrypoint / `context-mode-runtime.ts` | [REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement) AC4, [REQ-AGENT-089](../../sdd/spec/agents.md#req-agent-089-pi-context-mode-foreground-ownership) |
| `CODEFLARE_CODING_AGENTS` | Canonical coding-agent set baked into the image. Startup validates it before restore, lays down only selected agent roots, and gates agent-owned relay/configuration. | all six coding agents | no | Dockerfile ENV <!-- @impl: entrypoint.sh::validate_coding_agent_selection --> | [REQ-OPS-038](../../sdd/spec/operations.md#req-ops-038-build-selected-coding-agent-clis) |
| `PI_NPM_PRESEED` | Path to image-local Pi extension npm seed cache | `/opt/codeflare/pi-agent/npm` | no | Dockerfile | [REQ-AGENT-001](../../sdd/spec/agents.md#req-agent-001-support-multiple-ai-coding-agents) |
| `PI_NPM_DIR` | Path to user-home Pi extension npm directory | `$USER_HOME/.pi/agent/npm` | no | entrypoint | [REQ-AGENT-001](../../sdd/spec/agents.md#req-agent-001-support-multiple-ai-coding-agents) |
| `CODEFLARE_MCP_PORTALS_JSON` | Non-secret administrator-configured `{name,url}` list supplied to both default/basic and advanced non-Operator Pi startup. Unset is an empty managed list; entrypoint preserves unrelated MCP configuration and grants. | unset | no | Instance KV → Container DO → entrypoint | [REQ-AGENT-228](../../sdd/spec/mcp.md#req-agent-228-owner-pi-mcp-configuration-and-discovery) |
| `CODEFLARE_OPENAI_API_KEY` | Optional OpenAI key for consult-llm-mcp. The `CODEFLARE_` namespace stops coding agents (Pi, opencode, antigravity) auto-detecting it as their own credential; the entrypoint maps it to bare `OPENAI_API_KEY` only inside the server's scoped `env`. Not injected in enterprise mode. | - | no | Worker -> DO (from KV `llm-keys:{bucket}`) | [REQ-AGENT-031](../../sdd/spec/agents.md#req-agent-031-consult-llm-key-isolation-subscription-backend-and-multi-agent-parity), [REQ-AGENT-009](../../sdd/spec/agents.md#req-agent-009-llm-api-key-storage-encrypted-in-kv) |
| `CODEFLARE_GEMINI_API_KEY` | Gemini API key for the consult-llm-mcp MCP server (optional). Namespaced like `CODEFLARE_OPENAI_API_KEY`; mapped back to the bare `GEMINI_API_KEY` ONLY inside the server's scoped `env`. Not injected in enterprise mode. | - | no | Worker -> DO (from KV `llm-keys:{bucket}`) | [REQ-AGENT-031](../../sdd/spec/agents.md#req-agent-031-consult-llm-key-isolation-subscription-backend-and-multi-agent-parity), [REQ-AGENT-009](../../sdd/spec/agents.md#req-agent-009-llm-api-key-storage-encrypted-in-kv) |
| `ENCRYPTION_KEY` | AES-256 key (base64) for rclone SSE-C, appended to `rclone.conf` as `sse_customer_key_base64`. **Omitted in Governed Mode** (`R2_SSE_DISABLED`, [REQ-ENTERPRISE-018](../../sdd/spec/storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface)): SSE-C is off and the deployment encryption key never enters the container. Explicitly permitted human Pi sessions may retain owner API/OAuth credentials under [REQ-ENTERPRISE-089](../../sdd/spec/models-and-routing.md#req-enterprise-089-human-native-pi-startup); Operator authentication stays empty under [REQ-ENTERPRISE-091](../../sdd/spec/models-and-routing.md#req-enterprise-091-operator-personal-provider-isolation). | - | no | Worker -> DO (from `env.ENCRYPTION_KEY`; not in Governed Mode) | [REQ-SEC-002](../../sdd/spec/security.md#req-sec-002-api-tokens-never-enter-containers), [REQ-SEC-005](../../sdd/spec/security.md#req-sec-005-r2-files-encrypted-at-rest-with-sse-c-when-operator-configures-an-encryption-key), [REQ-ENTERPRISE-018](../../sdd/spec/storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface) |
| `SESSION_MODE` | Session mode (`'default'` or `'advanced'`) - controls memory persistence and rclone filters | `'default'` | no | Worker -> DO via `setBucketName` | [REQ-MEM-011](../../sdd/spec/memory.md#req-mem-011-session-mode-storage-resolution-and-propagation), [REQ-AGENT-003](../../sdd/spec/agents.md#req-agent-003-agent-cli-auto-started-in-tab-1) |
| `CODEFLARE_SESSION_WORKSPACE` | Immutable session workspace (`terminal` or `vscode`). Missing and invalid stored values resolve to Terminal. Clients cannot supply this environment value. | `terminal` | no | Session metadata -> Worker -> DO via `setBucketName` | [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions) |
| `REMOTE_CURATION_MANIFEST_DIGEST` | Lowercase 64-hex SHA-256 of the exact Worker-synthesized `.codeflare/managed-extensions.json` bytes. | absent | required when remote curation is active | Worker -> DO; Browser IDE settings, reconciliation, and reap capture | [REQ-IDE-042](../../sdd/spec/browser-ide.md#req-ide-042-additive-company-extension-reconciliation), [REQ-IDE-045](../../sdd/spec/browser-ide.md#req-ide-045-company-extension-reconciliation-orchestration), [REQ-STOR-024](../../sdd/spec/storage.md#req-stor-024-managed-release-application) |
| `NODE_COMPILE_CACHE` | V8 compile cache dir for faster Node.js CLI startup | `/root/.cache/node-compile-cache` | no | Dockerfile ENV | [REQ-AGENT-001](../../sdd/spec/agents.md#req-agent-001-support-multiple-ai-coding-agents) |
| `BROWSER` | Points to `open-url` shim that exits 1 | `/usr/local/bin/open-url` | no | Dockerfile ENV | [REQ-AGENT-013](../../sdd/spec/agents.md#req-agent-013-browser-shim-for-oauth-flows) |
| `SB_INDEX_PAGE` | Landing page when SilverBullet opens (case-sensitive page name, no `.md`). SB Go server defaults to `"index"` (lowercase); set to `Index` so the Codeflare dashboard loads on Vault button click. See [vault.md](./vault.md#silverbullet-editor-req-vault-005) ([REQ-VAULT-012](../../sdd/spec/vault.md#req-vault-012-vault-button-render-and-dashboard-landing) AC1). | `Index` | no | `entrypoint.sh` `start_silverbullet_supervisor` | [REQ-VAULT-012](../../sdd/spec/vault.md#req-vault-012-vault-button-render-and-dashboard-landing) |
| `USER_TIMEZONE` | IANA timezone string (e.g. `Europe/Zurich`). | (absent = UTC fallback) | no | Worker -> DO via `setBucketName`; read by `entrypoint.sh` memory-capture pipeline | [REQ-SESSION-016](../../sdd/spec/session-lifecycle.md#req-session-016-user-timezone-propagated-from-preferences-to-container-env), [REQ-MEM-001](../../sdd/spec/memory.md#req-mem-001-conversation-context-automatically-captured-to-vault) AC4 |
| `CODEFLARE_MEMORY_MODEL` | Optional fidelity pin (no hardcoded model name) for the Pi memory-capture and Vault-extract subagents. | (unset = inherit session model) | no | `~/.pi/agent/extensions/memory-vault.ts` | [REQ-MEM-001](../../sdd/spec/memory.md#req-mem-001-conversation-context-automatically-captured-to-vault) |

Additional details:

**Cloudflare account purpose.** Preserve `CLOUDFLARE_ACCOUNT_ID` for its existing consumers, including administrator Browser Run in Enterprise. Without an explicit management target, the selected OAuth hint may be used through a command-scoped Wrangler override; never overwrite the browser account globally. Authoritative starts/restarts carry the current hint or explicit null to clear it, while omission in partial updates means unchanged. No additional durable state or hot shell refresh is introduced. After connect, disconnect or account changes, restart for fresh shell metadata or use supported managed `/client/v4/accounts` discovery when needed. Do not auto-select among multiple accounts or treat an account-specific refusal as proof OAuth is broken.

**Direct credential management.** Direct PAT management is non-Enterprise only; see the [Deploy Keys API contract](api-reference.md#deploy-keys) and [REQ-ENTERPRISE-306](../../sdd/spec/security.md#req-enterprise-306-enterprise-direct-deploy-credential-boundary). Managed GitHub App/OAuth App and owner Cloudflare OAuth connections remain separate. The mode restriction does not migrate or remove existing credentials.

**Native Pi providers.** In AI Gateway and routing → Access & fallback, each group and enabled fallback has a default-off native-provider checkbox. `allowPersonalPiProviders` preserves normal Pi `/login` and API-key authentication alongside sanctioned models; it does not change their defaults. The first matching configured group wins. Existing fallback route validation remains required.

Personal provider requests recheck trusted bound-session groups, current Administration permission, active ownership, generation and shutdown fences—not a browser lease or live Access membership; stale picker/startup hints cannot authorize requests. Strict egress remains mandatory when configured. Reused native WebSocket frames are reauthorized, and cross-origin provider redirects are blocked. Managed Operators receive empty authentication and image-owned managed model configuration. Pi-native Operators keep empty on-disk authentication and model configuration; owner-bound derived request authentication is memory-only. Neither branch copies the human credential store into the Operator session. See the [Pi-native owner profile](operators.md#pi-native-owner-profile). Personal credentials follow the existing owner storage/governance regime, not a new secret store. See [REQ-ENTERPRISE-090](../../sdd/spec/models-and-routing.md#req-enterprise-090-native-pi-forwarding-under-current-administration-permission) for native permission and [REQ-ENTERPRISE-091](../../sdd/spec/models-and-routing.md#req-enterprise-091-operator-personal-provider-isolation) for Operator isolation. <!-- @impl: src/container/container-interception.ts::getPersonalPiSession --> <!-- @impl: src/lib/personal-pi-forwarding.ts::forwardPersonalPi -->

**Managed Herdr keyboard:** `/etc/codeflare/herdr/config.toml` pins the image-owned Herdr runtime's standard `Ctrl+B` prefix, `prefix+?` Help binding, and `prefix+s` Settings binding. In Herdr sessions, the browser terminal forwards the prefix's canonical control byte and suppresses the browser bookmark action; Herdr owns all following action keys. Classic keyboard handling is unchanged. See [REQ-TERM-037](../../sdd/spec/terminal.md#req-term-037-browser-keyboard-interaction-with-herdr).

**`REMOTE_CURATION_MANIFEST_DIGEST`:** `managedExtensionsDocumentDigest` hashes the exact UTF-8 bytes produced by the Worker's sole managed-extension-manifest serializer after successful reconciliation. The digest travels through `setBucketName` and the container environment to OpenVSCode settings preparation, live TypeScript reconciliation, and the Python generation-reap capture backstop. When active curation has no digest or the restored bytes differ, no company-extension install or uninstall runs; the live reconciler preserves current company ownership and shows the **Managed Browser IDE extensions could not be verified** remediation warning. Personal `ide-extensions.json` remains separate.

**`USER_TIMEZONE`:** IANA timezone string (e.g. `Europe/Zurich`) forwarded from the `userTimezone` preference. When set to a supported zone, entrypoint applies it to the container; otherwise the container timezone is left unchanged. Capture filenames use `USER_TIMEZONE` then `$TZ`; Claude also checks `/etc/timezone` before UTC, while Pi falls back directly to UTC. Malformed values (non-IANA shape, path-traversal strings) are silently dropped at the DO boundary by `normalizeIanaTz` and follow the absent-value path. The primary validation lives at `PATCH /api/preferences` (Zod refine + `Intl.DateTimeFormat` round-trip, returns `ValidationError` on failure); the DO check is defence-in-depth.

**`CODEFLARE_MEMORY_MODEL`:** Optional fidelity pin (no hardcoded model name) for the Pi memory-capture and Vault-extract subagents. When set and nonblank, `memory-vault.ts` includes it as the conditional `model` field in public background-subagent requests for `memory-capture` and `vault-extract`. The root model receives the follow-up and launches those public requests unchanged, allowing an explicit fidelity choice per [AD58](../decisions/README.md#ad58-sonnet-for-memory-capture-with-prefilter-and-scratchpad). Routine launches and successes stay in the durable root transcript even when hidden from the UI; [actionable notices and GIVEUP](vault.md#public-pi-delivery-and-publication) remain visible. When unset, no model override is passed and the subagents inherit the session model. Pi-only lever; the Claude path pins the model in agent-definition frontmatter instead.

### Secrets

Default deployments use `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Non-default credential placement is maintained in [Shared settings and Web Push identity](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/reference/core-settings.md).

Worker secrets lifecycle: deploy always sets `CLOUDFLARE_API_TOKEN`; when configured, it also uploads the repository's shared VAPID key pair through the temporary bulk secret file. Setup writes `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`; Turnstile keys are stored in KV. The [deployment validator](../../scripts/ci/validate-vapid-config.mjs) permits all three VAPID fields to be absent, but fails before promotion when configuration is partial, malformed, whitespace-padded, or internally inconsistent ([REQ-OPS-173](../../sdd/spec/operations.md#req-ops-173-deployment-notification-sender-validation), [REQ-SEC-023](../../sdd/spec/security.md#req-sec-023-agent-notification-capability-boundaries), [REQ-SEC-024](../../sdd/spec/security.md#req-sec-024-agent-notification-delivery-trust-boundaries)). Without the complete group, Web Push and its Settings control are unavailable.

When configured, same-name environment secrets must remain absent so every target resolves the repository identity. Rotating the pair invalidates existing push subscriptions in every environment and requires user re-enrollment. The operator setup and rotation procedure is maintained in [Shared settings and Web Push identity](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/reference/core-settings.md).

Container SSH authorization is independently optional. The environment-bound deploy job reads GitHub's resolved secret value, so same-name environment secrets must remain absent for the repository public key to govern every target. Deployment receives no matching private key. ([REQ-OPS-060](../../sdd/spec/operations.md#req-ops-060-optional-persistent-container-ssh-authorization), [REQ-OPS-061](../../sdd/spec/operations.md#req-ops-061-persistent-container-ssh-identity-lifecycle)) Provisioning, rotation, Vault custody, connection, and revocation are maintained in the private [persistent container SSH runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/operations/container-ssh.md).

**Worker-level R2 credentials are derived from the API token** for bucket administration. Per-user scoped R2 tokens are separate, created on first login, and revoked when the API token changes. If that token is rotated, setup must be re-run.

### CORS

Setup adds custom domain + `.workers.dev` origins to KV. `isAllowedOrigin` checks static `ALLOWED_ORIGINS` patterns first, then additive cached KV origins; populated KV does not remove static allowances. `DEFAULT_ALLOWED_ORIGINS` is the fallback when `ALLOWED_ORIGINS` is absent or empty. <!-- @impl: src/lib/cors-cache.ts::isAllowedOrigin -->

The `workers.dev` URL is only the initial setup surface. After setup configures the custom domain, operators route normal traffic through that domain and its configured authentication. In Cloudflare Access mode, gate the `workers.dev` URL behind one-click Access in the Cloudflare dashboard so it cannot remain an unprotected alternate entry ([REQ-SETUP-007](../../sdd/spec/setup.md#req-setup-007-custom-domain-with-dns-validation) AC5).

`R2_ACCOUNT_ID` and `R2_ENDPOINT` resolved dynamically (env vars with KV fallback).

### Branding and Domain

In **Administration → Environment → Branding and Domain**, save [Branding](../../sdd/spec/setup.md#req-setup-032-deployment-branding) independently of **Custom domain**. The domain editor still requires review and apply. A branding save does not change DNS, restart a session or require a deployment. Reload other tabs after the deployment settings propagate.

- **Title** sets the Dashboard and startup wordmark. Use up to 32 printable ASCII characters. Clear it to restore `CODEFLARE`.
- **Font** previews your title, sample text and a terminal command. Choose **Monospace** for a font that also applies to Terminal. **Proportional** fonts leave Terminal on JetBrains Mono to keep columns aligned. Select **JetBrains Mono** to reset the font.
- [**UI scale**](../../sdd/spec/setup.md#req-setup-036-deployment-ui-scale) sets the workspace default, including Terminal and Vibe. Preview interface and terminal text at 80%, 90% (default), 100%, 110% or 120%. Saving updates this page immediately. Reload other workspaces after saving.
- **Accent color** sets the accent and background tint, not the dark base. Use `#RRGGBB` or clear it for `#00BAFF`.
- [**Allow personal overrides**](../../sdd/spec/setup.md#req-setup-038-personal-appearance-policy) starts off. Enable it so people can change color, font and UI scale in **Settings → Appearance**. Turning it off hides the controls and applies defaults; turning it back on restores saved choices.
- [**Reset to admin defaults**](../../sdd/spec/setup.md#req-setup-039-account-appearance) in Appearance clears all three choices for your account across devices. You then follow future changes to the defaults.
- **Icon** accepts a static PNG, JPEG or WebP up to 2 MiB and 2048 × 2048 px. A square image works best.
- [**Show dashboard tips by default**](../../sdd/spec/setup.md#req-setup-035-dashboard-tips-default-and-reset) starts off. Saving a new default affects only people who haven’t made a [personal choice](terminal-and-ide.md#dashboard-tips-acceptance).
- **Reset dashboard tips for all users** asks for confirmation. Everyone then inherits the saved default until they choose again. This does not save pending changes or reset other preferences.

The picker offers 20 monospace and 15 proportional choices. System UI, Arial, Georgia and System monospace use device fonts. Alongside the default, Codeflare serves these 30 Latin families directly, with browser fallback for other characters:

- **Monospace (A–I):** Atkinson Hyperlegible Mono, Cascadia Code, Cascadia Mono, Fira Code, Geist Mono, Google Sans Code, IBM Plex Mono, Inconsolata and Intel One Mono.
- **Monospace (J–Z):** Kode Mono, Martian Mono, Noto Sans Mono, Red Hat Mono, Roboto Mono, Source Code Pro, Spline Sans Mono, SUSE Mono and Victor Mono.
- **Proportional:** Atkinson Hyperlegible, DM Sans, Fraunces, IBM Plex Sans, Inter, Libre Baskerville, Lora, Manrope, Nunito Sans, Source Sans 3, Source Serif 4 and Space Grotesk.

The loader uses the deployment default until authentication. Dashboard, Chat, Settings and Administration use the [effective family](../../sdd/spec/setup.md#req-setup-034-workspace-branding-presentation) without changing text sizes. Code and the IDE editor retain their own fixed-width fonts.

The browser fits the image onto a transparent 96 × 96 canvas without cropping. Only the [normalized PNG](../../sdd/spec/setup.md#req-setup-032-deployment-branding) (64 KiB maximum) leaves the browser. Remove it to show the Dashboard title alone.

[Installed apps](../../sdd/spec/setup.md#req-setup-033-installed-mobile-branding) use the configured name and versioned icon or the bundled install defaults. Choose public-facing artwork and text: the launch page and install assets are not private. The OS may show only the icon, retain older artwork, or ask before refreshing an installed name. If necessary remove the home-screen shortcut and install again. During a slow standalone launch, Codeflare shows the uploaded icon above the title after the native splash.

### Container Specs

| Tier | CPU (vCPU) | Memory (GiB) | Disk (GB) | Notes |
|------|------------|--------------|-----------|-------|
| `low` | 0.25 | 1 | 4 | Cloudflare `basic`; lower deployment allocation |
| default or `saas` | 1 | 3 | 6 | Baseline for node-pty + agent CLIs; `saas` is a deployment alias for the same profile |
| `high` | 2 | 6 | 12 | Higher parallelism |

Deployment allocation never changes execution permissions: builds and ordinary test runners remain CI-only. The tuned managed safe-local-check wrapper is the sole permitted local-test route, at every profile.

One profile is selected per deployment through the `RESSOURCE_TIER` GitHub Actions repo variable (`low`, `high`, `saas`, or unset for default). The deployment-wide `max_instances` defaults to 10 independently of that profile; the `MAX_INSTANCES` GitHub Actions variable may override it with a positive integer. The limits are not additive pools per profile.

Enterprise Integration limits container placement to `EEUR` and `WEUR` to keep restores near its `EEUR` workspace buckets ([REQ-OPS-007 AC6](../../sdd/spec/operations.md#req-ops-007-container-specs-configurable-per-environment)). This limits available capacity but does not move stored data or set a legal jurisdiction. Other environments keep Cloudflare’s default placement.

Wrangler SSH is disabled by default. A valid repository-level `CONTAINER_SSH_PUBLIC_KEY` enables one persistent `codeflare-operator` authorized key across deployment environments when no same-name environment secret overrides it; malformed values stop deployment before Worker promotion. The private key remains under operator-controlled client custody. ([REQ-OPS-060](../../sdd/spec/operations.md#req-ops-060-optional-persistent-container-ssh-authorization)) <!-- @impl: scripts/ci/configure-container-ssh.mjs::configureContainerSsh --> SSH exposes no public port, and connecting requires the matching private key plus account-level Containers Edit (`cloudchamber.write` for OAuth); see Cloudflare's [SSH guide](https://developers.cloudflare.com/containers/guides/ssh/) and [account permission reference](https://developers.cloudflare.com/fundamentals/api/reference/permissions/#account-permissions).

The `RESSOURCE_TIER` misspelling (French/German "ressource") is intentional and preserved across `wrangler.toml`, GitHub Actions variables, and TypeScript types for backward compatibility with deployed instances. Do not "fix" the spelling; renaming requires a coordinated change across every deployment.

The [`Dockerfile`](../../Dockerfile) owns the digest-pinned Node.js/Debian base image.

<a id="cloudflare-api-token-operator"></a>

### Cloudflare Deployment API Token

The established `CLOUDFLARE_API_TOKEN` continues to authenticate GitHub Actions deployment and the Worker runtime. Add D1 Edit to its existing permissions so deployment can create and migrate the usage database. Start from the **"Edit Cloudflare Workers"** template, then add only the scopes required by this repository. Database identity, migration order, restore limits, and rollout checks are in [Billing & Usage](billing.md#historical-accounting-and-analytics) and [REQ-OPS-056](../../sdd/spec/operations.md#req-ops-056-non-destructive-d1-deployment-boundary).

#### Account Permissions

| Permission | Access | Required | Why |
|-----------|--------|----------|-----|
| Account Settings | Read | Yes | Account ID discovery |
| Workers Scripts | Edit | Yes | Deploy worker + secrets |
| Workers KV Storage | Edit | Yes | KV namespace management |
| Workers R2 Storage | Edit | Yes | Per-user R2 buckets |
| Containers | Edit | Yes | Container lifecycle |
| Access: Apps and Policies | Edit | Yes | Managed Access app |
| Access: Organizations, Identity Providers, and Groups | Edit | Yes | Access groups + auth_domain |
| Turnstile | Edit | Only if onboarding active | Turnstile widget |
| API Tokens | Edit | Yes | Create/revoke per-user scoped R2 tokens |

#### Zone Permissions

| Permission | Access | Required | Why |
|-----------|--------|----------|-----|
| Zone | Read | Yes | Zone ID resolution |
| DNS | Edit | Yes | Proxied CNAME |
| Workers Routes | Edit | Yes | Worker route upsert |

#### Additional Scopes You May Need

If your agent asks for additional permissions, you can add them by editing your token in the [Cloudflare dashboard](https://dash.cloudflare.com/profile/api-tokens):

| Permission | Level | When Needed |
|---|---|---|
| D1 | Edit | Required on `CLOUDFLARE_API_TOKEN` for usage-database creation and migrations |
| DNS | Edit | Managing DNS records for custom domains |
| Zone | Read | Required alongside DNS for zone resolution |
| Turnstile | Edit | Creating CAPTCHA widgets |
| Access: Apps and Policies | Edit | Managing Cloudflare Access applications |
| Access: Organizations | Edit | Managing Access groups and identity providers |
| API Tokens | Edit | Managing other API tokens programmatically |

Cloudflare API tokens do not expire by default but can be set to expire during creation. You can scope tokens to specific accounts and zones, or use "All accounts" and "All zones" for convenience.

### Cloudflare Connect (OAuth)

Integrations currently supports Cloudflare only. MCP portals remain separate; no AWS, Azure or GCP connection is implied. ([REQ-AGENT-018](../../sdd/spec/agents.md#req-agent-018-integrations-connection-management-ui)).

In every deployment mode, Settings → Integrations shows Cloudflare when its OAuth client is configured; users authorize their own accounts without pasting a token ([REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth)). `GET /api/cloudflare/connect` and `POST /api/cloudflare/disconnect` use `authMiddleware` (`requireActiveUser`): pending/blocked users are rejected in app-owned OIDC modes. The separately mounted callback authenticates the live session and verifies bucket-bound OAuth state before exchanging a code. Fixed early error and unavailable-client redirects are public and cannot change the grant. Guided Setup and Settings expose connection without an advanced-session entitlement; authentication does not replace active-user authorization.

A connected Settings card labels the selected **Account ID** ([REQ-AGENT-018](../../sdd/spec/agents.md#req-agent-018-push--deploy-credential-management-ui)). With default scopes, **Re-authorize** asks for a permission tier with nothing preselected. **Cancel** makes no change; **Continue to Cloudflare** starts OAuth with the chosen tier without disconnecting ([REQ-AGENT-028](../../sdd/spec/agents.md#req-agent-028-deploy-credential-token-creation-ux)).

A failed Cloudflare return gives the user a reason. On the Dashboard, choose **Open Integrations** or **Dismiss**. Guided Setup shows the reason on its Cloudflare card; **Dismiss** leaves retry available. A successful account-selection return still opens the picker.

If no accounts were authorized, choose an accessible account. If none match the [optional allowlist](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts), try an approved account or ask your admin to check [**Restrict accounts selectable in Cloudflare Connect**](#restrict-cloudflare-oauth-accounts). For a scope rejection, check the client’s registered scopes or custom list. Retry later if Cloudflare is temporarily unavailable. Failures leave the saved connection intact ([REQ-AGENT-239](../../sdd/spec/agents.md#req-agent-239-cloudflare-oauth-recovery-preserves-saved-authorization) AC3–4).

With default scopes, no tier is preselected; **Cancel** makes no change and **Continue to Cloudflare** requires a choice. With [custom scopes](#custom-integration-oauth-scopes), **Retry authorization** and Settings **Re-authorize** go straight to OAuth. Neither flow disconnects the saved account ([REQ-AGENT-239](../../sdd/spec/agents.md#req-agent-239-cloudflare-oauth-account-selection-and-retry)).

After an account-selection return, if the connected card shows neither a selected account nor any choices, choose **Retry loading accounts** in Settings → Integrations or Guided Setup. This reloads the choices without restarting OAuth ([REQ-AGENT-262](../../sdd/spec/agents.md#req-agent-262-cloudflare-oauth-account-selection-return) AC2–AC3).

<a id="cloudflare-oauth-credential-storage"></a>
An existing Cloudflare grant remains readable from `deploy-keys:<bucket>` until its first update. The bucket owner publishes the updated grant at a revision-specific KV key before switching the committed revision. After a candidate is durably staged, a retry can finish publishing it without repeating OAuth. The legacy shared record keeps only any retired GitHub grants needed for offboarding; active GitHub grants stay in `deploy-github:<bucket>`. Writes encrypt when configured, and the first cutover refuses to overwrite an unreadable legacy record. See [REQ-AGENT-018](../../sdd/spec/agents.md#req-agent-018-push--deploy-credential-management-ui), [REQ-AGENT-235](../../sdd/spec/agents.md#req-agent-235-cloudflare-oauth-storage-and-exchange-compatibility), and the [deployment and rollback gates](deployment.md#credential-upgrade-prerequisite). <!-- @impl: src/lib/deploy-credentials.ts::CloudflareCredentialStore -->

For active grants, `getValidCloudflareToken` refreshes on expiry and fails closed; outside Enterprise, `applyCloudflareOAuthToken` substitutes a non-secret container placeholder for OAuth credentials; Enterprise preserves its separate Browser Run projection and resolves owner API grants at the Worker boundary ([REQ-AGENT-078](../../sdd/spec/agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary)).

**Enterprise separates owner integrations from Browser Run.** Owner Cloudflare API access uses the bound user’s stored grant, never the platform deployment or administrator Browser token. Browser Run retains its separate administrator-configured account and token ([REQ-BROWSER-007](../../sdd/spec/browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)).

**Operator OAuth client (Administration → Environment → Integrations; admin, every mode).** The operator registers one Cloudflare OAuth Application and saves its client ID and secret using the existing configuration workflow; each user separately authorizes their own account. Client configuration makes Cloudflare available; it does not create an owner grant. Initialization remains compatible. Saving an explicitly blank client ID in Administration removes the saved ID. An omitted ID in the internal Initialization compatibility submission preserves it, and a blank replacement secret preserves the saved secret. ([REQ-AGENT-230](../../sdd/spec/setup.md#req-agent-230-administrator-cloudflare-oauth-client-configuration)). <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask -->

| KV key | Purpose |
|--------|---------|
| `setup:cloudflare_oauth_client_id` | Cloudflare OAuth client id (plain). |
| `setup:cloudflare_oauth_client_secret` | Cloudflare OAuth client secret (encrypted at rest; fail-closed without `ENCRYPTION_KEY`). |

**Client authentication method.** Codeflare exchanges the authorization code using **`client_secret_post`** (client id + secret in the form body) — Cloudflare's token endpoint supports it. The operator's OAuth Application must therefore be registered with `token_endpoint_auth_method = client_secret_post`.

For `invalid_client` symptoms, registration causes and remediation, see [Troubleshooting — Cloudflare OAuth](troubleshooting.md#connect-to-cloudflare-fails-with-401-invalid_client-even-after-re-saving--rotating-the-secret). Registration/exchange compatibility is owned by [REQ-AGENT-235 AC2/3](../../sdd/spec/agents.md#req-agent-235-cloudflare-oauth-storage-and-exchange-compatibility); this registration requirement does not establish live provider acceptance.

**Default scopes.** The connect URL carries a tier (minimal/recommended/advanced); the server maps it to the OAuth `scope` using **dot-notation scope IDs** from Cloudflare's OAuth catalog (`GET /client/v4/oauth/scopes` — e.g. `workers-scripts.admin`, `account-settings.read`, `ai.write`; **not** the colon-style API-token permission-group keys), always including `offline_access` for a refresh token, from the server-side catalog in `src/lib/oauth-scopes.ts`. For all default tiers to work, register the **Advanced superset**. The client must allow whatever scopes Codeflare requests.

For a per-scope dashboard display-name lookup (Cloudflare's picker shows descriptive names; the scope ID appears only after saving) and the `zone-access.write` vs `access.write` duplicate-label gotcha, see the [OAuth scope registration table](#cloudflare-api-token-user).

### Restrict Cloudflare OAuth accounts

In **Administration → Environment → Integrations → Cloudflare OAuth client**, enable **Restrict accounts selectable in Cloudflare Connect**, enter one 32-character Cloudflare account ID per line, then **Review changes → Apply change**. The account list is separate from custom scopes. Turn it off to allow selection of any account accessible to the grant. [REQ-SETUP-031](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) applies to all deployment modes.

With managed OAuth, users see only accounts approved by both their grant and the restriction. A grant with no allowed account leaves any saved connection untouched. Changes apply to account discovery and saved selection without revoking existing grants or restarting. If policy excludes the saved selection, status omits its account ID but the grant stays connected; choose another allowed account or reauthorize on Cloudflare. [REQ-SETUP-031 AC2](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) <!-- @impl: src/lib/cloudflare-token.ts::connectCloudflare --> <!-- @impl: src/lib/cloudflare-token.ts::getCloudflareConnectionStatus --> <!-- @impl: src/routes/cloudflare.ts::app.get('/status', -->

The selected account is a default for tools, not an API access boundary. Managed API calls use the owner's OAuth grant and can reach any account it authorizes. Explicit caller credentials, stored owner PATs, Cloudflare Access sign-in, and the administrator’s separate Browser Run connection are unaffected. [REQ-SETUP-031 AC3](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) <!-- @impl: src/cloudflare-browser-interceptor.ts::managedOwnerToken -->

### Custom integration OAuth scopes

In **Administration → Environment → Integrations**, open the Cloudflare OAuth client or select **OAuth App** in the GitHub settings. Turn on **Custom scope definition**, enter one scope per line, then use **Review changes → Apply change**. GitHub Apps use their registration permissions and do not offer the override. See [REQ-SETUP-030](../../sdd/spec/setup.md#req-setup-030-custom-integration-oauth-scopes). <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::CustomScopeFields -->

Use Cloudflare IDs such as `workers-scripts.admin` (`workers-scripts:admin` also works) and GitHub OAuth App scopes such as `read:user`. The Cloudflare OAuth client must allow each requested scope. Codeflare requests only the saved list: include `offline_access` yourself if Cloudflare token refresh is needed. Any features requiring omitted scopes may stop working after reconnect ([REQ-AGENT-313](../../sdd/spec/agents.md#req-agent-313-cloudflare-custom-oauth-scope-requests)). <!-- @impl: src/routes/cloudflare.ts::app --> <!-- @impl: src/routes/github.ts::app -->

Users go straight to the provider when they choose **Connect** or **Re-authorize**. Applying the setting does not modify existing grants. Turn off the toggle and apply to restore the default tier flow. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard -->

Selecting **GitHub App** without a complete registration can leave deployment OAuth in use. The GitHub editor reports the saved provider state, not your draft. If the fallback becomes active only after Apply, choose **Reload current settings**. <!-- @impl: src/routes/admin/configuration.ts::app -->

To clear saved GitHub scopes:

- With **OAuth App** selected, turn off **Custom scope definition**.
- With **GitHub App** selected, check **Reset custom OAuth scopes** if shown. It appears when the saved override is active or Administration cannot verify the provider. A complete GitHub App ignores the list.

In either case choose **Review changes → Apply change**. Existing grants are unchanged. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields -->

### GitHub Integration

The GitHub panel lets a connected user browse and clone their repositories and lets the in-session agent act with the user's GitHub permissions. The repo panel is available in Code across deployment modes whenever GitHub is enabled — there is no session-tier gate; it is the first browser in Code (the Connect card included until connected). Both modes show [GitHub Latest](terminal-and-ide.md#vibe-drawer-acceptance). **Connect/disconnect are decoupled from GitHub being enabled** — they are `authMiddleware`-only, reachable by any authenticated user independently of panel visibility; Guided Setup retains its existing flow and GitHub is not listed in Settings → Integrations ([REQ-GITHUB-007](../../sdd/spec/github.md#req-github-007-broaden-the-panel-gate-beyond-enterprise)). <!-- @impl: web-ui/src/components/settings/DeployKeysSection.tsx::DeployKeysSection -->

Connect uses the provider selected in Setup KV before deploy environment configuration ([REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage)). A complete KV-selected **OAuth App** therefore outranks an environment **GitHub App**. Within the environment fallback, a complete **GitHub App** pair takes precedence over the **OAuth App** pair. PAT is a stored user-token source, not a Connect provider. With neither provider configured the integration is unavailable; see [GitHub Integration](api-reference.md#github-integration) for the HTTP contract.

**Corporate GitHub sign-in.** Under **Administration → Environment → GitHub**, enter an optional HTTPS URL on the configured GitHub host. Use `/<slug>`, `/orgs/<slug>/sso`, or `/enterprises/<slug>/sso`. A slug starts with an ASCII letter or digit and contains only ASCII letters, digits, and hyphens. A trailing slash is optional. Do not include credentials, `?`, or `#`. Clear the field to restore the original flow ([REQ-GITHUB-337](../../sdd/spec/github.md#req-github-337-corporate-github-sign-in-configuration)).

In GitHub Latest, use **NOT CONNECTED CONNECT GITHUB**. For the full GitHub browser, use **Connect GitHub** or, only when a corporate sign-in URL is configured, the plug beside a connected account. Without that URL the plug disconnects GitHub; do not use it to sign in. <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> Open corporate sign-in in a new tab, then return and use the same control again. If already signed in, choose **Already signed in? Continue**. Use **Disconnect GitHub** to remove the current connection. Codeflare neither detects GitHub’s 404 nor changes the OAuth flow ([REQ-GITHUB-336](../../sdd/spec/github.md#req-github-336-dashboard-corporate-github-sign-in)). <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard -->

<a id="corporate-github-sign-in-escape-acceptance"></a>
**Corporate GitHub sign-in Escape acceptance.** With a sign-in URL configured, open GitHub Browser in Code. Enable **Preserve log** in the browser Network panel. Test both account states. Clear the Network log, tab to **Connect GitHub** (disconnected) or **Manage GitHub connection** (connected), then press Enter and confirm the sign-in dialog opens. On mobile, tablet, and desktop, check that the dialog is centered horizontally and vertically in the viewport, not in the panel. On a short viewport, confirm you can scroll inside the dialog to reach all its actions.

Press Escape. The dialog closes, the Dashboard stays visible, and focus returns to the opener. Verify no request to `/api/github/connect` or `/api/github/disconnect`. Repeat on mobile, tablet, and desktop with a keyboard. The component test checks event handling; this checks native dismissal ([REQ-GITHUB-336 AC2](../../sdd/spec/github.md#req-github-336-dashboard-corporate-github-sign-in)).

<a id="github-connect-provider-fallback"></a>
**GitHub Connect fallback.** A missing or unusable Setup registration permits the configured deployment fallback. This includes a decoded record without a usable string secret or a decryption failure with a configured key. A rejected KV read, including a JSON read of ciphertext without a key, stops resolution without fallback ([REQ-GITHUB-318 AC2](../../sdd/spec/github.md#req-github-318-runtime-selection-of-the-setup-github-provider)).

When a GitHub custom scope list is saved, Administration inspects the effective provider. If resolution errors, Administration reports it as unknown and keeps the list resettable ([REQ-SETUP-030 AC6–7](../../sdd/spec/setup.md#req-setup-030-custom-integration-oauth-scopes)). GitHub Setup reads do not rewrite legacy secrets; an explicit replacement is encrypted on save. Do not rotate the deployment's immutable `ENCRYPTION_KEY` to correct a credential error. <!-- @impl: src/lib/github-token.ts::getProviderFromKv -->

**Provider configuration (Initialization within Administration → KV; admin, any mode)** ([REQ-GITHUB-008](../../sdd/spec/github.md#req-github-008-enterprise-github-provider-configuration-via-setup)). The provider and credentials are configured in Initialization in **every** mode (originally enterprise-only; enterprise admins additionally have no GitHub-Actions/Cloudflare-secret access). An admin picks GitHub App or OAuth App and enters the client ID (stored plain) and client secret (stored encrypted) under dedicated KV keys. Codeflare resolves Setup KV first in every mode, using the [Connect fallback rules](#github-connect-provider-fallback). Separate key pairs per provider mean switching providers preserves the other's credentials.

Saving an explicitly blank client ID in Administration removes the saved ID. An omitted ID in the internal Initialization compatibility submission preserves it. A blank replacement secret keeps the saved secret; a secret submitted with no `ENCRYPTION_KEY` is rejected (`400`) rather than written in plaintext. `GET /api/setup/prefill` echoes the provider type, both client IDs, and a per-provider `…ClientSecretSet` flag, never the secret. Presence masking and blank-secret preservation match the admin-global Browser Rendering token; that token retains its distinct AD32 optional-key posture ([REQ-BROWSER-007](../../sdd/spec/browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)).

| KV key | Purpose |
|--------|---------|
| `setup:github_provider_type` | `'app'` or `'oauth'` — the selected provider (plain). |
| `setup:github_app_client_id` / `setup:github_app_client_secret` | GitHub App credentials (id plain, secret encrypted). |
| `setup:github_oauth_client_id` / `setup:github_oauth_client_secret` | OAuth App credentials (id plain, secret encrypted). |

The env-var pairs below are available in any mode under the [Connect fallback rules](#github-connect-provider-fallback):

| Variable | Purpose | Default | Required | Consumed by | Implements |
|----------|---------|---------|----------|-------------|------------|
| `GITHUB_APP_CLIENT_ID` | GitHub App client ID (non-secret). Preferred deployment fallback when both this ID and `GITHUB_APP_CLIENT_SECRET` are set. | - | no | wrangler.toml `[vars]` | [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage) |
| `GITHUB_APP_CLIENT_SECRET` | GitHub App client secret. Pairs with `GITHUB_APP_CLIENT_ID` for the code-for-token exchange. Deployment fallback. | - | no | Wrangler secret (never in wrangler.toml) | [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage) |
| `GITHUB_HOST` | Web host for OAuth authorize/token. Override only for GitHub Enterprise Server-style hosts. | `github.com` | no | wrangler.toml | [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage) |
| `GITHUB_API_HOST` | REST API host. Override paired with `GITHUB_HOST`. | `api.github.com` | no | wrangler.toml | [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage) |

**OAuth callback domain** ([REQ-AUTH-002](../../sdd/spec/authentication.md#req-auth-002-saas-mode-uses-direct-github-oauth), [REQ-AUTH-021](../../sdd/spec/authentication.md#req-auth-021-onboarding-mode-sign-in-choices-and-access-request-flow)): `OAUTH_CLIENT_ID` selects Direct GitHub OAuth for SaaS login and onboarding `/login` sign-in. A classic GitHub OAuth App allows one callback URL, so each deployment domain needs its own App with `https://<domain>/auth/github/callback`; sharing an App redirects users to the registered domain.

When no complete Setup provider or deployment GitHub App pair resolves, [Connect falls back](#github-connect-provider-fallback) to `OAUTH_CLIENT_ID` and `OAUTH_CLIENT_SECRET`. This can share the sign-in OAuth app registration, but the grants are separate: Connect renews its stored grant, and sign-in refreshes only its callback-local grant. See [REQ-GITHUB-001](../../sdd/spec/github.md#req-github-001-github-token-capture-and-storage) and [Onboarding variables](#onboarding-variables-and-secrets).

**Token storage.** GitHub saves access, source and optional refresh/expiry metadata in the bucket-scoped `deploy-github:<bucket>` record. The old shared record is not a GitHub fallback. Only credentials still in the retired shared record need a new GitHub connection (or PAT entry outside Enterprise); Cloudflare needs no reconnect. Explicit saves use configured encryption or the accepted plaintext fallback. Grants without a recorded expiry are not renewed. The encryption key remains immutable. <!-- @impl: src/lib/github-token.ts::storeGithubConnection --> <!-- @impl: src/lib/github-token.ts::resolveGithubToken -->

**OAuth App expiration.** GitHub can issue refresh metadata on new authorizations when [expiring tokens are enabled or requested](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#expiring-access-tokens). Upgrading requires no app setting change or replacement of a working grant. Codeflare cannot renew an existing grant without saved refresh metadata. <!-- @impl: src/lib/github-token.ts::OAuthAppProvider -->

Cutover does not revoke old tokens. Cloudflare writes preserve still-stored legacy App/OAuth grants for strict [admin offboarding](authentication.md#offboarding-handoff), which attempts provider revocation and retains unresolved grants for retry. These tokens never authenticate Codeflare requests. See [REQ-AUTH-026 AC3](../../sdd/spec/authentication.md#req-auth-026-admin-user-offboarding). <!-- @impl: src/lib/deploy-credentials.ts::clearLegacyCloudflareKeys --> <!-- @impl: src/lib/github-token.ts::revokeLegacyGithubConnection -->

**Container transport** ([REQ-GITHUB-006](../../sdd/spec/github.md#req-github-006-other-mode-container-transport)). Only a claimed fresh non-Enterprise launch resolves an expiry-bearing OAuth App grant; repeat or unclaimed Start does not renew it. An unavailable GitHub grant or a bearer that expires before native startup leaves the session without `GH_TOKEN`. Omission does not undo a saved rotation. PAT, non-expiring OAuth, and GitHub App startup paths are unchanged. <!-- @impl: src/container/index.ts::launchSession -->

Enterprise starts with a connected GitHub credential receive the non-secret `GH_TOKEN` placeholder `codeflare-enterprise` (a code constant, **not** a configured value). Unconnected starts receive no `GH_TOKEN`. The real token stays out of the container and is injected at egress; see [Security](security.md) and [Architecture](architecture.md).

The Cloudflare container credential slot is `CLOUDFLARE_API_TOKEN`, paired with `CLOUDFLARE_ACCOUNT_ID`. OAuth uses `CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER` = `codeflare-oauth`; managed enterprise Browser Rendering uses `ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER` = `codeflare-enterprise`. These are code constants, not operator-supplied secrets. In Enterprise, this environment account remains Browser Run metadata, not the selected owner integration account; use the authorized account explicitly in management API requests. For these placeholder-bearing OAuth/enterprise paths, real credentials stay at the owning Worker boundary ([REQ-AGENT-078](../../sdd/spec/agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary), [REQ-BROWSER-008](../../sdd/spec/browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)).

OAuth agent TLS trust uses the platform-mounted `/etc/cloudflare/certs/cloudflare-containers-ca.crt` (`CF_OAUTH_CA_SRC`), including the intercepted API and Gateway hosts. It does not disable certificate validation; `SELF_SIGNED_CERT_IN_CHAIN` is the failure this trust preparation avoids ([REQ-AGENT-078](../../sdd/spec/agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary) AC6).

**Provider registration permissions** (set at app registration, not via config). Every default OAuth App tier includes `gist` and `read:user`; its remaining `scope` values are derived from the selected tier (default `repo gist read:org workflow read:user`; see [REQ-GITHUB-007](../../sdd/spec/github.md#req-github-007-broaden-the-panel-gate-beyond-enterprise) and [REQ-GITHUB-013](../../sdd/spec/github.md#req-github-013-connected-github-tokens-grant-gist-access)). GitHub OAuth App and GitHub App registration, including the internal-App requirement for EMU, are maintained in [GitHub Connect provider registration](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/integrations/github-provider.md).

### GitHub provider credential acceptance

Use only separately authorized existing provider configurations and negative states. Switch the selected provider and verify both saved client IDs remain available; a blank secret must preserve its logical value and prefill must expose presence only. A replacement without an encryption key must fail. For an existing decryption failure with a key configured, verify only a valid configured environment fallback can resolve. A rejected KV read instead fails resolution without falling back. Do not create these states by rotating the immutable key, corrupting credentials or exporting secrets. Missing states block execution, not method definition.

## Onboarding mode

Onboarding mode (`ONBOARDING_LANDING_PAGE` = active) serves the public waitlist landing and the integrated `/login` sign-in, adding the following on top of Default mode. The OAuth sign-in secrets and Resend email are shared with SaaS mode.

### Onboarding variables and secrets

The activation flag, GitHub Actions secret inventory, email settings, and operator setup steps are maintained in [Onboarding and SaaS modes](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/onboarding-and-saas.md). This public lane intentionally retains behavior and REQ backlinks without duplicating non-default deployment configuration.

### SEO / Discoverability

No environment variable governs the discoverability documents ([REQ-LANDING-003](../../sdd/spec/landing.md#req-landing-003-landing-social-share-and-search-metadata)); these are operator-facing constants and assets, called out here because a fork or alternate-domain deployment must know they exist.

- **Canonical origin**

    Production uses `https://codeflare.ch` even when the pages are served on staging. For a fork with a different public domain, update `CANONICAL_ORIGIN` in `src/lib/seo.ts`, `landing/astro.config.mjs`, the metadata in `landing/src/layouts/BaseLayout.astro` and `landing/src/pages/{index,privacy,login}.astro`, and both expected URLs in `landing/scripts/discovery.mjs`. The build rejects mismatched canonicals. Check that the source links in `index.md`, `landing/privacy/index.md` and `llms-full.txt` under `web-ui/dist/` match the new homepage and privacy sitemap URLs.
- **OG / social-share image** — served as a static asset from `web-ui/public/og.png` (1200x630) at `/og.png`, with the editable source at `web-ui/public/og.svg`. Replace these to customise the social-share card.
- **Mode gating** — the root documents are served only when the public marketing landing is active (SaaS or onboarding mode).

    With neither public flag active, Default and Enterprise-only deployments return disallow-all `robots.txt` and 404 sitemap/llms. The predicate is SaaS OR onboarding, with no independent Enterprise override: combining Enterprise with either public flag can expose marketing/discovery documents. These documents exclude protected app routes and do not expose user data; they do not grant application access.

## SaaS mode

SaaS mode (`SAAS_MODE` = active) adds a custom login page, GitHub-OAuth auto-provisioning, and admin approval on top of Default mode. It reuses the OAuth sign-in secrets and Resend email from [Onboarding mode](#onboarding-variables-and-secrets).

### SaaS variables and secrets

The activation flag, OAuth, billing, email, identity-provider, and environment configuration are maintained in [Onboarding and SaaS modes](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/onboarding-and-saas.md). This public lane intentionally does not duplicate the SaaS deployment matrix.

## Enterprise mode

Enterprise mode (`ENTERPRISE_MODE` = active) forces all users to the unlimited tier and Pro mode, authenticates via Cloudflare Access, and routes agent LLM traffic through the customer's AI Gateway via outbound interception, adding the following on top of Default mode.

In requirement prose, the Enterprise-mode binding or flag names `ENTERPRISE_MODE`; each clause retains its stated presence (`set`/`unset`) or explicit `active` condition.

### Enterprise mode variables

The enterprise activation flag, GitHub Environment layout, worker naming, account overrides, and dynamic-route setup are maintained in the [Enterprise deployment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md). Runtime behavior remains below and in the canonical Setup, Models & Routing, Authentication, Subscription, Security, Agents and Storage specifications.

### Enterprise Mode Secrets (optional)

The AI Gateway fallback-secret inventory, required token permissions, and deployment procedure are maintained in the [Enterprise deployment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md). This public lane intentionally does not duplicate non-default deployment credentials.

### Enterprise Mode Runtime Configuration

KV values written by the setup wizard that can be changed without redeploying the Worker. Unlike `ENTERPRISE_MODE` (deploy-time), these are operator-configurable at runtime. Most are non-sensitive preferences containing no credentials; the exception is the AI Gateway token (`setup:aig_token`, [REQ-ENTERPRISE-017](../../sdd/spec/setup.md#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard)), stored encrypted and never returned to the browser. Routine changes use the owning Administration section, not first-run provisioning.

| KV key | Purpose | Set via |
|--------|---------|---------|
| `setup:enterprise_access_group` | Comma/newline-separated list of Cloudflare Access group names/ids (any-of gate). When set, unknown-user JIT provisioning admits members of the union of user-access and admin groups (non-members: 403); matched groups are forwarded to AI Gateway metadata. See [details](#enterprise-access-group-configuration) below. | Setup wizard → KV (re-run setup to change; no redeploy) |
| `setup:enterprise_admin_access_group` | Comma/newline-separated Cloudflare Access group names/ids granting admin (Setup / user-administration) access, parallel to the email-based Admin Users list. Resolved live per-request in `requireAdmin` (never the hot auth path); excluded from per-group routing. See [details](#admin-access-group-configuration). | Setup wizard → KV (re-run setup to change; no redeploy) |
| `setup:dynamic_routes` | JSON string array of Dynamic Route handles; routine Administration discovers them from AI Gateway before Apply, and the interceptor maps each to `dynamic/<name>` for container agents. | Setup first-run or Administration AI Routing → KV (no redeploy) |
| `setup:native_ai_targets` | Enterprise-only versioned native-target document containing Worker-owned native/custom target identity under [REQ-ENTERPRISE-053](../../sdd/spec/models-and-routing.md#req-enterprise-053-native-target-identity-and-document), plus profile, lifecycle, and verification state. See [Native provider targets](#native-provider-targets). | Administration AI Routing → KV (no redeploy) |
| `setup:default_route` | JSON `{route, reasoning}` compatibility/configuration mirror, not an unconditional runtime default. Runtime selects the first matching configured group policy or explicitly enabled fallback from verified configuration, then filters eligibility and resolves a default inside that policy. Missing policy yields an empty catalog; it never grants the first global catalog route. | Setup first-run or Administration AI Routing → KV (no redeploy) |
| `setup:route_context_windows` | JSON map of each route's positive context window, for example `{ "development": 262144 }`. See [route model settings](#route-model-settings). | Administration → KV (no redeploy) |
| `setup:reasoning_configuration` | Bounded JSON document containing immutable custom profile revisions and exact route/leg profile references. Built-ins remain code-owned. | Administration preview/Apply → KV (no redeploy) |
| `setup:group_routing` | Optional JSON map `{ [group]: { routes: string[], defaultRoute, reasoning, allowPersonalPiProviders?: boolean } }` of many-to-many per-Access-group route policies. | Setup first-run or Administration AI Routing → KV (no redeploy) |
| `setup:strict_egress` | Enterprise only: Strict Gateway Egress on/off toggle (`'active'`/`'inactive'`, **default OFF**). | Setup wizard → KV (re-run setup to change; no redeploy) |
| `setup:downloads_disabled` | Enterprise only: view-only-storage toggle (`'active'`/`'inactive'`, **default OFF**). | Setup wizard → KV (re-run setup to change; no redeploy) |
| `setup:active_agents` | Enterprise only: JSON array of the active coding agents users can pick at session creation (subset of the gateway-capable `{copilot, pi}`, minimum one; `bash` always selectable). **Absent/invalid ⇒ all capable agents active.** | Setup wizard → KV (re-run setup to change; no redeploy) |
| `setup:aig_gateway_url` | Enterprise-only non-secret AI Gateway address in either supported URL form. Wizard-first source with `AIG_GATEWAY_URL` as fallback ([REQ-ENTERPRISE-314](../../sdd/spec/models-and-routing.md#req-enterprise-314-effective-ai-gateway-credentials)). | Setup wizard or Administration → KV |
| `setup:aig_gateway_id` | Enterprise only: the non-secret AI Gateway name required with the account API URL under [REQ-ENTERPRISE-017](../../sdd/spec/setup.md#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard). It is used for Dynamic Route management paths and the `cf-aig-gateway-id` inference header. Legacy URLs carry this name in the URL and do not need the separate value. | Administration → KV |
| `setup:aig_token` | Enterprise only: the AI Gateway token, **encrypted at rest** (kv-crypto, AAD bound to the key), masked on prefill, and preserved on blank under [REQ-ENTERPRISE-062](../../sdd/spec/setup.md#req-enterprise-062-ai-gateway-setup-persistence-boundaries). | Setup wizard → KV (re-run setup to change; no redeploy) |

Additional details:

<a id="route-model-settings"></a>
**Route model settings:** Administration discovers route names from the configured Gateway, then saves an exact executable profile revision and positive context window. UI and server use `DEFAULT_ROUTE_CONTEXT_WINDOW = 256000` for a new or reset route. The Worker-held token needs Workers AI, AI Gateway Run and AI Gateway Read for the covered inference/inventory surfaces. [Models & Routing](models-and-routing.md#identity-and-executable-contracts) owns immutable compatibility and legacy-migration authority; [REQ-ENTERPRISE-022](../../sdd/spec/models-and-routing.md#req-enterprise-022-per-route-context-windows-for-dynamic-routes) owns context windows.

The sixteen immutable built-ins include the revision-1 profiles `openai-gpt-chat-tools-reasoning`, `openai-gpt-chat-tools-off`, `workers-ai-gemma-thinking`, `workers-ai-kimi-k-thinking`, `workers-ai-glm-thinking`, `codeflare-inference-mesh-binary-thinking`, `native-google-ai-studio-compat`, `native-openai-compat`, `native-codeflare-inference-mesh-compat`, and `bedrock-anthropic-compat`, plus six Bedrock profiles: `dynamic-bedrock-anthropic-provider-default` (revision 1), `bedrock-anthropic-native-provider-default` (revision 1), `bedrock-anthropic-native-sonnet` (revision 1), `bedrock-anthropic-native-opus-stream` (revision 1), `bedrock-anthropic-native-opus-invoke` (revision 1), and `bedrock-anthropic-native-opus-auto` (revision 2). Exact revisions/hashes remain profile-specific; catalog presence is not target verification ([REQ-ENTERPRISE-031 AC1/3](../../sdd/spec/models-and-routing.md#req-enterprise-031-enterprise-pi-capability-profile-administration)). The catalog also exposes exactly four nonassignable notices: GPT-OSS tool replay, the older unadapted Gemini Chat Completions path, GPT-6 Astra tools, and Responses-required behavior. <!-- @impl: src/lib/reasoning-profiles.ts::BUILT_IN_REASONING_PROFILES --> <!-- @impl: src/lib/reasoning-profiles.ts::COMPATIBILITY_NOTICES -->

Custom revisions use only the `ai-gateway-chat-completions` ingress and literal string, finite-number, boolean, or null writes. The document is limited to 256 KiB, 32 custom IDs, and 64 retained revisions; IDs are 64 characters, names 128, descriptions/operator notes/limitations 512, with at most 16 limitations. Each distinct level permits at most 16 removal paths and 16 writes; paths are 128 characters and four object-key segments with no array indexing, protected request roots, or transport/provider controls. Scalar strings are limited to 256 characters and each revision retains at most 20 sanitized validation/evidence summaries. Validation rejects rather than truncates. Revisions are hash-addressed and immutable; referenced revisions cannot be disabled or collected.

<a id="native-provider-targets"></a>
**Native provider targets:** [Models & Routing](models-and-routing.md#identity-and-executable-contracts) owns exact identifiers, provider-binding selection, validation, context limits, immutable profiles, opaque handles and verification authority. Administration owns the draft/review/Save workflow and its persisted projection, including [REQ-ENTERPRISE-061](../../sdd/spec/setup.md#req-enterprise-061-native-target-administration-projection). Detection alone never enables a target.

Administration labels configured rows and Access choices as `Dynamic Route - <route name>` or `Native Route - <provider> - <exact model>`. Built-in compatibility profiles use the same category prefix followed by provider and supported model family, while stored route names, target handles, and profile references remain unchanged. ([REQ-ENTERPRISE-064](../../sdd/spec/setup.md#req-enterprise-064-route-and-compatibility-profile-presentation))

Configuration saves exact target/profile/default selections; those selections do not invent backend controls or proof. Saved targets remain visible in **Native routes** when their provider is missing or inventory is unavailable. After switching gateways, use **Remove** on targets that no longer belong there; this clears the target and its access references from the draft. Changes take effect only after **Confirm Save**. [Models & Routing](models-and-routing.md#reasoning-and-model-publication) owns complete reasoning translation and public model labels, including Provider-default choices and next-start publication. Its [native replay and delivery contract](models-and-routing.md#native-replay-and-delivery) owns signed replay, incomplete-tool recovery, transport and fixture-only verification limits. <!-- @impl: src/lib/reasoning-profiles.ts::BUILT_IN_REASONING_PROFILES --> <!-- @impl: src/llm-interceptor.ts::LlmInterceptor -->

`setup:reasoning_configuration` atomically contains custom revisions and exact route assignments. Built-ins remain in code, and `setup:route_context_windows` remains a separate numeric map. Each assignment may retain active-route version, leg provenance/evidence, and a common mapping, but runtime always uses its one `activeProfile`: AI Gateway chooses conditional/fallback legs only after translation.

Administration checks exact profile, Gateway and inventory authority before confirmed Save; client evidence flags and legacy migration proposals grant nothing. [Models & Routing](models-and-routing.md#exact-target-and-exercised-backend-authority) owns saved authority, observed-path warnings and complete common-mapping evidence. Routine editing retains revision conflicts and explicit confirmation.

**`setup:group_routing`:** JSON map `{ [group]: { routes: string[], defaultRoute, reasoning, allowPersonalPiProviders?: boolean } }` of per-Access-group policies. The first matching configured policy wins before eligibility filtering; an empty sanctioned-route policy denies sanctioned Gateway access rather than falling through. Independently granted personal-provider permission remains default off and requires current human/session/policy authorization. Unmatched users receive only the explicitly enabled `reasoningConfiguration.fallbackRouting` subset, or no routes when fallback is disabled or absent. Administration retains empty deny policies until explicit removal and can save a checked gateway connection or complete disabled provider drafts before any route policy exists. [Legacy Setup](../../sdd/spec/setup.md#req-enterprise-319-setup-per-group-route-configuration) still validates group membership, catalog subsets and defaults; it does not redefine retained Environment deny policies. See [REQ-ENTERPRISE-013](../../sdd/spec/models-and-routing.md#req-enterprise-013-per-group-dynamic-routing), [REQ-ENTERPRISE-044](../../sdd/spec/setup.md#req-enterprise-044-enterprise-pi-minimum-save-and-access-policies), [REQ-ENTERPRISE-098](../../sdd/spec/setup.md#req-enterprise-098-enterprise-pi-access-policy-resolution), and [REQ-ENTERPRISE-066](../../sdd/spec/setup.md#req-enterprise-066-native-provider-draft-persistence-before-access).

**`setup:strict_egress`:** Enterprise only: Strict Gateway Egress on/off toggle (`'active'`/`'inactive'`, **default OFF for a successfully read absent key**). When ON, direct-internet and Browser API REST/CDP traffic uses the Workers VPC `EGRESS` binding → the account's Cloudflare Gateway; only own R2 and unrelated own-account Cloudflare API paths retain the generic direct exemption, while LLM routing retains its separate direct interceptor ([AD86](../decisions/README.md#ad86-platform-native-cloudflare-primitives-bypass-strict-gateway-egress-only-direct-internet-egress-takes-cf1network)); **fails closed** (503) for direct-internet and Browser REST/CDP when the binding is unbound, without direct or alternate-identity retry.

Rollback may flip it OFF only while managed-resource policy is mutable; transition protected policy to mutable in the same Setup update or beforehand ([REQ-SETUP-016](../../sdd/spec/setup.md#req-setup-016-managed-resource-policy-safety)). Mechanics + the `developers.cloudflare.com` allowlist note (for the bundled CF skills' retrieval) in [security.md](./security.md#strict-gateway-egress-enterprise-mode) + [deployment.md](./deployment.md#strict-gateway-egress-enterprise-mode); Setup contract in [REQ-ENTERPRISE-310](../../sdd/spec/setup.md#req-enterprise-310-configure-strict-gateway-egress) and runtime policy in [REQ-ENTERPRISE-016](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress).

Policy resolution is separate from binding availability: non-Enterprise deployments stay OFF without accessing KV; Enterprise startup stays OFF only for a confirmed absent key or explicit `inactive`. Rejected reads, a missing KV binding and malformed values select strict transport without throwing or permitting a direct fallback. A subsequently unavailable `EGRESS` binding still denies the routed request as described above. <!-- @impl: src/lib/controller-egress.ts::hasStrictGatewayEgress -->

**`setup:downloads_disabled`:** Enterprise only: view-only-storage toggle (`'active'`/`'inactive'`, **default OFF**). When ON, the storage download route blocks attachment downloads and permits inline requests only for filename-extension-allowlisted text/source/image/PDF types (HTML is served as text). Allowed inline requests still transfer underlying object bytes: this is intentional view-only presentation, not content scanning, archive-signature validation or a universal bulk-exfiltration prohibition. Missing/inactive policy and policy-read failures allow downloads; the policy resolver fails open. Enforced **server-side**; the Storage Panel keeps download controls visible, blocked-looking and tappable; a verified view-only policy shows the administrator-disabled notice instead of fetching (UX only; see [entry-time policy verification](storage-and-sync.md#enterprise-download-policy-on-entry)). Upload/delete unaffected. Setup persistence in [REQ-ENTERPRISE-309](../../sdd/spec/setup.md#req-enterprise-309-configure-view-only-storage), enforcement in [REQ-ENTERPRISE-019 AC1](../../sdd/spec/storage.md#req-enterprise-019-view-only-storage-download-disable), off/read-failure compatibility in [REQ-ENTERPRISE-305 AC1/2](../../sdd/spec/storage.md#req-enterprise-305-view-only-policy-off-state-and-read-failure-compatibility); status codes in [api-reference.md](./api-reference.md#storage-r2-file-browser); mechanics in [security.md](./security.md#view-only-storage-enterprise-anti-exfil).

**`setup:aig_gateway_url`:** Administration accepts the legacy gateway form `https://gateway.ai.cloudflare.com/v1/<account_id>/<gateway_id>/`, with an optional `/compat` suffix normalized away, and the account API form `https://api.cloudflare.com/client/v4/accounts/<account_id>/`. For account API URLs, only `/ai`, `/ai/run`, `/ai/v1`, `/ai/v1/chat/completions`, `/ai/v1/responses`, `/ai/v1/messages`, and `/ai/v1/models` suffixes are accepted and removed; all other suffixes are rejected. Editing equivalent coordinates or a replacement token retains saved native-only policy authority in the draft through Check connection so Review changes remains available; preview rebinds proof only when resolved gateway coordinates, provider configuration, target identity, and profile remain unchanged. ([REQ-ENTERPRISE-057](../../sdd/spec/setup.md#req-enterprise-057-ai-gateway-connection-rotation), [REQ-ENTERPRISE-065](../../sdd/spec/models-and-routing.md#req-enterprise-065-native-verification-credential-rebinding)) <!-- @impl: src/lib/ai-gateway-management.ts::parseGatewayUrl -->

**`setup:aig_token`:** Enterprise only: the AI Gateway token, **encrypted at rest** (kv-crypto, AAD bound to the key), masked on prefill, no-clobber on blank. Wizard-first, with the deploy-time `AIG_TOKEN` secret as a fallback. It must carry Workers AI for REST inference, AI Gateway Run for compat inference, and AI Gateway Read for automatic route listing and active-version inventory. Read only via `getAigConfig`; never returned to the browser, never injected into the container ([REQ-ENTERPRISE-017](../../sdd/spec/setup.md#req-enterprise-017-ai-gateway-configured-in-the-setup-wizard)).

**`setup:active_agents`:** Enterprise only: JSON array of the coding agents users can pick when starting a new session, chosen in the Setup wizard's Coding Agents section (`configure_active_agents` step). It is enforced identically on the dashboard New Session dialog and GitHub clone picker. The selectable universe intersects build-installed `CODING_AGENTS` with gateway-capable agents (`copilot`, `pi` — [AD74](../decisions/README.md#ad74-enterprise-llm-transport-on-the-ai-gateway-rest-api) excludes Claude Code); `bash` is always selectable and never stored. An absent or invalid value resolves to all installed capable agents.

Session creation and `lastAgentType` writes enforce that intersection. An omitted agent selection uses the first selectable coding agent, or `bash` when the intersection contains no coding agent. Existing sessions survive later wizard deactivation while their CLI remains installed, but an image that omits their CLI rejects start. The wizard contract is [REQ-ENTERPRISE-025](../../sdd/spec/setup.md#req-enterprise-025-active-coding-agents-configured-in-the-setup-wizard); build selection is [REQ-OPS-038](../../sdd/spec/operations.md#req-ops-038-build-selected-coding-agent-clis), and runtime enforcement is [REQ-AGENT-123](../../sdd/spec/agents.md#req-agent-123-installed-agent-runtime-availability).

The [container-hint/CA-shell](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) and [route-window](../../sdd/spec/models-and-routing.md#req-enterprise-022-per-route-context-windows-for-dynamic-routes) suites cover controlled environment output, shell configuration, wizard/store and projection contracts, not current-head execution, platform TLS or actual agent startup. [Platform credential delivery](../../sdd/spec/models-and-routing.md#req-enterprise-092-mode-scoped-platform-credential-delivery) remains distinct from Gateway mediation and permitted human authentication; default-off clearing and permitted owner-auth retention are separately covered under the existing human/Operator contracts. Named evidence does not certify a fresh deployment.

### Container Environment (enterprise routing and shared CA trust)

| Variable | Purpose | Default | Required | Consumed by | Implements |
|----------|---------|---------|----------|-------------|------------|
| `NODE_EXTRA_CA_CERTS` | Enterprise and non-Enterprise CA-present OAuth startup: path to the Cloudflare containers CA cert so Node-based agents (Copilot, Pi) trust the platform-intercepted TLS. Prepended to `.bashrc` by `entrypoint.sh` so login-shell PTYs inherit it (a process-only export does not reach the agents). | (unset when trust preparation does not run) | no | `entrypoint.sh` (enterprise or CA-present OAuth block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) |
| `SSL_CERT_FILE` | Enterprise and non-Enterprise CA-present OAuth startup: path to the system CA bundle (`/etc/ssl/certs/ca-certificates.crt`) so OpenSSL/Python pick up the containers CA after `update-ca-certificates`. Prepended to `.bashrc`. | (unset when trust preparation does not run) | no | `entrypoint.sh` (enterprise or CA-present OAuth block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) |
| `REQUESTS_CA_BUNDLE` | Enterprise and non-Enterprise CA-present OAuth startup: same path as `SSL_CERT_FILE`; consumed by Python `requests` to override its bundled CA. Prepended to `.bashrc`. | (unset when trust preparation does not run) | no | `entrypoint.sh` (enterprise or CA-present OAuth block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) |
| `COPILOT_PROVIDER_BASE_URL` | Enterprise only: Copilot BYOK base URL (`https://api.openai.com/v1`, intercepted → gateway). Prepended to `.bashrc` so the copilot PTY inherits it; absent ⇒ Copilot ignores the gateway and falls back to a GitHub login. | (unset off-enterprise) | no | `entrypoint.sh` (enterprise block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC3 |
| `COPILOT_PROVIDER_API_KEY` | Enterprise only: non-secret placeholder credential (`codeflare-enterprise`) that puts Copilot in BYOK/API mode; the interceptor strips it and stamps gateway auth. Prepended to `.bashrc`. | (unset off-enterprise) | no | `entrypoint.sh` (enterprise block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC3 |
| `COPILOT_MODEL` | Enterprise only: resolved `ENTERPRISE_DEFAULT_ROUTE` handle Copilot sends (opaque for a Native Route default); the `LlmInterceptor` resolves the authorized Dynamic or Native route on egress without exposing gateway credentials ([REQ-ENTERPRISE-007](../../sdd/spec/models-and-routing.md#req-enterprise-007-gateway-route-pinning)). Prepended to `.bashrc`. | (unset off-enterprise) | no | `entrypoint.sh` (enterprise block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC3 |
| `COPILOT_PROVIDER_MAX_PROMPT_TOKENS` | Enterprise prompt budget advertised to Copilot. Dynamic Route defaults use `920000`; native defaults use the configured context minus the `16384` output reserve. | (unset off-enterprise) | no | `entrypoint.sh` (enterprise block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC3, [REQ-ENTERPRISE-320](../../sdd/spec/models-and-routing.md#req-enterprise-320-copilot-native-model-publication) AC2 |
| `COPILOT_PROVIDER_MAX_OUTPUT_TOKENS` | Enterprise output budget advertised to Copilot: `128000` for Dynamic Route defaults and `16384` for native defaults. | (unset off-enterprise) | no | `entrypoint.sh` (enterprise block) → `.bashrc` | [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC3, [REQ-ENTERPRISE-320](../../sdd/spec/models-and-routing.md#req-enterprise-320-copilot-native-model-publication) AC2 |
| `ENTERPRISE_ROUTE_CATALOG` | Enterprise-only JSON route-name list. Pi exposes each route through `/model`; credentials and gateway details stay outside the container. The interceptor maps each slash-free handle to its dynamic gateway route. Pi's custom provider disables OpenAI's `developer` role so the managed prompt uses the `system` role supported across dynamic-route backends. | (unset off-enterprise or empty catalog) | no | `entrypoint.sh` (enterprise block) | [REQ-ENTERPRISE-012](../../sdd/spec/setup.md#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC1, [REQ-ENTERPRISE-032](../../sdd/spec/models-and-routing.md#req-enterprise-032-enterprise-pi-route-selection-and-runtime-translation) AC1 |
| `ENTERPRISE_DEFAULT_ROUTE` | Enterprise only: the default route name (`state._defaultRoute`; unset ⇒ first catalog route). `entrypoint.sh` sets Copilot's `COPILOT_MODEL` and pins managed-only Pi. When personal providers are permitted, managed Pi uses it for implicit fresh launches without overwriting saved preferences ([REQ-ENTERPRISE-089](../../sdd/spec/models-and-routing.md#req-enterprise-089-human-native-pi-startup)). | (unset off-enterprise or no default) | no | `entrypoint.sh` (enterprise block) | [REQ-ENTERPRISE-012](../../sdd/spec/setup.md#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC1 |
| `ENTERPRISE_DEFAULT_REASONING` | Enterprise only: the default route's reasoning grade (e.g. `medium`, `off`; `state._defaultReasoning`). Managed-only Pi writes an explicit grade to `defaultThinkingLevel`, or removes the saved override for a provider-default route. Managed launch with personal providers applies an explicit grade only to an implicit fresh launch ([REQ-ENTERPRISE-089](../../sdd/spec/models-and-routing.md#req-enterprise-089-human-native-pi-startup)). | (unset off-enterprise or no reasoning configured) | no | `entrypoint.sh` (enterprise block) | [REQ-ENTERPRISE-012](../../sdd/spec/setup.md#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC1 |
| `ENTERPRISE_ROUTE_CONTEXT_WINDOWS` | Enterprise only: JSON `{route: tokens}` per-route context windows (`state._routeContextWindows`, fanned when enterprise AND non-empty). `entrypoint.sh` sets each Pi `models.json` `contextWindow` from it, defaulting absent routes to `256000` so Pi avoids its built-in 128k fallback. | (unset off-enterprise or empty map) | no | `entrypoint.sh` (enterprise block) | [REQ-ENTERPRISE-022](../../sdd/spec/models-and-routing.md#req-enterprise-022-per-route-context-windows-for-dynamic-routes), [REQ-ENTERPRISE-005](../../sdd/spec/models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) AC1, [REQ-ENTERPRISE-032](../../sdd/spec/models-and-routing.md#req-enterprise-032-enterprise-pi-route-selection-and-runtime-translation) AC1 |
| `ENTERPRISE_ROUTE_REASONING_LEVELS` | Enterprise-only JSON map of each allowed route to the canonical levels supported by its active profile. `entrypoint.sh` emits every allowed slash-free route into Pi `models.json`; `/model` can select an authorized listed route; startup selection follows [REQ-ENTERPRISE-089](../../sdd/spec/models-and-routing.md#req-enterprise-089-human-native-pi-startup). | (unset off-enterprise or empty map) | no | Worker → DO → `entrypoint.sh` | [REQ-ENTERPRISE-032](../../sdd/spec/models-and-routing.md#req-enterprise-032-enterprise-pi-route-selection-and-runtime-translation) |

Additional details:

**Copilot token budgets:** Enterprise advertises route-dependent limits so the custom model handle does not fall back to built-in defaults. A Dynamic Route default uses a `920000` prompt budget and `128000` output budget for gpt-5.5. An opaque native default uses a `16384` output cap and a prompt budget equal to its configured context minus that reserve. Values are prepended to `.bashrc` under [REQ-ENTERPRISE-320 AC2](../../sdd/spec/models-and-routing.md#req-enterprise-320-copilot-native-model-publication).

### Enterprise Access Group Configuration

`setup:enterprise_access_group` accepts a comma- or newline-separated list of Cloudflare Access group names or IDs. For an **unknown verified user**, a nonempty user-access list enables JIT admission against the union of user-access and admin groups: any match admits; no match or failed membership lookup returns 403 without provisioning. An empty user-access list leaves this additional gate off, even when admin groups exist. Existing saved users instead retain their durable role/entitlement fields with request-time Enterprise overrides; this JIT gate is not an ongoing group-revocation guarantee. Access authentication and active-user authorization still apply. <!-- @impl: src/lib/access.ts::resolveOrProvisionEnterpriseUser -->

Every matched group from the configured `setup:enterprise_access_group` user-access list is forwarded to the customer's AI Gateway as a `cf-aig-metadata.group_<sanitized>_<hash>=1` tag (alongside `cf-aig-metadata.user` = the user's email), within CF's 5-entry metadata cap (`user` + up to 4 groups, excess truncated deterministically in configured-list order), so gateway rules can branch routing, cost, and rate-limit policies per group ([REQ-ENTERPRISE-004](../../sdd/spec/models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway) AC4). Unconfigured IdP memberships and `setup:enterprise_admin_access_group` memberships are not stamped. No group metadata is stamped when no user-access groups are configured. The same ordered matched-user-group list also drives per-group dynamic routing when configured ([REQ-ENTERPRISE-012](../../sdd/spec/setup.md#req-enterprise-012-setup-configured-dynamic-route-catalog-and-access-group-list), [REQ-ENTERPRISE-013](../../sdd/spec/models-and-routing.md#req-enterprise-013-per-group-dynamic-routing), [REQ-ENTERPRISE-014](../../sdd/spec/authentication.md#req-enterprise-014-admin-access-via-cloudflare-access-groups)).

**Tag-key format (what you see in AI Gateway logs and what your Dynamic Route must filter on).** The metadata key is `group_<sanitized>_<hash>`, not the raw group name, and its value is always `1`. Example: the Access group `codeflare_admins` is stamped as `group_codeflare_admins_150f5d1` with value `1` — in the AI Gateway log it reads `group_codeflare_admins_150f5d1:1`. The key is built by `sanitizeGroupKey` (`src/llm-interceptor.ts`) in two parts: `<sanitized>` is the group name lower-cased with every run of non-`[a-z0-9]` characters collapsed to `_` (so `Dev Team` → `dev_team`), and `<hash>` is a deterministic djb2 hash of the **original** name in base-36.

The hash is appended to **every** group, even one that needs no sanitizing like `codeflare_admins`, because sanitizing is lossy: `Dev Team` and `dev-team` both reduce to `dev_team` and would collide, so the hash keeps each source group's tag unique (`group_dev_team_1da57e3` vs `group_dev_team_gbnce0`). Consequence for operators: a Dynamic Route's per-group condition must equals-match the **full hashed key** as it appears in the logs (`group_codeflare_admins_150f5d1 == 1`), never the bare name (`group_codeflare_admins`), which will never match. Copy the exact key from a request's metadata in the AI Gateway log.

The value is matched **case-sensitively** against the group name or ID exactly as it appears in the Cloudflare dashboard — a mismatch denies every user. Prefer the immutable Access group **ID** over the display name: membership is matched against the group's id, name, or email, and a display name can be renamed or reused.

See [Identity & Access — Enterprise Mode Provisioning](authentication.md#enterprise-mode-provisioning), [REQ-ENTERPRISE-010](../../sdd/spec/authentication.md#req-enterprise-010-access-gated-jit-user-provisioning) (group-gated JIT provisioning), and [REQ-ENTERPRISE-004](../../sdd/spec/models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway) (gateway metadata forwarding).

### Admin Access Group Configuration

`setup:enterprise_admin_access_group` accepts a comma- or newline-separated list of Cloudflare Access group names or IDs (same format as `setup:enterprise_access_group`) whose members are granted **admin** access — Setup, user administration, and every other admin-gated route — in addition to the email-based Admin Users list. Leave it unset to keep admin access limited to the named admins.

Membership is resolved **live** on each admin-gated request (a single Cloudflare Access get-identity call) inside `requireAdmin`, never in the hot authentication path, and it short-circuits for a user already resolved as admin — so non-admin requests and non-admin routes carry no extra cost, and removing a user from the group revokes their admin access on the very next request. The elevation lives only on the request context (no KV `role:'admin'` record is written), and the check fails closed (treated as non-member) on any missing token, non-`*.cloudflareaccess.com` domain, or fetch error.

Admin groups widen the unknown-user JIT entry gate too: when `setup:enterprise_access_group` is set, membership is tested against the **union** of user-access + admin groups, so an admin in no user-access group is still admitted; admin groups never arm the entry gate by themselves. Admin groups are **excluded from per-group routing** — only user-access groups appear in `setup:group_routing` (`SETUP_KEYS.GROUP_ROUTING`); their entry setting is `setup:enterprise_access_group` (`SETUP_KEYS.ENTERPRISE_ACCESS_GROUP`). Admin lists are comma-joined on save through `POST /api/setup/configure`; an empty list deletes the stored key ([REQ-ENTERPRISE-312](../../sdd/spec/setup.md#req-enterprise-312-admin-access-group-configuration)). See [REQ-ENTERPRISE-014](../../sdd/spec/authentication.md#req-enterprise-014-admin-access-via-cloudflare-access-groups) and [Authentication — Admin authorization](authentication.md).

### Governed Mode (R2 SSE-C disable)

[Governed Mode (REQ-ENTERPRISE-018)](../../sdd/spec/storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface) is an enterprise-only, **default-OFF** policy that selects plaintext as the deployment-wide R2 target, so corporate security tooling can read and scan converted data. Each bucket retains its committed regime until verified migration, with skipped objects potentially retaining their prior regime. [AD91](../decisions/README.md#ad91-governed-mode-migration-is-a-verified-gated-chunked-state-machine-replace-copy-not-a-boolean-marker-lazy-reconcile) is the current migration authority; [AD89](../decisions/README.md#ad89-governed-mode-deployment-wide-r2-sse-c-disable-via-a-kv-toggle-with-lossless-in-place-re-encrypt-migration) remains the superseded historical design.

- **Administration:** open **Administration → Environment → Data governance** and set **Disable customer-key encryption (SSE-C)**. Select **Review changes**, acknowledge any warnings shown, then select **Apply change**. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields --> <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentIndex -->
- **Setup:** alternatively, use the Setup wizard’s equivalent toggle and confirm the encryption change.
- **Encryption and access:** Cloudflare’s default encryption at rest still applies, and the setting does not make the bucket public. <!-- @impl: web-ui/src/components/admin/EnvironmentAreaFields.tsx::EnvironmentAreaFields -->
- **Policy storage:** the Enterprise-only policy is stored in KV at `setup:r2_sse_disabled` (`'active'`/`'inactive'`; absent ⇒ OFF) and can be changed without redeploying. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask -->
- **`ENCRYPTION_KEY` is unaffected as a secret.** The key keeps serving the vault HKDF master and secret-at-rest KV crypto; Governed Mode gates only the R2 SSE-C header path. Disabling SSE-C does not weaken secret storage or the vault.
- **Container env var `R2_SSE_DISABLED`.**

    When a bucket's resolved regime is plaintext, the Worker forwards `R2_SSE_DISABLED=true` to the container (alongside the existing R2 vars). `entrypoint.sh` then omits the `sse_customer_key_*` block from `rclone.conf` and sets `disable_checksum = false` so the delta sync can compare by content. The var is omitted (SSE-C on) by default — byte-identical to before.

The separate dashboard `ancillary-status` path drives eligible, resumable migration; container start never migrates data and frequent `batch-status` remains D1-only ([REQ-SESSION-244 AC2](../../sdd/spec/session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling)). [Storage & Sync](storage-and-sync.md#encryption-regime-alias) owns workload deferral, skipped objects, and the response-header timeout. See [Deployment](deployment.md#governed-mode-migration-batch-status-driven) for rollout checks.

## Reference

Cross-cutting configuration that applies to every deployment mode.

<a id="cloudflare-api-token-user"></a>
### Cloudflare OAuth Connect (User)

Users connect their Cloudflare account through OAuth Connect in Settings or Guided Setup, not a dashboard-token paste form. With default scopes, **Connect** defaults to Recommended; users can also choose Minimal or Advanced. Reauthorization retains the prior account only if the new grant can access it and any active [allowlist](../../sdd/spec/setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) permits it ([REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth)). If no account is selected and choices are available, use the picker in Settings → Integrations or on the Guided Setup Cloudflare card ([REQ-AGENT-262 AC1](../../sdd/spec/agents.md#req-agent-262-cloudflare-oauth-account-selection-return)). The client sends only the tier; server-owned `src/lib/oauth-scopes.ts` supplies the actual OAuth scopes below. Choose the least tier needed:

| Scope | Scope ID | Minimal | Recommended | Advanced | Why |
|---|---|---|---|---|---|
| **Workers Admin** | `workers-scripts.admin` | yes | yes | yes | Create, deploy, and delete Workers, and manage their secrets |
| **Workers KV Storage: Edit** | `workers-kv-storage.write` | yes | yes | yes | KV namespace management |
| **Workers R2 Storage: Edit** | `workers-r2.write` | yes | yes | yes | Object storage for user data |
| **D1: Edit** | `d1.write` | yes | yes | yes | SQL database management |
| **Workers Routes: Edit** | `workers-routes.write` | yes | yes | yes | Route traffic to Workers |
| **Account Settings: Read** | `account-settings.read` | yes | yes | yes | Account ID discovery |
| **User Details: Read** | `user-details.read` | yes | yes | yes | Resolve the connecting account |
| **Zone: Read** | `zone.read` | yes | yes | yes | Zone ID resolution |
| **Analytics: Read** | `analytics.read` | yes | yes | yes | Read zone traffic and performance analytics |
| **DNS: Edit** | `dns.write` | - | yes | yes | Manage DNS records for custom domains |
| **Access: Apps and Policies: Edit** | `zone-access.write` | - | yes | yes | Cloudflare Access apps (combined; advanced also carries the granular scopes below) |
| **Access: Orgs, IdPs, and Groups: Edit** | `access-acct.write` | - | yes | yes | Access identity (combined; advanced also carries the granular scopes below) |
| **Cloudflare Pages: Edit** | `page.write` | - | - | yes | Deploy static sites and full-stack apps |
| **Containers: Edit** | `containers.write` | - | - | yes | Container lifecycle management |
| **Cloudchamber: Edit** | `cloudchamber.write` | - | - | yes | Container SSH-key management |
| **Queues: Edit** | `queues.write` | - | - | yes | Message queue management |
| **Workers Pipelines: Edit** | `pipelines.write` | - | - | yes | Streaming ETL pipelines |
| **Workers R2 Data Catalog: Edit** | `r2-catalog.write` | - | - | yes | R2 bucket metadata and catalog |
| **Workers Builds Configuration: Edit** | `workers-ci.write` | - | - | yes | CI/CD build pipeline configuration |
| **Workers Observability: Edit** | `workers-observability.write` | - | - | yes | Logs, traces, and monitoring |
| **Workers Tail: Read** | `workers-tail.read` | - | - | yes | Live-tail Worker logs |
| **Workers Agents Configuration: Edit** | `cf-agents.write` | - | - | yes | Cloudflare Agents configuration |
| **Secrets Store: Edit** | `secrets-store.write` | - | - | yes | Account-level secrets store |
| **Workers AI: Edit** | `ai.write` | - | - | yes | Inference and model management |
| **Workers AI: Read** | `ai.read` | - | - | yes | Read-only inference access |
| **AI Gateway: Write** | `aig.write` | - | - | yes | AI Gateway management |
| **AI Gateway: Run** | `aig.run` | - | - | yes | AI Gateway data-plane auth (`cf-aig-authorization`) |
| **Agents Gateway: Write** | `agw.write` | - | - | yes | Agents Gateway configuration |
| **Agents Gateway: Read** | `agw.read` | - | - | yes | Agents Gateway read |
| **Agents Gateway: Run** | `agw.run` | - | - | yes | Agents Gateway run |
| **AI Search: Index Engine** | `ai-search.index` | - | - | yes | AI Search index engine |
| **AI Search: Run** | `ai-search.run` | - | - | yes | AI Search query |
| **AI Search: Write** | `ai-search.write` | - | - | yes | AI Search configuration |
| **AI Audit: Read** | `aiaudit.read` | - | - | yes | AI audit log read |
| **AI Audit: Write** | `aiaudit.write` | - | - | yes | AI audit configuration |
| **Firewall for AI: Read** | `firewall-for-ai.read` | - | - | yes | Firewall for AI read |
| **Firewall for AI: Write** | `firewall-for-ai.write` | - | - | yes | Firewall for AI configuration |
| **Websearch: Run** | `websearch.run` | - | - | yes | Websearch run |
| **Vectorize: Edit** | `vectorize.write` | - | - | yes | Vector database for AI embeddings |
| **Browser Rendering: Edit** | `browser-rendering.write` | - | - | yes | Browser Run (REST + CDP), both agents |
| **Turnstile: Edit** | `challenge-widgets.write` | - | - | yes | CAPTCHA widget management |
| **Zero Trust: Edit** | `teams.write` | - | - | yes | Cloudflare Zero Trust |
| **Access: Organizations: Edit** | `access-org.write` | - | - | yes | Access organization config |
| **Access: Identity Providers: Edit** | `access-idp.write` | - | - | yes | Access IdP config |
| **Access: Groups: Edit** | `access-group.write` | - | - | yes | Access group config |
| **Access: Apps: Edit** | `access-app.write` | - | - | yes | Access application config |
| **Access: Policies: Edit** | `access-policy.write` | - | - | yes | Access policy config |
| **Access: Audit Logs: Read** | `access-audit-log.read` | - | - | yes | Access audit log read |
| **Access: Device Posture: Edit** | `access-device-posture.write` | - | - | yes | Device posture config |
| **Access: Service Tokens: Edit** | `access-service-token.write` | - | - | yes | Access service tokens |
| **Cloudflare One Connectors: Edit** | `teams-connectors.write` | - | - | yes | Cloudflare One connectors |
| **Cloudflare One Networks: Edit** | `teams-networks.write` | - | - | yes | Cloudflare One networks |
| **Cloudflare Tunnel: Edit** | `argotunnel.write` | - | - | yes | Named tunnels (cloudflared) |
| **Cloudflare WAN: Edit** | `magic-wan.write` | - | - | yes | Magic WAN configuration |
| **Connectivity Directory: Admin** | `connectivity-directory.admin` | - | - | yes | Connectivity directory admin |
| **Firewall (Magic): Edit** | `magic-firewall.write` | - | - | yes | Magic Firewall policy |
| **Firewall Policy Packet Captures: Edit** | `pcaps-api.write` | - | - | yes | Packet capture management |
| **Logs: Edit** | `logs.write` | - | - | yes | Logpush / logs configuration |
| **MCP Portals: Edit** | `mcp-portals.write` | - | - | yes | MCP portal management |
| **Account Firewall Access Rules: Edit** | `account-firewall-access-rules.write` | - | - | yes | Account firewall access rules |
| **Account WAF: Edit** | `account-waf.write` | - | - | yes | Account-level WAF |
| **SSL and Certificates: Edit** | `account-ssl-and-certificates.write` | - | - | yes | SSL/TLS certificate management |
| **Zone WAF: Edit** | `zone-waf.write` | - | - | yes | Zone-level WAF |

**Operator setup for default tiers.** To support all three tiers, register the full **Advanced superset** above — a per-connect request can only narrow within the client's registered scopes ([REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth)). Three requested capabilities have **no OAuth scope** and are intentionally omitted (they need a classic API token): **OAuth Clients: Edit**, **API Tokens: Edit**, **Network flow: Admin**. `Logs: Edit` resolves to `logs.write` (the account-scoped `account-logs.write` is rejected by the authorize flow); `Firewall (Magic): Edit` uses `magic-firewall.write`. Advanced is a superset of Recommended: it keeps the two combined Access scopes (`zone-access.write`/`access-acct.write`) and adds the granular ones. See [REQ-AGENT-079](../../sdd/spec/agents.md#req-agent-079-advanced-cloudflare-oauth-tier-scope-catalog) for the authoritative catalog.

Before rolling out the updated default tiers, add **Workers Admin** (`workers-scripts.admin`) to the Cloudflare OAuth client allowlist. The new default tiers do not request `workers-scripts.write`. Keep the legacy scope **allowed** while the prior build is a rollback target, or restore it before rolling back. It does not need to be **required** at consent. See the [operator OAuth runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/integrations/user-oauth.md) for client setup and rollback.

Users must reconnect to obtain Workers Admin; refreshing an existing grant does not request new scopes. See [REQ-AGENT-064 AC3–5](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth). <!-- @impl: src/lib/cloudflare-token.ts::CloudflareOAuthProvider -->

Additional details:

****Browser Rendering: Edit**:** Browser Run, two surfaces for both agents. READ (cheap one-shot markdown/content/scrape via REST Quick Actions): Claude Code via the `browser-run` MCP server (`/opt/codeflare/browser-run-mcp/`); Pi via native `browser-run.ts` + `browser-run-helpers.ts`. INTERACTIVE (navigate/click/screenshot via the CDP `/devtools` WebSocket): Claude Code via `chrome-devtools-mcp` in `~/.claude.json`; Pi via `chrome-devtools` in the native adapter’s `~/.pi/agent/mcp-adapter.json`, with explicit connection followed by proxy discovery or activation of verified deferred tools. Advanced mode only; no-op when token absent. (REQ-BROWSER-002, REQ-BROWSER-005, REQ-BROWSER-006)

Connect navigates to authorization with the selected default tier (which includes `offline_access`) or the exact [custom list](#custom-integration-oauth-scopes); it does not prefill a dashboard PAT-creation form ([REQ-AGENT-028 AC2/3](../../sdd/spec/agents.md#req-agent-028-deploy-credential-token-creation-ux)). Legacy PAT storage/validation remains supported by the deploy-keys backend and its masked read API, separately from this OAuth UI and from operator registration permissions.

User-token storage discovers accessible accounts automatically. A sole account is selected automatically; multiple accounts are returned for user choice rather than selecting an arbitrary account. Submitted choices are validated against that token before persistence ([REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token) AC5–6). This is separate from administrator Setup account discovery. <!-- @impl: src/routes/deploy-keys.ts::app -->

**Enterprise Browser Run:** an admin sets one Cloudflare **Browser Rendering** token (+ account id) in the Setup wizard, applied to every session independently of Settings → Integrations and owner Cloudflare API grants. `setup:browser_render_token` is encrypted when `ENCRYPTION_KEY` is configured and uses AD32's plaintext fallback otherwise; `setup:browser_render_account_id` is non-secret. Prefill reports presence only, and leaving the token blank preserves it—no masked-value save sentinel is accepted. Sessions receive only the non-secret enterprise placeholder plus account id; the real token stays Worker-side. See [REQ-BROWSER-007](../../sdd/spec/browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token).

<a id="github-fine-grained-pat-user"></a>
### GitHub OAuth Connect and Legacy PAT Guidance (User)

Users connect GitHub through the dashboard or Guided Setup. Both skip tier selection with [custom scopes](#custom-integration-oauth-scopes). GitHub is not listed in Settings → Integrations. With custom scopes disabled, it shows Minimal, Recommended (default) and Advanced tier choices where the tier picker is offered. During authorization it shows connecting status; afterward it shows the connected identity and Disconnect action. The server supplies OAuth App scopes. A GitHub App uses registration/installation permissions, not tier-derived permission changes. The tiers describe workflow choices: ([REQ-AGENT-018](../../sdd/spec/agents.md#req-agent-018-integrations-connection-management-ui)).

After a failed GitHub authorization, retry from the surface you are using:

- **GitHub Latest:** Choose **NOT CONNECTED CONNECT GITHUB**. Use **CLICK HERE TO RECONNECT GITHUB** if shown instead. <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard -->
- **Code, GitHub Browser:** If still connected, open the browser below the overview. Use **Manage GitHub connection** with corporate sign-in, or **Reconnect GitHub** if shown after a credential error. <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList -->
- **Code:** In the **GitHub** panel, choose **Connect GitHub** when disconnected. If still connected and corporate sign-in is configured, use **Manage GitHub connection**.
- **Guided Setup:** Use **Connect GitHub** on the GitHub card when disconnected. A connected card has no authorization retry button; finish Guided Setup to return to the dashboard.

On the dashboard, follow the [corporate sign-in prompt](#github-integration) if configured. Custom scopes skip only the tier picker. <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage -->

- **Minimal** -- push/pull existing repositories and manage gists
- **Recommended** -- repository/PR/CI/deploy workflow and gists
- **Advanced** -- additional advertised workflow capabilities; actual authority still depends on the server scope catalog and provider registration, not the tier label

In the default OAuth App flow, reconnect with the tier containing the needed scopes (`repo gist read:user`; Recommended adds `read:org workflow`; Advanced also adds `admin:repo_hook`). In custom mode, ask an administrator to add any missing scope, such as `read:user`, to the saved list before reauthorizing. Existing grants do not gain scopes automatically. Legacy fine-grained PAT backend support and masked API reads remain separate. Insufficient Copilot scope can surface as agent authentication failure without a useful error. The permission tables below are legacy PAT guidance, not the current Connect request or a GitHub App permission expansion.

#### Repository Permissions

| Scope | Minimal | Recommended | Advanced | Why |
|---|---|---|---|---|
| Contents: Write | yes | yes | yes | Push/pull code, manage branches and tags |
| Metadata: Read | yes | yes | yes | Basic repo info (always granted) |
| Pull Requests: Write | - | yes | yes | Create, review, and merge pull requests |
| Actions: Read | - | yes | yes (Write) | View CI workflow runs and logs |
| Workflows: Write | - | yes | yes | Create and modify `.github/workflows/` files |
| Administration: Write | - | yes | yes | Create/delete repositories, manage settings |
| Secrets: Write | - | yes | yes | Set GitHub Actions secrets (e.g., deploy credentials) |
| Actions Variables: Write | - | - | yes | Set GitHub Actions variables |
| Issues: Write | - | - | yes | Create and manage issues |
| Deployments: Write | - | - | yes | Manage deployment statuses |
| Environments: Write | - | - | yes | Manage deployment environments and secrets |
| Pages: Write | - | - | yes | Configure GitHub Pages |
| Commit Statuses: Write | - | - | yes | Set commit status checks |
| Webhooks: Write | - | - | yes | Manage repository webhooks |
| Merge Queues: Write | - | - | yes | Manage merge queue entries |
| Security Events: Write | - | - | yes | Access code scanning and security alerts |
| Custom Properties: Write | - | - | yes | Set custom properties on repositories |
| Discussions: Write | - | - | yes | Create and manage discussions |

#### Account Permissions

| Scope | Minimal | Recommended | Advanced | Why |
|---|---|---|---|---|
| Emails: Read | - | - | yes | Read email for git identity |
| Copilot Requests: Read | - | - | yes | Required for GitHub Copilot CLI |

#### Notes

- **Legacy fine-grained PAT guidance:** the Advanced permission set includes `user_copilot_requests: read` for Copilot CLI authentication; selecting an OAuth tier does not itself grant that PAT account permission or expand GitHub App registration permissions.
- Fine-grained PATs expire after 90 days by default. You can change the expiration during creation.
- You can scope tokens to specific repositories or all repositories. For Codeflare, "All repositories" is typical since agents may create new repositories from within a session.

### Graphify Tooling

These optional env vars tune Graphify knowledge-graph construction and updates. Codeflare ships conservative bounded defaults; deployment CPU, memory and storage remain configurable.

| Variable | Purpose | Default | Required | Consumed by | Implements |
|----------|---------|---------|----------|-------------|------------|
| `GRAPHIFY_SAFE_RLIMIT_KB` | Virtual-memory cap (KB) applied to bounded Graphify update/build wrappers via `ulimit -v`. Wraps Graphify extraction/update so a runaway rebuild dies with ENOMEM rather than OOM-killing the codeflare session. | `1500000` (1.5 GB) | no | `preseed/agents/claude/plugins/graphify/scripts/safe-graphify-update.sh`; `preseed/agents/pi/scripts/safe-graphify-update.sh`; `preseed/agents/pi/scripts/build-graphify-ast.sh`; `preseed/agents/pi/scripts/build-graphify-architecture.sh` | [REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify) |
| `GRAPHIFY_SAFE_WORKERS` | Graphify extraction/update subprocess count. Forwarded to graphify as `GRAPHIFY_MAX_WORKERS`. The default bounds concurrent work independently of deployment resource allocation. | `1` | no | `preseed/agents/claude/plugins/graphify/scripts/safe-graphify-update.sh`; `preseed/agents/pi/scripts/safe-graphify-update.sh`; `preseed/agents/pi/scripts/build-graphify-ast.sh`; `preseed/agents/pi/scripts/build-graphify-architecture.sh` | [REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify) |
| `GRAPHIFY_BUILD_TIMEOUT` | Timeout in seconds for Pi AST builds, architecture builds, and incremental graph updates before they abort rather than monopolizing session resources. | `600` for AST/update; `240` for architecture | no | `preseed/agents/pi/scripts/build-graphify-ast.sh`; `preseed/agents/pi/scripts/build-graphify-architecture.sh`; `preseed/agents/pi/scripts/safe-graphify-update.sh` | [REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify) |
| `GRAPHIFY_VIZ_NODE_LIMIT` | Positive-integer node limit passed to Graphify's HTML exporter. Graphs above the limit use Graphify's aggregated community view; non-integer or non-positive values abort publication. | `100000` | no | Pi AST, architecture, semantic-merge, and label-apply Graphify paths | [REQ-AGENT-128](../../sdd/spec/agents.md#req-agent-128-graph-visualization-node-limits) |
| `GRAPHIFY_ARCH_EXTRA_EXCLUDES` | Additional shell-split gitignore-style patterns appended to Pi Architecture graph filters when a repo needs local noise reduction beyond the generic tests/docs/generated/config exclusions. | (unset) | no | `preseed/agents/pi/scripts/build-graphify-architecture.sh` | [REQ-AGENT-043](../../sdd/spec/agents.md#req-agent-043-graphify-build-mode-dispatch) |
| `GRAPHIFY_ARCH_KEEP_ISOLATES` | When truthy (`1`, `true`, `yes`), keeps isolated files in Pi Architecture graph output instead of omitting them from the module dependency map. | unset (omit isolates) | no | `preseed/agents/pi/scripts/build-graphify-architecture.sh` | [REQ-AGENT-043](../../sdd/spec/agents.md#req-agent-043-graphify-build-mode-dispatch) |
| `GRAPHIFY_SEMANTIC_MAX_PARALLEL` | Maximum number of semantic-extraction Task subagents dispatched per wave by the `/graphify` skill. | `10` | no | [Graphify extraction guide](../../preseed/agents/claude/skills/graphify/references/extraction-spec.md) Step B2 | Graphify skill operational setting |

Additional details:

**`GRAPHIFY_SEMANTIC_MAX_PARALLEL`:** Maximum number of semantic-extraction Task subagents dispatched per wave by the `/graphify` skill. Caps the parallel fan-out on full-semantic builds so a dense repo (with hundreds of non-code files) cannot flood the Task-tool concurrency or trip Anthropic API rate limits in a single burst. Higher values finish a build faster; lower values smooth the rate-limit / token-budget surface.

<a id="routine-administration"></a>
## Routine Administration

Administration is the routine control surface after Setup. Setup owns first claim and first-run orchestration; the progressive operator experience retains readiness, mode-applicable settings, review, apply, and result stages. Completed deployments keep **Initialization** in Administration navigation; after existing values load it shows Completed and effective mode. Failed hydration shows retryable Unavailable without recovery defaults. ([REQ-SETUP-019](../../sdd/spec/setup.md#req-setup-019-administration-and-analytics-shell), [REQ-SETUP-022](../../sdd/spec/setup.md#req-setup-022-initialization-presentation-and-hydration)) <!-- @impl: web-ui/src/components/setup/SetupWizard.tsx::SetupWizard -->

Overview groups deployment details above today’s collected UTC runtime, user and session counts, and the last update time. Open Analytics for period details ([REQ-SUB-029 AC4](../../sdd/spec/subscription.md#req-sub-029-bounded-organization-usage-history-presentation)).

As an administrator, open Settings on desktop and phone. **Administration** should follow **Guided Tours** as the final group. Check that its title uses the selected accent when collapsed and expanded, including after changing the accent. Non-administrators should not see the group.

Workspace settings point only to Administration at `/admin` in every deployment mode. Its routes include `/admin/environment`, `/admin/analytics`, `/admin/reports` and `/admin/activity`; `/admin/configuration` is not a user-facing page. Routine changes use bounded Environment sections, not full first-run provisioning to edit one recipient. ([REQ-SETUP-019](../../sdd/spec/setup.md#req-setup-019-administration-and-analytics-shell), [REQ-SETUP-026](../../sdd/spec/setup.md#req-setup-026-workspace-administration-entry)) <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @impl: web-ui/src/components/admin/EnvironmentIndex.tsx::EnvironmentIndex -->

<a id="mcp-portal-registration"></a>
MCP portals use the existing Environment Name/URL list for unique public HTTPS destinations on the standard port, optionally with `?codemode=search_and_execute`. IP addresses, private-suffix hosts, credentials and fragments are unsupported. Names identify connections, not relevance. Saving never provisions, authenticates, warms compute or restarts sessions; endpoint changes invalidate old grants. ([REQ-AGENT-227](../../sdd/spec/mcp.md#req-agent-227-instance-administration-and-pi-use-of-mcp-portals)). <!-- @impl: src/lib/mcp-portals.ts::validateMcpPortals -->

[Model Context Protocol](mcp.md) owns owner Connect/Disconnect, credential-isolated transport, browser recovery, CIMD reachability, upstream authorization, discovery and execution. Configuration owns the saved registration; saving is not owner authentication or hosted acceptance.

User Management and Subscription Tiers reuse established components and `/api/users` and `/api/admin/tiers`; the shell does not create a new entitlement or user mutation authority. ([REQ-AUTH-018](../../sdd/spec/authentication.md#req-auth-018-user-management-admin-panel), [REQ-AUTH-023](../../sdd/spec/authentication.md#req-auth-023-admin-user-browsing-and-mode-specific-controls), [REQ-SUB-009](../../sdd/spec/subscription.md#req-sub-009-admin-configurable-tiers-via-management-panel)) <!-- @impl: web-ui/src/App.tsx::AdministrationUsers --> <!-- @impl: web-ui/src/App.tsx::AdministrationSubscriptions --> <!-- @impl: web-ui/src/components/admin/UserManagement.tsx::UserManagement --> <!-- @impl: web-ui/src/components/admin/SubscriptionManagement.tsx::SubscriptionManagement -->

Data governance exposes only `syncPolicyMode` in Default, Onboarding, and SaaS; Enterprise retains the aggregate encryption, download, and sync-policy controls. Common-mode preview and direct Apply strictly reject Enterprise-only or unknown fields and plan only `configure_sync_policy`, leaving unrelated stored settings unchanged. Omitted policy preserves the saved choice; absent storage defaults to Exclude, while malformed stored policy fails closed. Preview remains read-only; Apply revalidates values with existing revision, active-run, and Setup guards. ([REQ-SETUP-017](../../sdd/spec/setup.md#req-setup-017-mode-aware-administration-configuration-read), [REQ-SETUP-018](../../sdd/spec/setup.md#req-setup-018-stateless-environment-preview-and-bounded-execution), [REQ-SETUP-028](../../sdd/spec/setup.md#req-setup-028-administration-persistence-policy-selection))

<a id="data-governance-inspection"></a>
### Data governance inspection

Open Data governance in each available deployment mode after authoritative values load. Compare the saved persistence choice and consequence/help text with the loaded policy. Default, Onboarding, and SaaS must show only the persistence selector; Enterprise must retain encryption/download controls. Help must explain new/restarted-session effect, no automatic restart, and no deletion of stored files. Inspect only; do not apply changes.

### Administration display inspection

Supplement the [timezone option](../../sdd/spec/setup.md#req-setup-020-administration-report-timezone-selection) and [managed summary](../../sdd/spec/setup.md#req-setup-021-administration-managed-environment-status) tests with user-owned read-only Integration UI inspection at its exact deployed revision. Use existing approved states; do not save settings, reconfigure curation, create a special fixture or change credentials. Missing states or denied access leave their observations unverified. Automated mappings and a historical screenshot do not establish current hosted appearance.

Open Administration → Environment. Report timezone must render as a dropdown of bundled IANA names and preserve an already accepted stored value outside bundled choices; backend canonical-timezone validation remains authoritative. Compare existing configured/enabled, configured/disabled and unconfigured managed-environment states against their authoritative prefill. The summary prefers a retained release tag, which can mask disabled status; only without a tag does its disabled/unconfigured distinction apply. Do not infer enablement or release freshness from a retained tag. Pass each observation only against its actual stored/prefilled state; screenshots without that correlation do not qualify. This is supplemental browser evidence, not replacement automation or permission to generate missing states.

### Interface acceptance prerequisites

Use the exact candidate revision, mode and user-approved Integration target under [Integration acceptance](deployment.md#integration-acceptance-checklist). Record viewport/theme and each pass, fail or unavailable result. Browser acceptance remains user-owned. Missing permissions, states or captured requests are unavailable; these methods authorize no provisioning, apply, credential mutation, fixture creation, fault injection, billing or deployment. Keep private observations in the operator evidence store.

### Administration and Setup interface acceptance

Methods for [Setup](../../sdd/spec/setup.md), using existing readonly UI controls and correlated records rather than replaying applies.

| Contract | Action and required outcome |
|---|---|
| SETUP-019 navigation | Open Administration, Environment, Analytics, Reports and Activity in available deployment modes. Compare composed pages, mode-specific Users/Tiers entries and routine Environment terminology with the accepted design. Existing loading/empty/error/conflict/reconnect captures must preserve it. |
| SETUP-022 AC1 | In an existing configured deployment, open Administration without applying changes. Its bootstrap-recovery navigation entry must read **Initialization**; a missing or differently labelled entry fails this copy check. |
| SETUP-019 AC6; ENTERPRISE-017 AC6 | Inspect one existing first-run capture through applicable setup stages, review, apply and result. Match executed Access/routing/Gateway/Browser/egress NDJSON steps with their friendly Configuring Codeflare labels. Inapplicable stages need not appear; final success alone proves no sequence. |
| SETUP-028 | Follow the [Data governance inspection](#data-governance-inspection), comparing authoritative policy, mode-specific controls and consequence/help text without applying changes. |
| SETUP-023 | Filter loaded Environment by label, description, summary, mixed case and a no-match string, then clear. Require stable match order, case-insensitive results, visible empty state and restored catalog. |
| SETUP-025 AC1 | At mobile, tablet and desktop widths, reach the final control on a long Administration page with pointer or touch scrolling and keyboard focus. Check for clipping and trapped scrolling. Record dimensions; an empty page does not qualify. |
| SETUP-025 AC2–3 | Scroll deep into Analytics. **Show all accounts** adds `roster=all` to the URL without shifting scroll through refresh. After scrolling, open Environment and Activity; titles appear below navigation. Opening the mobile drawer moves focus inside; Escape restores opener focus. |

### Share-card interface acceptance

For SETUP-010 inspect the candidate home response and referenced image in browser Network/Image preview. Require actual PNG dimensions 1200×630 and resource size ≤1 MB, not merely HTML dimensions or compressed transfer size. Check visible wordmark, tagline and CODEFLARE.CH footer; verify OG/Twitter references match. The public landing uses identical search, Open Graph and Twitter descriptions; the SPA fallback extends its own Open Graph description with a short search descriptor. Missing/mismatched/clipped content fails. This does not certify third-party cached unfurls or require a public post.

### Setup credential-boundary record acceptance

Use existing authorized configuration/prefill, private binding/storage and negative-case records. Inspect metadata and equality verdicts only; never expose credentials or ciphertext. Do not create clients, rotate immutable keys, reconfigure bindings or start sessions. Private registration/runbook permissions remain separate.

| Contract | Required comparison |
|---|---|
| ENTERPRISE-006 | Check secret Gateway bindings versus nonsecret Enterprise mode; independently compare KV-owned catalog/default and masked prefill. Paired container evidence must omit real Gateway values. Verify the `enterprise` environment's `main`/`develop` allowlist separately from manual target selection using [deploy pipeline record inspection](deployment.md#deploy-pipeline-record-inspection). `enterprise integration` has its own admission policy. |
| ENTERPRISE-092 | Privately compare expected deployment/owner credential inventory with existing Enterprise/non-Enterprise container environments. Deployment tokens stay excluded; Enterprise R2/Browser mediation uses placeholders, while permitted owner credentials remain correct. Record only presence/equality results, not values or inferred provider connectivity. |
| AGENT-230 | Match admin Cloudflare OAuth configuration/prefill to plain client-ID and encrypted-secret storage; verify presence-only readback. Existing unauthorized and nonblank-secret/missing-key rejections must leave configuration unchanged. A masked field alone cannot prove encryption. |

<a id="runtime-ownership"></a>
### Environment Runtime Ownership

KV owns current Environment values, revisions, active-run admission, and sanitized Activity records. A configuration run stops at its first failed task; external provider work is not rolled back automatically. Activity expires after 90 days. ([REQ-SETUP-018](../../sdd/spec/setup.md#req-setup-018-bounded-routine-environment-changes), [REQ-SETUP-029](../../sdd/spec/setup.md#req-setup-029-retained-environment-run-history)) <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask -->

Activity reads on navigation, filters, explicit refresh, or run reconnect and does not background-poll. [Billing](billing.md#historical-accounting-and-analytics) owns Analytics/Reports and historical D1 usage, not configuration-run state. [Architecture](architecture.md#state-ownership-and-durability) distinguishes D1 session authority from historical accounting and from live Timekeeper/KV quota.

The shell's routing, empty/failure/conflict/interruption/mobile states and shared styling remain source-owned, not a reference acceptance report. <!-- @impl: web-ui/src/App.tsx::App --> <!-- @impl: web-ui/src/styles/administration.css::.admin-shell --> Source review is not deployed browser acceptance; active SDD verification qualifiers remain unchanged.

<a id="enterprise-capability-profiles"></a>
### Enterprise Capability Administration

Connection, Dynamic routes, Native routes, and Access & fallback remain separate Environment sections. Normal target workflow is **select target → Discover → review result → Save**, with explicit Review changes/Confirm Save as activation authority. Discovery itself does not activate. Checked inactive drafts may be saved without access; current exact identity, revision, receipt and warning requirements remain mandatory. Saved changes apply at the next normal session start.

[Models & Routing](models-and-routing.md) owns protocol matching, per-mapping reasoning/tools/replay/cache facts, discovery budgets and native transport/replay. It also retains Advanced profile selection/Verify/administrator-confirmation compatibility. Configuration owns what is saved, secret placement and review/apply concurrency, not inferred provider capability. Exact API bodies/receipts/errors remain in [API Reference — Admin](api-reference.md#admin).

Native-target projection returns before provider management when storage is absent or malformed. ([REQ-SETUP-027](../../sdd/spec/setup.md#req-setup-027-native-target-configuration-projection)) <!-- @impl: src/lib/admin-configuration.ts::readNativeTargetViews -->

<a id="deployment-credentials"></a>
### D1 Deployment Credentials

Established `CLOUDFLARE_API_TOKEN` requires D1 Edit plus its existing deployment permissions. Deployment token/account ID stay in existing repository or target-environment Actions secret scope, never source, Activity or report history. [Billing](billing.md#d1-database-and-migrations) owns historical database/retention semantics and [Deployment](deployment.md) owns migration/restore procedure. ([REQ-OPS-056](../../sdd/spec/operations.md#req-ops-056-non-destructive-d1-deployment-boundary)) <!-- @impl: .github/workflows/deploy.yml::deploy -->

### Setup Implementation Boundary

Only Setup operations wrapped in `withSetupRetry()` in `src/routes/setup/shared.ts` receive at most three attempts with one-/two-second backoff, excluding `CircuitBreakerOpenError`. Custom-domain zone resolution and Worker secret PUTs call `cfApiCB.execute` directly and do not inherit that wrapper: zone connection failures become step-bearing `SetupError`, while secret response/error handling remains owned by `src/routes/setup/secrets.ts`. `resolveManagedAccessApp()` considers exact domain, saved ID, then name or `/app/*` matches with domain validation; this prevents cross-environment name collision. List failures propagate instead of silently returning empty inventories; `SetupError` and frontend `ApiError.steps` retain task detail. [REQ-SETUP-002 Constraints](../../sdd/spec/setup.md#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile) retains the wrapper-scoped budget.

Setup `/configure` changes deployment/Access policy, not user offboarding. It never infers cleanup from `allowedUsers`. Self-removal is rejected and at least one admin is required. <!-- @impl: src/routes/setup/index.ts::ConfigureBodySchema --> <!-- @impl: src/routes/setup/index.ts::app --> [Authentication](authentication.md#offboarding-handoff) owns explicit cleanup.

<a id="setup-wizard-resilience"></a>
The historical Setup Wizard Resilience fragment resolves here; exact endpoint outcomes belong to API Reference.

## Module-Level Caches

Worker isolates share no memory. Caches are read optimizations; their durable/external owners remain authoritative. Different isolates may enforce old/new settings within these accepted windows; reset cannot create global strong consistency.

The tier-cache reset supports deterministic tests and known configuration changes; it is not a user-facing feature. Local tier-cache tests do not establish hosted KV propagation and do not change independent authentication or revocation guarantees.

| Module | Cache | Lifetime / TTL | Reset / owner |
|---|---|---|---|
| `src/lib/access.ts` | Auth domain/audience | Five minutes configured; 30 seconds null/pre-setup | `resetAuthConfigCache()`; Authentication |
| `src/lib/subscription.ts` | Tier config | 60 seconds | `resetTierConfigCache()`; Billing |
| `src/lib/cors-cache.ts` | Dynamic origins | Five minutes | `resetCorsOriginsCache()`; [REQ-SETUP-233](../../sdd/spec/setup.md#req-setup-233-configured-custom-domain-and-origin-state) |
| `src/lib/jwt.ts` | Access JWKS | One hour; key miss may refresh after 30 seconds | `resetJWKSCache()`; Authentication/Security |
| `src/lib/stripe.ts` | Price/currency options by price ID | One hour per ID; no map-wide cap/pruning | Requested stale ID refresh/new isolate; Billing |
| `src/lib/kv-crypto.ts` | Imported AES key | Isolate lifetime | New isolate/changed secret; Security |
| `src/lib/rate-limit-core.ts` | Per-key fallback windows during KV failure | Caller window; cleanup every 100 inserts; 10,000-entry FIFO cap | Window/eviction/new isolate; Security |
| `src/lib/circuit-breakers.ts` | Per-container breaker | Five idle minutes; 10,000-entry LRU per map | `resetContainerBreakersForReset()` on setup reset; Container |
| `src/lib/session-jwt.ts` | Imported HMAC key | Isolate lifetime | Re-import on changed secret; Authentication |
| `src/timekeeper/index.ts` | Quota user record | 60 seconds; 100 entries | `resetUserRecordCache()`; Billing |

`src/lib/cache-reset.ts` invalidates CORS/auth/JWKS after setup changes. Historical compact session metadata and 1,500-user read-rate estimates are not current D1 status contracts. Preserve their original evidence only in the [immutable cache account](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/architecture-internals.md#module-level-caches). The retired metadata interface remains an [immutable historical traceability pointer](https://github.com/nikolanovoselec/codeflare/blob/690bb312effaa5561515fc766ba003f70e7d97d2/src/lib/kv-keys.ts#L13-L46). Other original traceability pointers remain: <!-- @impl: src/timekeeper/index.ts::USER_RECORD_CACHE_TTL_MS --> <!-- @impl: src/timekeeper/index.ts::USER_RECORD_CACHE_MAX --> The metadata pointer is historical; frequent status now reads D1.

### Configuration Source Ownership

| Sources retained from the retired internals registry | Current concern owner |
|---|---|
| `src/lib/kv-keys.ts`, `SETUP_KEYS`, `getBaseUrl`, `listAllKvKeys` | Configuration key catalogue/helpers; not D1 lifecycle authority |
| `src/lib/constants.ts` | Configuration/shared ports, limits, CORS/rate-limit/timeouts/protected-path defaults; endpoint effects belong to API |
| `src/lib/cache-reset.ts`, `cors-cache.ts`, setup routes | Configuration invalidation and Setup orchestration |
| `src/lib/cf-api.ts` | Setup/provider API error boundary; checks content type, lenient JSON fallback, structured error on failed parse |
| `wrangler.toml`, `vitest.config.ts`, `scripts/` | Deployment/CI build/binding/test configuration, not another runtime authority |
| `src/lib/reasoning-configuration.ts`, `src/routes/admin/reasoning.ts` | Configuration saved document/revision administration; Models & Routing owns capability mechanics |

<a id="design-source-review"></a>
<a id="integration-acceptance-checklist"></a>
### Historical Administration Checks

The [original source review](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/administration-analytics.md#design-source-review) and [Integration checklist](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/administration-analytics.md#integration-acceptance-checklist) retain the recorded checkpoint and manual obligations without becoming a live reference checklist or a status promotion. Configuration requirements remain [REQ-SETUP-017 through REQ-SETUP-023](../../sdd/spec/setup.md), [REQ-SETUP-027](../../sdd/spec/setup.md#req-setup-027-native-target-configuration-projection), with [REQ-OPS-056 through REQ-OPS-057](../../sdd/spec/operations.md) for deployment/envelope.

<a id="specification-coverage"></a>
## Requirement and Source Map

Exhaustive status belongs to the active SDD domains. Configuration tables carry clause-local requirement links; this map identifies source classes and specialist owners without duplicating an incomplete requirement ledger.

| Configuration concern | Source owner | Normative domains | Specialist owner |
|---|---|---|---|
| Default Worker/container settings | `wrangler.toml`, deploy workflow, Worker types | Setup, Operations, Session Lifecycle | [Deployment](deployment.md), [Container](container.md) |
| Setup KV and mode overlays | setup key catalogue and setup routes | Setup, Authentication, Models & Routing | [Authentication](authentication.md), [Models & Routing](models-and-routing.md) |
| Managed-resource policy | Enterprise Setup, applied stamp, canonical user-bucket policy | Setup, Security, Storage | [Security](security.md), [Storage & Sync](storage-and-sync.md) |
| Provider clients and user credentials | setup/provider/deploy-key routes | Agents, GitHub, Browser Run, Security | [Security](security.md), [API Reference](api-reference.md) |
| Resource/capacity settings | deployment workflow and tier resolver | Operations, Subscription | [CI/CD](ci-cd.md), [Billing](billing.md) |
| Graphify/tooling | preseed manifests and runtime configuration | Agents, Memory | [Preseed](preseed.md), [Vault](vault.md) |

Every row's current default and consumer must be validated against source during changes; this map does not imply requirements absent from it are uncovered.

## Related Documentation
- [Container](container.md#auto-sleep-configurable-sleepafter) - Container startup and auto-sleep configuration
- [Authentication](authentication.md#environment-variables-for-saas-mode) - SaaS mode variables
- [Security](security.md#credential-encryption-at-rest) - Encryption key details
- [CI/CD](ci-cd.md#github-secrets-and-variables) - CI secrets and variables
