# GitHub Integration

Connecting a user's GitHub account, browsing repositories, cloning them into sessions, and letting the in-session agent act on GitHub with the user's own permissions — without the raw token sitting in the container in enterprise mode.

**Domain owner:** Backend (Worker) + Frontend

### Key Concepts

- **Connect GitHub** -- An explicit, additive action (a button in the GitHub panel) that authorizes Codeflare to act as the user on GitHub. It is never the Codeflare login; login stays Cloudflare Access (enterprise) or the existing auth mode.
- **GitHub App (user-to-server)** -- An internal GitHub App, registered and installed on the customer's org, whose user-to-server tokens act **as the user** (commits attributed to them), expire (~8h), and are refreshable. The EMU-reliable path. Codeflare only configures it (Client ID + Secret); no app code and no private key are needed.
- **OAuth App** -- A GitHub OAuth registration that can issue non-expiring tokens or expiring access tokens with rotating refresh tokens.
- **Provider seam** -- One `GithubOAuthProvider` interface with two implementations (App, OAuth) selected by deploy config; everything downstream is provider-agnostic.
- **DeployKeys.githubToken** -- The GitHub credential in the bucket-scoped `deploy-github:<bucket>` record. Connect GitHub and manual PAT entry share this record, independently of Cloudflare.
- **Egress injection** -- In enterprise mode the container holds a non-secret placeholder `GH_TOKEN`; the real per-user token is injected into outbound `github.com` / `api.github.com` requests by a Worker interceptor at the container egress boundary (reusing the AI-Gateway interception layer).

### Out of Scope

- GitHub as a Codeflare login/IdP (login is Cloudflare Access in enterprise; see [Authentication](authentication.md)).
- Webhooks, PR/issue management UI, code review surfaces inside the panel (the panel is connect + repo list + clone only).
- GitHub App installation/bot (server-to-server) tokens — only user-to-server tokens are used, so the agent acts as the user.

### Domain Dependencies

[Authentication](authentication.md) (identity + the OAuth callback), [Security](security.md) (the egress interception layer), [Storage](storage.md) (`bucketName` keying, workspace sync), [Session Lifecycle](session-lifecycle.md) (clone-on-start).

---

### REQ-GITHUB-001: GitHub token capture and storage

**Intent:** A user connects their GitHub account once; Codeflare obtains a per-user token (GitHub App user-to-server in enterprise/EMU, OAuth App in SaaS) and stores it encrypted so the agent can act as the user.

**Applies To:** User

**Acceptance Criteria:**

1. `Connect GitHub` starts the selected provider's authorization flow in link mode. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (redirects to the provider authorize URL with a signed state + connect callback) -->
2. Token storage uses configured at-rest encryption or the accepted [AD32](../../documentation/decisions/README.md#ad32-encryption_key-is-optional) plaintext JSON fallback. <!-- @impl: src/lib/github-token.ts::storeGithubConnection --> <!-- @impl: src/lib/kv-crypto.ts::encryptAndStore --> <!-- @test: src/__tests__/lib/github-token.test.ts (encrypts the token at rest when ENCRYPTION_KEY is set, and round-trips on read) -->
3. The stored token is never returned to the browser. <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: reports connected with login + source when a token exists) --> <!-- @impl: src/lib/github-token.ts::storeGithubConnection --> <!-- @test: src/__tests__/lib/github-token.test.ts (github-token storage & status) -->
4. When resolving a GitHub App or OAuth App grant with recorded expiry, renew when due through the selected provider of the same type or **fail closed**. Startup eligibility is governed by [REQ-GITHUB-006](#req-github-006-other-mode-container-transport). <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @impl: src/lib/github-token.ts::getValidGithubToken --> <!-- @test: src/__tests__/lib/github-token.test.ts (returns a fresh App token without refreshing) --> <!-- @test: src/__tests__/lib/github-token.test.ts (refreshes a near-expiry App token, persists the rotated token+expiry, preserves login) --> <!-- @test: src/__tests__/lib/github-token.test.ts (fails closed (null) when an expired App token has no refresh token) --> <!-- @test: src/__tests__/lib/github-token.test.ts (fails closed (null) when the refresh call fails — never returns the stale token) --> <!-- @test: src/__tests__/lib/github-token.test.ts (rotates a near-expiry OAuth App grant and reads back the new token and expiry) --> <!-- @test: src/__tests__/lib/github-token.test.ts (does not forward an expired OAuth App grant with %s) -->
5. In every mode, prefer Setup KV's selected App or OAuth provider; only unavailable or incomplete Setup permits deploy-env fallback, preferring GitHub App over OAuth App. With neither source supplying a usable provider, the integration is unavailable. <!-- @impl: src/lib/github-token.ts::getGithubProvider --> <!-- @impl: src/lib/github-token.ts::getProviderFromKv --> <!-- @test: src/__tests__/lib/github-token.test.ts (getGithubProvider) -->
6. Outside Enterprise, a manually pasted fine-grained deploy PAT coexists as source `'pat'` and never goes to App/OAuth refresh or revoke endpoints. In Enterprise, [REQ-ENTERPRISE-306](security.md#req-enterprise-306-enterprise-direct-deploy-credential-boundary) governs direct denial and preserves both managed GitHub connections. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/lib/github-token.test.ts (getValidGithubToken) -->
7. The link callback exchanges the code and saves the token, its source, and supplied expiry and refresh metadata in the bucket’s GitHub-only credential record. <!-- @impl: src/lib/github-token.ts::connectGithub --> <!-- @test: src/__tests__/routes/github-auth.test.ts (connects when the state is bound to the session bucket) --> <!-- @test: src/__tests__/lib/github-token.test.ts (App exchange stores token + refresh + expiry + login) --> <!-- @test: src/__tests__/lib/github-token.test.ts (OAuth exchange stores a long-lived token with no refresh/expiry) --> <!-- @test: src/__tests__/lib/github-token.test.ts (OAuth exchange stores expiring grant metadata at rest and renews using the saved refresh token) -->

**Constraints:**

- The former shared GitHub token is never used for authentication, including after disconnect; reconnect or authorized PAT entry saves a current grant. <!-- @impl: src/lib/deploy-credentials.ts::readGithubDeployKeys --> <!-- @impl: src/lib/github-token.ts::storeGithubConnection --> <!-- @impl: src/lib/github-token.ts::clearGithubConnection --> <!-- @test: src/__tests__/lib/github-token.test.ts (does not reuse legacy GitHub credentials before reconnect or after disconnect) --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (stores a new GitHub token after validation and returns masked) --> <!-- @test: src/__tests__/routes/container/lifecycle.test.ts (propagates the %s Cloudflare grant at startup without restoring legacy GitHub) -->
- Scopes: the OAuth App's default `scope` is derived per connect from the requested tier (default `repo gist read:org workflow read:user`; see [REQ-GITHUB-317](#req-github-317-additive-github-connection-and-scope-contract) AC4 and [REQ-GITHUB-013](#req-github-013-connected-github-tokens-grant-gist-access)); the GitHub App's equivalent permissions are fixed at registration and ignore the tier.
- Renew only the observed grant: a mismatch in grant fields or known revisions prevents the replacement write. After losing a proactive renewal race, reuse only a reread grant of the same provider type with the same login (case-insensitive), different access and refresh tokens, and an expiry outside the renewal window. <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @test: src/__tests__/lib/github-token.test.ts (REQ-GITHUB-001: reconciles a lost App renewal (%s)) --> <!-- @test: src/__tests__/lib/github-token.test.ts (REQ-GITHUB-001: a losing OAuth renewal only reuses a fresh same-provider grant (%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (does not overwrite an observed %s change during proactive OAuth App renewal) -->
- OAuth authorization may omit both expiry and refresh token; expiring authorization and renewal replies must include both. Reject incomplete pairs or malformed token bytes before profile lookup, persistence, or replay. <!-- @impl: src/lib/github-token.ts::postToken --> <!-- @test: src/__tests__/lib/github-token.test.ts (an invalid expiring OAuth exchange leaves the stored grant untouched (%j)) --> <!-- @test: src/__tests__/routes/github.test.ts (does not forward an expired OAuth App grant when renewal fails (%s)) -->
- Enterprise GitHub Apps must be **internal** to the customer's enterprise.
- GitHub connection controls use OAuth without manual token paste on the dashboard ([REQ-GITHUB-007](#req-github-007-broaden-the-panel-gate-beyond-enterprise)); Settings → Integrations manages owner Cloudflare connections independently of administrator Browser Run credentials ([REQ-BROWSER-007](browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)).
- Keep non-Enterprise deploy-key PAT behavior; Enterprise direct-credential denial changes neither provider resolution nor legacy handling.

**Priority:** P1

**Dependencies:** [REQ-AUTH-002](authentication.md#req-auth-002-saas-mode-uses-direct-github-oauth), [CON-GH-001](constraints.md#con-gh-001-github-token-encrypted-at-rest-and-never-returned-to-the-browser), [CON-GH-002](constraints.md#con-gh-002-the-real-github-token-never-enters-the-enterprise-container)

**Verification:** Automated: [github-token.test.ts](../../src/__tests__/lib/github-token.test.ts), [github.test.ts](../../src/__tests__/routes/github.test.ts), [github-auth.test.ts](../../src/__tests__/routes/github-auth.test.ts), [lifecycle.test.ts](../../src/__tests__/routes/container/lifecycle.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-333: GitHub App tokens without recorded expiry

**Intent:** Keep stored GitHub App credentials usable when no expiry was supplied.

**Applies To:** User

**Acceptance Criteria:**

1. A GitHub App token without a recorded expiry is used without renewal. <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: proxies the user repos with the stored token and never returns the token) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage)

**Verification:** Automated: [github.test.ts](../../src/__tests__/routes/github.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-002: GitHub panel and repository listing

**Intent:** A panel beside the R2 storage panel lets a user connect GitHub and browse the repositories they can access; it is the default Code browser face whenever GitHub is enabled, with no session-tier gate ([REQ-GITHUB-007](#req-github-007-broaden-the-panel-gate-beyond-enterprise)).

**Applies To:** User

**Acceptance Criteria:**

1. Connection-status inspection reports connection state, connected account login and credential source without exposing the token. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: reports connected with login + source when a token exists) -->
2. The server lists accessible personal and organization repositories using the stored token, which never reaches the browser. <!-- @impl: src/routes/github.ts::REPOS_PER_PAGE --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002 AC2: lists accessible organization repositories across provider pages) --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: proxies the user repos with the stored token and never returns the token) -->
3. Code adds GitHub and Storage browsers below the shared Dashboard overview under [REQ-GITHUB-012](#req-github-012-responsive-github-and-storage-panel-allocation). Deployment gates follow [REQ-GITHUB-007](#req-github-007-broaden-the-panel-gate-beyond-enterprise). <!-- @impl: web-ui/src/components/Dashboard.tsx::effectiveFace --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-002 AC5: flips one GitHub/storage face at a time on mobile) -->
4. Show the account and searchable repository list when connected, or Connect GitHub otherwise. <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-links-acceptance --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (GitHubPanel Component) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-002: disconnected GitHub Browser offers one compact two-strip Connect action with tier selection) -->
5. In the narrow Code Dashboard, the panel shows one flippable GitHub or storage face at a time. <!-- @impl: web-ui/src/components/Dashboard.tsx::effectiveFace --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-002 AC5: flips one GitHub/storage face at a time on mobile) -->
6. The login and repository names link to GitHub in a new tab without triggering clone. Browser links display the repository name alone and retain the full owner-qualified tooltip and accessible name even when truncated. <!-- @impl: web-ui/src/components/github/RepoRow.tsx::RepoRow --> <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (repo name links to the repo on GitHub in a new tab) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-links-acceptance --> <!-- @test: web-ui/src/__tests__/components/RepoRow.test.tsx (REQ-GITHUB-002 AC6: keeps the full repository link identity separate from cloning) -->
7. Dashboard returns reuse loaded repositories and search. The first page refreshes quietly at most once per five minutes on return, never replacing accumulated pages. A credential rejection from the repository list stops quiet refresh. Manual reload and connection changes bypass the freshness window. <!-- @impl: web-ui/src/stores/github.ts::loadStatus --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-002 AC7: reuses fresh repositories and quietly refreshes stale results without clearing search) --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-002 AC7: preserves loaded pages until manual reload or account change) --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (surfaces a rejected credential during a quiet refresh after a successful list) -->

**Constraints:**

- Toolbar order: Search, Sync (refresh), Disconnect or [corporate sign-in](#req-github-336-dashboard-corporate-github-sign-in). <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-links-acceptance -->
- Authenticated GitHub status omits an invalid corporate sign-in URL. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (publishes only a safe configured corporate GitHub sign-in URL) -->
- Panel controls follow the [shared control guidance](../../documentation/lanes/terminal-and-ide.md#github-and-storage-workspace), including the configured sign-in opener.
- If no fresh grant is recovered, a temporary GitHub refresh failure returns `503 GITHUB_REFRESH_UNAVAILABLE`, even if the grant reread fails. Never forward an expired token. Keep a successfully stored OAuth rotation even if its access token expires before forwarding. <!-- @test: src/__tests__/routes/github.test.ts (keeps the rotated OAuth pair without forwarding a token expired at write completion (%s)) --> <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: retries repositories after a transient App token refresh failure (%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (does not forward an expired OAuth App grant when renewal fails (%s)) -->
- On a GitHub `401`, `/repos` may renew the same stored GitHub App or OAuth App grant with recorded expiry and retry the read once with a replacement token. Both reactive rereads must match the rejected grant; the final reread must also match the pre-exchange grant. Compare grant fields and known revisions; missing revision alone is not a mismatch. Do not retry after proactive renewal or replay under a changed connection. <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: does not renew twice when GitHub rejects a proactively renewed grant) --> <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: retries a rejected repository read only once (%s, second rejection=%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: does not retry repository access after the connection was replaced) --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: does not replay after a same-account reconnect during recovery (%s, exchange success=%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (refuses a same-bearer replacement %s exchange (%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (compares revisions learned after an unversioned rejection (changed=%s)) -->
- An unexpected credential-read exception before or after a reactive exchange returns `502 UPSTREAM_ERROR` without replay or writing credentials. Missing, unreadable, unusable, and changed grants retain the original rejection. <!-- @impl: src/routes/github.ts::app --> <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @test: src/__tests__/routes/github.test.ts (reports a rejected %s-exchange credential read without replay or write) --> <!-- @test: src/__tests__/routes/github.test.ts (reports a %s-exchange %s grant without replaying or restoring it) -->
- Distinguish lookup, renewal, and provider failures. Correlate repository rejection with renewal by request ID; `alreadyRenewed` records a skipped second exchange. Changed rereads describe the observed grant; unavailable (including non-string bearers) and unreadable rereads omit grant metadata. Write failures describe the final checked grant. <!-- @impl: src/routes/github.ts::app --> <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> <!-- @test: src/__tests__/routes/github.test.ts (preserves the original 401 and the reactive renewal status (%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (explains why a rejected unversioned App grant was not renewed (%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (distinguishes a grant changing on reread from a provider rejecting the current grant) --> <!-- @test: src/__tests__/routes/github.test.ts (reports a %s-exchange %s grant without replaying or restoring it) -->
- Log only fixed operation and outcome, upstream HTTP status, request ID, and safe grant metadata for repository rejection and renewal: source, opaque revision or its absence, refresh-token and expiry presence, and renewal state. Omit secrets, account identities, payloads, and raw exceptions. <!-- @impl: src/routes/github.ts::logGithubPanelOutcome --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: safe GitHub card diagnostics) -->
- Assign a random grant revision on write and log it only after KV accepts the write. Existing untagged grants remain readable. <!-- @impl: src/lib/github-token.ts::writeDeployKeys --> <!-- @test: src/__tests__/routes/github.test.ts (correlates repository rejections to the encrypted grant actually sent (%s)) --> <!-- @test: src/__tests__/routes/github.test.ts (does not report a grant persisted when KV rejects the write) --> <!-- @test: src/__tests__/routes/github.test.ts (distinguishes a successful exchange from a failed replacement write without replaying) -->
- `/repos` and `/connect` are rate-limited; repo responses never include the token.
- If a signed-in user has no usable GitHub credential, repository listing reports a GitHub connection error without redirecting the Dashboard to Codeflare sign-in. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: reports a connection conflict for an expired App connection after switching to OAuth) --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: rejects malformed App refresh JSON without forwarding a repository request) --> <!-- @test: web-ui/src/__tests__/api/fetch-helper-401-redirect.test.ts (REQ-GITHUB-002: reports the GitHub connection error without navigating away from the Dashboard) -->
- GitHub integration is available across deployment modes without a session-tier gate ([REQ-GITHUB-007](#req-github-007-broaden-the-panel-gate-beyond-enterprise)).
- Only Code shows the enabled browser, first by default even when disconnected.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage)

**Verification:** Automated: [github.test.ts](../../src/__tests__/routes/github.test.ts), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [GitHubPanel.test.tsx](../../web-ui/src/__tests__/components/GitHubPanel.test.tsx), [GitHub store tests](../../web-ui/src/__tests__/stores/github.test.ts), [Repository links](../../web-ui/src/__tests__/components/RepoRow.test.tsx); Manual: [GitHub links acceptance](../../documentation/lanes/terminal-and-ide.md#github-links-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-336: Dashboard corporate GitHub sign-in

**Intent:** Let users sign in to corporate GitHub before connecting their account.

**Applies To:** User

**Acceptance Criteria:**

1. Dashboard Connect offers corporate sign-in only when configured. <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (handles the configured corporate sign-in flow (%s)) -->

2. Escape dismisses the sign-in overlay without leaving the Dashboard or starting authorization. <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (handles the configured corporate sign-in flow (%s)) --> <!-- @manual: documentation/lanes/configuration.md#corporate-github-sign-in-escape-acceptance -->

3. With corporate sign-in configured, the connected Dashboard plug initially opens the overlay without disconnecting. <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (handles the configured corporate sign-in flow (%s)) -->
4. With corporate sign-in configured, Disconnect is an explicit action in the overlay. Without a configured URL, the plug still disconnects directly. <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (handles the configured corporate sign-in flow (%s)) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (clicking Disconnect calls the API and flips to the not-connected state) -->

5. The sign-in link opens in a new tab, leaving the Dashboard intact. <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (handles the configured corporate sign-in flow (%s)) -->
6. After opening the sign-in tab, pressing the opener again resumes authorization; Continue resumes it directly. <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (handles the configured corporate sign-in flow (%s)) -->
7. Outside Enterprise, resuming authorization opens the tier chooser when custom scopes are off. With [custom scopes](setup.md#req-setup-030-custom-integration-oauth-scopes), both resume paths go directly to OAuth. <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (handles the configured corporate sign-in flow (%s)) -->

**Constraints:**

- The sign-in dialog is centered in the viewport on mobile, tablet, and desktop, and its actions remain reachable on short screens. <!-- @impl: web-ui/src/styles/github-panel.css::.github-sign-in-dialog --> <!-- @manual: documentation/lanes/configuration.md#corporate-github-sign-in-escape-acceptance -->
- The sign-in step does not verify login or change OAuth authorization.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing), [REQ-GITHUB-337](#req-github-337-corporate-github-sign-in-configuration)

**Verification:** Automated: [GitHub panel tests](../../web-ui/src/__tests__/components/GitHubPanel.test.tsx); Manual: [Native Escape on Dashboard](../../documentation/lanes/configuration.md#corporate-github-sign-in-escape-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-337: Corporate GitHub sign-in configuration

**Intent:** Let administrators provide a trusted sign-in entry point for their deployment.

**Applies To:** Admin

**Acceptance Criteria:**

1. Administration saves or clears the optional URL; omitting it preserves the saved value. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (saves the corporate GitHub sign-in URL, preserves it on omission, and clears it when blank) -->
2. Invalid URLs are rejected on save. <!-- @impl: src/lib/github-token.ts::parseGithubSignInUrl --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (rejects unsafe GitHub sign-in URL %s) -->

**Constraints:**

- Accept HTTPS on the configured GitHub web host, with a single organization-style slug or an `/orgs/<slug>/sso` or `/enterprises/<slug>/sso` path.
- Reject credentials, query delimiters, and fragment delimiters.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-008](#req-github-008-enterprise-github-provider-configuration-via-setup)

**Verification:** Automated: [Configuration runs](../../src/__tests__/routes/admin-configuration-runs.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-003: Enterprise egress-injected GitHub credentials

**Intent:** In enterprise mode the agent's git/`gh`/API calls to GitHub are authenticated by injecting the user's token at the container egress boundary, so the real token never enters the container.

**Applies To:** System

**Acceptance Criteria:**

1. `github.com`, `api.github.com`, and Copilot's remote GitHub MCP host `api.githubcopilot.com` are registered for outbound HTTPS interception and handled by a GitHub interceptor; AI hosts continue to route to the LLM interceptor. <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-GITHUB-003 AC1: registered GitHub destinations dispatch to GitHub while the AI destination reaches the LLM gateway) --> <!-- @impl: src/container/container-interception.ts::github --> <!-- @impl: src/github-interceptor.ts::interceptedGithubHosts --> <!-- @test: src/__tests__/container/enterprise-llm.test.ts (REQ-GITHUB-003: wires the GitHubInterceptor for the github hosts with the per-session user + bucket props) -->
2. Each mediated git/REST/MCP request decrypts the bound user's token, strips supplied auth, then stamps git Basic, REST bearer plus API version, or Copilot MCP bearer without API version so remote MCP authenticates. <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-GITHUB-003: REST API credential injection) --> <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-GITHUB-003: git Smart-HTTP credential injection) --> <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-GITHUB-003: Copilot remote GitHub MCP credential injection) -->
3. When no valid mediated GitHub token exists, git/REST/MCP fails closed with a clear error and performs no upstream request. <!-- @test: src/__tests__/github-interceptor.test.ts (%s token denies git and MCP without upstream I/O) --> <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-GITHUB-003: fail closed) --> <!-- @test: src/__tests__/github-interceptor.test.ts (fails closed on interrupted App renewal and retries on a later intercepted request) -->
4. Each session can inject only its own user's token, identified solely by the per-session interceptor binding, never the request. <!-- @test: src/__tests__/github-interceptor.test.ts (injects the BOUND bucket token regardless of a real token the request tries to pass through) --> <!-- @impl: src/container/container-interception.ts::github --> <!-- @test: src/__tests__/container/enterprise-llm.test.ts (REQ-GITHUB-003: wires the GitHubInterceptor for the github hosts with the per-session user + bucket props) -->
5. In ordinary non-enterprise human sessions the token reaches the container through the unchanged deploy-credential environment transport; restricted operators retain placeholder transport in every mode (see [REQ-GITHUB-006](#req-github-006-other-mode-container-transport)). <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-GITHUB-003 / REQ-GITHUB-006: emits the real GH_TOKEN unchanged in non-enterprise mode) -->
6. Internal REST metadata lookups send a valid User-Agent. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> <!-- @test: src/__tests__/operators/review-boundary-egress.test.ts (REQ-OPERATOR-053: $name when GitHub requires User-Agent, without staging on check) -->

**Constraints:**

- Enterprise interception is wired only when `ENTERPRISE_MODE=active`, at container start (CA-mount timing — see [REQ-ENTERPRISE-005](models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls)).
- With strict egress active, `GitHubInterceptor` uses `env.EGRESS.fetch` and returns `503 EGRESS_UNAVAILABLE` when unbound; otherwise it uses global fetch ([REQ-ENTERPRISE-016](security.md#req-enterprise-016-strict-gateway-egress)).
- Credential injection, bound-bucket no-spoof scoping, manual redirects, and response hygiene remain identical across both transports.
- Explicit human-native Copilot/OAuth requests use the separate default-off [REQ-ENTERPRISE-090](models-and-routing.md#req-enterprise-090-native-pi-forwarding-under-current-administration-permission) boundary; they never authorize platform-token injection or Operators.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [CON-GH-002](constraints.md#con-gh-002-the-real-github-token-never-enters-the-enterprise-container), [CON-GH-003](constraints.md#con-gh-003-egress-injection-is-scoped-by-the-per-session-binding)

**Verification:** Automated: [github-interceptor.test.ts](../../src/__tests__/github-interceptor.test.ts), [review-boundary-egress.test.ts](../../src/__tests__/operators/review-boundary-egress.test.ts), [enterprise-llm.test.ts](../../src/__tests__/container/enterprise-llm.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-004: Clone a repository into a session

**Intent:** From the panel a user clones a repository into a new or running session, into the workspace, ready for the agent.

**Applies To:** User

**Acceptance Criteria:**

1. Activating any part of the [browser metadata control](#req-github-329-repository-browser-row-metadata) opens the clone picker. <!-- @impl: web-ui/src/components/github/RepoRow.tsx::RepoRow --> <!-- @test: web-ui/src/__tests__/components/RepoRow.test.tsx (REQ-GITHUB-004: clicking %s opens the same clone picker) -->
2. On session creation, startup attempts the `clone` without gating terminal readiness. VS Code retains its existing restore-before-release order. A running-session clone instead targets the authenticated live session. <!-- @test: src/__tests__/routes/github.test.ts (forwards to the container /internal/git-clone and relays a 200) --> <!-- @manual -->
3. The validated repository basename is preserved verbatim as a direct child of the normalized user workspace; cloning refuses an existing target with a clear message. <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-014 AC6+AC7: rejects option-leading refs and refuses an existing target without invoking git) --> <!-- @impl: host/src/git-clone.ts::resolveGitClone --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-004: resolveGitClone validation + dir computation) -->
4. Both live-session and new-session clone actions omit a ref and clone the repository's default branch. <!-- @test: web-ui/src/__tests__/components/GitHubCloneFlow.test.tsx (REQ-GITHUB-004 AC4: choosing a new-session agent sends the eventual creation request without a ref) --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-004 AC4: ${owner} clone checks out the local remote default branch without an explicit ref) --> <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (selecting a running session clones with {repo, sessionId} and NO ref) --> <!-- @impl: host/src/git-clone.ts::buildCloneArgs -->
5. The cloned working tree is ephemeral by default and participates in workspace sync when the user has it enabled. <!-- @impl: host/src/git-clone.ts::resolveGitClone --> <!-- @manual -->
6. The clone panel displays the repository's default branch without offering a branch picker. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @manual -->
7. If Stop cancels a new-session Start before readiness, the launch does not report success. <!-- @impl: web-ui/src/stores/session.ts::createSessionWithClone --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (does not report a successful repository launch when Stop cancels Start) -->

**Constraints:**

- Outside the mobile sheet, anchor below when possible, otherwise use the roomier side (below on ties) and scroll within the available space. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (REQ-GITHUB-004 AC1: fits the measured picker against its trigger on scroll and resize) -->
- Running sessions appear first with agent icons and subtitles, followed by a separate new-session option with the same row layout and left alignment. <!-- @impl: web-ui/src/components/github/ClonePickerOptionRow.tsx::ClonePickerOptionRow --> <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @impl: web-ui/src/components/github/ClonePickerSessionRow.tsx::ClonePickerSessionRow --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (renders the running group before the new-session group through shared option rows) -->
- The running-session clone is authenticated by the existing `CONTAINER_AUTH_TOKEN` Worker→DO mechanism.
- Enterprise egress injection and non-Enterprise human token transport retain the [GitHub credential boundaries](#req-github-006-other-mode-container-transport), including restricted-Operator placeholder isolation.
- Backend clone transport accepts a supplied ref separately; that capability is not a branch-selection control in the panel.


**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type)

**Verification:** Automated: [git-clone.test.js](../../host/__tests__/git-clone.test.js), [github.test.ts](../../src/__tests__/routes/github.test.ts), [ClonePicker.test.tsx](../../web-ui/src/__tests__/components/ClonePicker.test.tsx), [GitHubCloneFlow.test.tsx](../../web-ui/src/__tests__/components/GitHubCloneFlow.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [Browser clone control](../../web-ui/src/__tests__/components/RepoRow.test.tsx); Manual: [GitHub clone acceptance](../../documentation/lanes/architecture.md#github-clone-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-322: Clone launch recovery

**Intent:** Explain an incomplete new-session launch and let the user start the saved session.

**Applies To:** User

**Acceptance Criteria:**

1. When a new-session Start cancelled by Stop settles, the clone picker shows failure without closing if it is still open. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (disables controls while launching and keeps the picker open after a cancelled repository launch) -->
2. After a saved clone session fails to start, **Retry Start** starts that session without creating another. Retry stays unavailable while Stop or Kill owns confirmation, or while the session is absent from the list. <!-- @impl: web-ui/src/stores/session.ts::retryCloneStart --> <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (retries Start on the saved session rather than creating another session) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (retains the clone session ID after Start fails and can start that same session) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (does not report a successful repository launch when Stop cancels Start) --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (disables controls while launching and keeps the picker open after a cancelled repository launch) --> <!-- @test: web-ui/src/__tests__/stores/session-kill.test.ts (stops the replacement while the superseded Stop response is pending) --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (keeps a failed Start that settles while closed, even across catalog omissions) -->
3. Reopening the picker for the same repository retains its pending Start or the failed session available for retry. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (focuses Close and preserves the pending launch across dismissal and reopen) --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (keeps a failed Start that settles while closed, even across catalog omissions) -->
4. Confirmed deletion clears saved recovery. A late Start result cannot restore it. <!-- @impl: web-ui/src/stores/session.ts::deleteSession --> <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (clears the saved pending clone when Delete settles before Start) --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (offers new sessions on reopen after deletion despite a late Start result) -->
5. An accepted Running state clears failed recovery. A catalog Running row superseded by newer Stopped status does not. <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (retires recovery when the catalog alone confirms Running) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (preserves recovery when batch Stopped supersedes catalog Running (%s)) -->
6. A Vibe clone does not replace saved Code recovery for the same repository. <!-- @impl: web-ui/src/stores/clone-attempts.ts::setCloneAttempt --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (preserves the saved Code retry after a successful Vibe clone of the same repository) -->
7. A retry starts the saved session on its originally requested surface, even if the picker is reopened in another mode. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @impl: web-ui/src/stores/session.ts::retryCloneStart --> <!-- @test: web-ui/src/__tests__/components/GitHubCloneFlow.test.tsx (retries a saved Vibe clone from Code on its original Chat surface) --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (retries the original Chat surface from Code after a failed Vibe clone) -->

**Constraints:** Vibe shows only saved Vibe recovery; Code can also retry a saved Vibe launch when no Code recovery is pending.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session)

**Verification:** Automated: [ClonePicker.test.tsx](../../web-ui/src/__tests__/components/ClonePicker.test.tsx), [session store](../../web-ui/src/__tests__/stores/session.test.ts), [Kill confirmation](../../web-ui/src/__tests__/stores/session-kill.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-328: Clone picker focus and dismissal

**Intent:** Keep the shared Clone picker operable without a pointer.

**Applies To:** User

**Acceptance Criteria:**

1. Opening the picker moves focus inside. Tab and Shift+Tab stay inside; Escape or Close dismisses it and returns focus to the trigger if still present. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/RepoRow.test.tsx (keeps keyboard focus in the clone dialog and returns it on Escape) -->
2. While Start is pending, focus moves to Close, which remains usable. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (focuses Close and preserves the pending launch across dismissal and reopen) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session)

**Verification:** Automated: [RepoRow](../../web-ui/src/__tests__/components/RepoRow.test.tsx), [ClonePicker](../../web-ui/src/__tests__/components/ClonePicker.test.tsx)

**Status:** Implemented

---

### REQ-GITHUB-014: Clone-created session resume

**Intent:** A session created from a repository retries its original clone safely when ephemeral workspace storage is absent after resume.

**Applies To:** User

**Acceptance Criteria:**

1. Resume re-applies the tracked repository list with the original repository first. Attempts follow [REQ-GITHUB-016](#req-github-016-tracked-repository-restoration). Terminal readiness does not wait for them. <!-- @impl: src/lib/clone-targets.ts::buildCloneTargets --> <!-- @impl: src/container/container-router.ts::dispatchInternalRoute --> <!-- @impl: src/container/container-env.ts::applyPrefsOnRestart --> <!-- @test: src/__tests__/container/container-router.test.ts (REQ-GITHUB-014 AC1: restores the clone directive when a stopped session resumes with a fresh container) -->
2. A failed container configuration request blocks the Start attempt when it carries either the original clone directive or a nonempty tracked target list. This is separate from a later Git clone failure. <!-- @impl: src/routes/container/lifecycle-init.ts::configureContainerDO --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (REQ-GITHUB-014 AC2: blocks resume when clone restoration returns an unexpected status) --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (REQ-GITHUB-014 AC2: blocks resume when clone restoration cannot reach the container) --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (REQ-GITHUB-014 AC2: tracked-only restoration %s controls startup) -->
3. Startup makes one clone attempt per missing tracked target within the restore budget of [REQ-GITHUB-016](#req-github-016-tracked-repository-restoration). <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-016 AC1: restores a deleted branch using available branches and continues after failures) -->
4. A failed clone attempt is logged. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-014 AC4+AC5: logs a clone failure and continues startup successfully) -->
5. A failed clone attempt does not block startup. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-014 AC4+AC5: logs a clone failure and continues startup successfully) -->
6. An existing target remains unchanged. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-014 AC6+AC7: rejects option-leading refs and refuses an existing target without invoking git) -->
7. Git is not invoked for an existing target. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-014 AC6+AC7: rejects option-leading refs and refuses an existing target without invoking git) -->

**Constraints:** Clone authentication continues to use the per-mode credential path defined by [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session).

**Priority:** P1

**Dependencies:** [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session), [REQ-SESSION-001](session-lifecycle.md#req-session-001-session-creation-with-name-and-agent-type)

**Verification:** Automated: [container-router.test.ts](../../src/__tests__/container/container-router.test.ts), [container-lifecycle-helpers.test.ts](../../src/__tests__/routes/container-lifecycle-helpers.test.ts), [git-clone.test.js](../../host/__tests__/git-clone.test.js)

**Status:** Implemented

---

### REQ-GITHUB-015: Workspace repository tracking

**Intent:** A session retains a bounded, validated inventory of the GitHub repositories currently present in its workspace.

**Applies To:** User

**Acceptance Criteria:**

1. Track top-level checkouts with an eligible GitHub URL, regardless of how they arrived. Use `origin` if present or the sole remote otherwise; skip checkouts without `origin` that have zero or multiple remotes. <!-- @impl: host/src/metrics.ts::collectWorkspaceRepos --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: host/__tests__/workspace-repos.test.js (REQ-GITHUB-015 AC1: workspace repository inventory) --> <!-- @test: host/__tests__/workspace-repos.test.js (tracks a sole non-origin GitHub remote without guessing among multiple remotes) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-GITHUB-015 AC1: tracks the repositories the container reports in its workspace) -->
2. A repository removed from the workspace is removed from tracking. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-GITHUB-015 AC1: stops tracking a repository the user removed from the workspace) -->
3. Tracking rejects malformed repository or branch identities. <!-- @impl: src/lib/clone-targets.ts::normalizeTrackedClones --> <!-- @test: src/__tests__/lib/clone-targets.test.ts (REQ-GITHUB-015 AC2: normalizeTrackedClones) --> <!-- @test: src/__tests__/container-metrics.test.ts (REQ-GITHUB-015 AC2: refuses malformed reported repositories and leaves tracking untouched) -->
4. Tracking retains at most 20 repositories. <!-- @impl: src/lib/clone-targets.ts::normalizeTrackedClones --> <!-- @test: src/__tests__/lib/clone-targets.test.ts (REQ-GITHUB-015 AC4: retains at most 20 repositories) -->
5. The tracked inventory has a stable order independent of report order. <!-- @impl: src/lib/clone-targets.ts::normalizeTrackedClones --> <!-- @test: src/__tests__/lib/clone-targets.test.ts (REQ-GITHUB-015 AC2: orders entries stably regardless of report order) -->
6. A stale host inventory cannot erase a clone tracked after the authority read that precedes the fresh inventory scan; a fresh observation can still reconcile removals. <!-- @impl: src/lib/session-repository.ts::updateTrackedClones --> <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-GITHUB-015 AC6: %s host inventory cannot erase a clone committed while the scan is in flight) --> <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-GITHUB-319: stale host inventory cannot erase a clone but fresh inventory can reconcile removals) -->

**Notes:** [Inventory admission](../../documentation/lanes/container.md#runtime-recovery-and-status) distinguishes a missing inventory from an authoritative empty list.

**Constraints:**

- The inventory limit does not restrict which repositories the user may clone or how many they may clone. Repository-panel tracking follows [REQ-GITHUB-319](#req-github-319-repository-panel-clone-handoff).
- Repository identities reported from a container are untrusted input and are revalidated before reaching a clone.
- Inventory collection inspects at most 20 workspace directories within an eight-second aggregate deadline including filesystem discovery; an incomplete scan is withheld so it cannot prune prior tracking. <!-- @test: host/__tests__/workspace-repos.test.js (REQ-GITHUB-015: withholds inventory when ${method} stalls past the scan deadline) --> <!-- @impl: host/src/metrics.ts::collectWorkspaceRepos --> <!-- @test: host/__tests__/workspace-repos.test.js (REQ-GITHUB-015: distinguishes an unavailable workspace from an empty workspace) --> <!-- @test: host/__tests__/workspace-repos.test.js (REQ-GITHUB-015: withholds the whole inventory when a checkout cannot be inspected) --> <!-- @test: host/__tests__/workspace-repos.test.js (REQ-GITHUB-015: a failed scan omits inventory from the authenticated observation) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-GITHUB-015: retains the restore list when inventory is unavailable but reconciles a complete empty scan) -->
- The coordinator reads lifecycle authority before requesting fresh inventory, then fences its write on the observed revision. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (REQ-GITHUB-015 AC6: %s host inventory cannot erase a clone committed while the scan is in flight) -->

**Priority:** P1

**Dependencies:** [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session)

**Verification:** Automated: [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts), [session-d1-lifecycle.test.ts](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [workspace-repos.test.js](../../host/__tests__/workspace-repos.test.js), [container-metrics.test.ts](../../src/__tests__/container-metrics.test.ts), [clone-targets.test.ts](../../src/__tests__/lib/clone-targets.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-319: Repository-panel clone handoff

**Intent:** Persist the bounded restore inventory for repository-panel clones without waiting for a later inventory report or limiting cloning.

**Applies To:** User

**Acceptance Criteria:**

1. Before returning panel clone success, add the clone as a candidate, then persist the validated, stably ordered inventory of at most 20 entries. The cap does not prevent cloning or guarantee the new clone is retained. <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-319 AC1+AC2: successful overflow clones persist only twenty candidates for the next restore) --> <!-- @impl: src/routes/github.ts::app.post('/clone', --> <!-- @impl: src/lib/clone-targets.ts::normalizeTrackedClones --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-015 AC3: tracks the repository on the session as soon as the clone succeeds) --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-015 AC6: does not return clone success when session persistence fails) --> <!-- @test: src/__tests__/lib/clone-targets.test.ts (REQ-GITHUB-015 AC2: orders entries stably regardless of report order) --> <!-- @test: src/__tests__/lib/clone-targets.test.ts (REQ-GITHUB-015 AC4: retains at most 20 repositories) --> <!-- @impl: src/lib/session-repository.ts::appendTrackedClone -->
2. A panel clone retained in the persisted inventory immediately before a stop is included in the next resume directive. Overflow is intentionally omitted from automatic restore via that inventory. <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-319 AC1+AC2: successful overflow clones persist only twenty candidates for the next restore) --> <!-- @impl: src/lib/clone-targets.ts::buildCloneTargets --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-015 AC3: tracks the repository on the session as soon as the clone succeeds) --> <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer -->
3. Overlapping successful appends do not erase one another within the inventory bound. <!-- @test: src/__tests__/lib/session-authority-outcomes.test.ts (REQ-GITHUB-319 AC3: overlapping appends both reach the next restore directive) --> <!-- @impl: src/lib/session-repository.ts::appendTrackedClone -->
4. After a successful checkout, exhausted inventory conflicts return `409 CLONE_TRACKING_UNCONFIRMED`. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-319: an existing checkout is reported separately when tracking retries exhaust) -->
5. The clone outcome notice clears five seconds after success. <!-- @impl: web-ui/src/stores/session.ts::cloneRepositoryIntoSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320 AC6: Dashboard clone notification survives picker dismissal and clears after success) -->
6. Existing-folder, unconfirmed tracking and failure notices remain dismissible. <!-- @impl: web-ui/src/stores/session.ts::cloneRepositoryIntoSession --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320 AC6: %s clone outcomes remain dismissible) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320 AC6: renders live-clone identity and outcomes in the shared notice) -->
7. The notice distinguishes a checkout with unconfirmed tracking from a failed clone. <!-- @impl: web-ui/src/api/github.ts::cloneIntoSession --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320 AC6: renders live-clone identity and outcomes in the shared notice) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320 AC6: %s clone outcomes remain dismissible) -->

**Constraints:** Inventory bounds and identity validation from [REQ-GITHUB-015](#req-github-015-workspace-repository-tracking) remain in force. The separate creation-time clone directive is governed by [REQ-GITHUB-014](#req-github-014-clone-created-session-resume).

**Priority:** P1

**Dependencies:** [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session), [REQ-GITHUB-015](#req-github-015-workspace-repository-tracking)

**Verification:** Automated: [session-authority-outcomes.test.ts](../../src/__tests__/lib/session-authority-outcomes.test.ts), [github.test.ts](../../src/__tests__/routes/github.test.ts), [clone-targets.test.ts](../../src/__tests__/lib/clone-targets.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx)

**Status:** Implemented

---

### REQ-GITHUB-016: Tracked repository restoration

**Intent:** A resumed session restores its tracked repositories without allowing a failed restoration to prevent use of the session.

**Applies To:** User

**Acceptance Criteria:**

1. Within AC3’s overall budget, Resume attempts tracked repositories with missing folders. It fetches available branches. When a saved branch or tag is supplied, it tries that ref first, then other available branches if checkout fails. <!-- @impl: src/lib/clone-targets.ts::buildCloneTargets --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: src/__tests__/container/container-router.test.ts (REQ-GITHUB-015 AC4: restores every tracked repository when a stopped session resumes) --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (REQ-GITHUB-015 AC4: forwards every tracked repository with the session repository first) --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-016 AC1: restores a deleted branch using available branches and continues after failures) -->
2. Resume leaves an existing workspace folder untouched. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-015 AC4: restores every tracked repository in order and leaves an existing folder alone) -->
3. No restore attempt starts after the configurable overall budget (180 seconds by default) is spent; the budget does not stop an attempt already in progress. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-015 AC5: stops attempting repositories once the overall budget is spent) -->
4. Each restore attempt uses a configurable per-repository timeout of 120 seconds by default. A value of `0` disables it, and larger values are not clamped. <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-016 AC4: restore timeout settings at the executable boundary) --> <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-015 AC5: abandons a repository that exceeds its own time limit and still tries the next) -->
5. Restore never waits for interactive credentials. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-015 AC6+AC7: never prompts for credentials, logs failures, and always reaches autostart) -->
6. Every abandoned or failed restore attempt is logged. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-015 AC6+AC7: never prompts for credentials, logs failures, and always reaches autostart) -->
7. Restore failure does not prevent the session from reaching a usable state. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-015 AC6+AC7: never prompts for credentials, logs failures, and always reaches autostart) -->

**Constraints:**

- Restore authentication continues to use the per-mode credential path defined by [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session).
- Two tracked repositories sharing one folder name collide on the workspace layout of [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session) AC3; the second is skipped rather than merged.
- Uncommitted work and local-only branches are restored by workspace sync ([REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start)), not by this restore.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session), [REQ-GITHUB-014](#req-github-014-clone-created-session-resume), [REQ-GITHUB-015](#req-github-015-workspace-repository-tracking), [REQ-SESSION-006](session-lifecycle.md#req-session-006-user-can-stop-restart-and-delete-sessions)

**Verification:** Automated: [git-clone.test.js](../../host/__tests__/git-clone.test.js), [container-router.test.ts](../../src/__tests__/container/container-router.test.ts), [container-lifecycle-helpers.test.ts](../../src/__tests__/routes/container-lifecycle-helpers.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-320: Nonblocking terminal repository restore notice

**Intent:** Users can open a ready terminal while restoration continues and follow repository cloning into running sessions through the same nonblocking notification.

**Applies To:** User

**Acceptance Criteria:**

1. Terminal Open becomes available after normal terminal readiness, even while repository restore runs. <!-- @impl: entrypoint.sh::complete_managed_curation_startup --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-GITHUB-320: Ready carries a nonblocking repository restore state and repository names (%s)) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320: enables Open while restoration runs and shows its later partial outcome) -->
2. The startup restore reports an aggregate success or issues result. Failed or aborted work reports issues. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-320: publishes successful and partial restore outcomes) -->
3. A floating notice follows the current restore without shifting Dashboard metrics or requiring an open view. The same notice stays mounted across Chat/Code switches. Success clears automatically; no notice appears when no clone is needed. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the repository restore notice visible across Classic Chat and Terminal switches) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320: shows restore progress on the Dashboard and dismisses a partial outcome) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320: places restore notice after the open session tabs and dismisses it while restoring) --> <!-- @manual --> <!-- @impl: web-ui/src/stores/session.ts::watchRepositoryRestore -->
4. On touch layouts, the notice sits below Code tabs or the open Vibe Chat header. Compact Chat clears the notice without shrinking when space allows. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.repository-restore-anchor--chat --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkShortCloneClearance) --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320 AC4: puts running Vibe clone progress below the header outside the compact Chat body) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320: places restore notice after the open session tabs and dismisses it while restoring) --> <!-- @manual -->
5. Every notice has an accent-colored dismiss button with a tap target of at least 44 × 44 CSS pixels. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320: places restore notice after the open session tabs and dismisses it while restoring) --> <!-- @manual -->
6. Selecting a running-session clone target immediately closes the picker and shows repository/session identity in the shared notice. <!-- @impl: web-ui/src/stores/session.ts::cloneRepositoryIntoSession --> <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (REQ-GITHUB-320 AC6: closes immediately and stays closed after a %s clone outcome) --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320 AC6: renders live-clone identity and outcomes in the shared notice) -->
7. Cloning does not start or select a session or alter readiness. Different sessions have independent notices; dismissal or a newer clone prevents late responses from reviving or overwriting the notice. <!-- @impl: web-ui/src/stores/session.ts::cloneRepositoryIntoSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320 AC6: Dashboard clone notification survives picker dismissal and clears after success) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320 AC7: dismissed and superseded clone responses cannot replace the current notice) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320 AC7: concurrent sessions keep independent clone notifications) -->

**Constraints:**

- Already-present targets remain untouched. Inventory is withheld until the startup restore loop ends. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @impl: host/src/metrics.ts::isWorkspaceInventoryReady --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-320 AC2: health withholds workspace inventory during the actual restore loop and publishes it after completion) -->
- Missing detail or a missing/older generation consumes the retry budget. A matching confirmed stop or error, a replacement generation, lost local ownership, or exhaustion ends tracking without proving success. <!-- @impl: web-ui/src/stores/session.ts::watchRepositoryRestore --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-GITHUB-320: enables Open while restoration runs and shows its later partial outcome) -->
- Clone outcome and dismissal rules are defined in [REQ-GITHUB-319 AC5–7](#req-github-319-repository-panel-clone-handoff).

**Priority:** P1

**Dependencies:** [REQ-GITHUB-016](#req-github-016-tracked-repository-restoration), [REQ-SESSION-015](session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)

**Verification:** Automated: [git-clone.test.js](../../host/__tests__/git-clone.test.js), [container-status.test.ts](../../src/__tests__/routes/container-status.test.ts), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [ClonePicker.test.tsx](../../web-ui/src/__tests__/components/ClonePicker.test.tsx); Manual: [Repository restore notice](../../documentation/lanes/terminal-and-ide.md#repository-restore-notice)

**Status:** Implemented

---

### REQ-GITHUB-326: Repository names in resume notices

**Intent:** Identify the repositories associated with the current restore notice.

**Applies To:** User

**Acceptance Criteria:**

1. The resume notice lists repository names from the observed launch’s restore targets when available; otherwise it shows the session name. <!-- @impl: host/src/metrics.ts::getRepositoryRestoreRepos --> <!-- @test: host/__tests__/git-clone.test.js (REQ-GITHUB-320 AC2: health withholds workspace inventory during the actual restore loop and publishes it after completion) --> <!-- @impl: src/routes/container/status.ts::app --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320: lists repositories instead of the session name when available) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-320: shows restore progress on the Dashboard and dismisses a partial outcome) --> <!-- @test: src/__tests__/routes/container-status.test.ts (REQ-GITHUB-320: Ready carries a nonblocking repository restore state and repository names (%s)) --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (should trigger container start and send initial progress) -->
2. An overflowing repository list can be scrolled by touch and keyboard while Dismiss remains visible. <!-- @manual: documentation/lanes/terminal-and-ide.md#repository-restore-notice -->

**Constraints:** The list is not a per-repository outcome. Manual clone notices and restore timing are unchanged.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-320](#req-github-320-nonblocking-terminal-repository-restore-notice)

**Verification:** Automated: [Host restore](../../host/__tests__/git-clone.test.js), [Startup status](../../src/__tests__/routes/container-status.test.ts), [Start client](../../web-ui/src/__tests__/api/client.test.ts), [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Repository restore notice](../../documentation/lanes/terminal-and-ide.md#repository-restore-notice)

**Status:** Planned

---

### REQ-GITHUB-005: Disconnect and offboarding revocation

**Intent:** Ordinary disconnect removes local GitHub credentials after best-effort provider revocation.

**Applies To:** User

**Acceptance Criteria:**

1. GitHub disconnect attempts App/OAuth revocation using the currently selected provider. The connection does not record its issuing client, so a provider or client change can prevent revocation. <!-- @impl: src/lib/github-token.ts::disconnectGithub --> <!-- @test: src/__tests__/routes/github.test.ts (revokes + clears the token and returns success) --> <!-- @test: src/__tests__/lib/github-token.test.ts (revokes at GitHub and clears the field for an app/oauth token) -->
2. Disconnect clears local GitHub fields even when provider configuration, network access, or revocation fails. <!-- @impl: src/lib/github-token.ts::disconnectGithub --> <!-- @test: src/__tests__/lib/github-token.test.ts (REQ-GITHUB-005 AC2: provider failure clears GitHub fields while preserving unrelated deploy keys) --> <!-- @test: src/__tests__/lib/github-token.test.ts (fails open and clears an OAuth token when provider revocation returns non-success) --> <!-- @test: src/__tests__/lib/github-token.test.ts (fails open and clears an OAuth token when provider revocation rejects) -->
3. Disconnect removes the GitHub-only credential record. <!-- @impl: src/lib/github-token.ts::disconnectGithub --> <!-- @test: src/__tests__/lib/github-token.test.ts (fails open and clears an OAuth token when provider configuration is unavailable) -->
4. A manually-pasted PAT is cleared but not sent to the GitHub revoke endpoint. <!-- @impl: src/lib/github-token.ts::disconnectGithub --> <!-- @test: src/__tests__/lib/github-token.test.ts (does NOT call GitHub revoke for a manually-pasted PAT but still clears it) -->

**Constraints:** Administrator-requested offboarding uses the strict revocation contract in [REQ-AUTH-026](authentication.md#req-auth-026-admin-user-offboarding), not ordinary disconnect. Ordinary disconnect leaves retired grants untouched. <!-- @test: src/__tests__/lib/github-token.test.ts (ordinary disconnect neither revokes nor removes a retired OAuth grant) -->

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage)

**Verification:** Automated: [github-token.test.ts](../../src/__tests__/lib/github-token.test.ts), [github.test.ts](../../src/__tests__/routes/github.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-006: Other-mode container transport

**Intent:** Ordinary SaaS / non-enterprise human sessions retain the existing GitHub deploy-credential environment transport; restricted operator containers retain placeholder isolation regardless of deployment mode.

**Applies To:** System

**Acceptance Criteria:**

1. Only a claimed fresh non-Enterprise start resolves an expiring OAuth App grant. Session tools receive no `GH_TOKEN` if the resolution fails or the bearer expires before native startup. Ordinary human sessions retain the existing PAT transport; restricted Operators get no token or only the non-secret placeholder. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-GITHUB-003 / REQ-GITHUB-006: emits the real GH_TOKEN unchanged in non-enterprise mode) --> <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @impl: src/container/index.ts::launchSession --> <!-- @test: src/__tests__/routes/container/lifecycle.test.ts (REQ-GITHUB-006: sends an appropriate startup credential snapshot (%s)) --> <!-- @test: src/__tests__/container/session-stop.test.ts (starts with only a usable OAuth bearer (%s)) --> <!-- @test: src/__tests__/container/session-stop.test.ts (does not renew or change a grant on repeat or unclaimed Start) --> <!-- @impl: src/container/github-oauth-entrypoint.mjs::githubOAuthEntrypoint --> <!-- @test: host/__tests__/entrypoint-credentials.test.js (omits an OAuth bearer that expired after SDK entry) -->
2. Enterprise starts with a connected GitHub credential receive the non-secret placeholder. Unconnected starts receive no `GH_TOKEN`. The real token stays out of the container and is injected at egress per [REQ-GITHUB-003](#req-github-003-enterprise-egress-injected-github-credentials). <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-GITHUB-003 / REQ-GITHUB-006: emits a NON-SECRET placeholder GH_TOKEN in enterprise mode (real token never enters the container)) -->

**Constraints:**

- Stop and Kill can cancel the startup wait. Cancellation prevents a new exchange; an already-dispatched exchange may complete guarded persistence. <!-- @impl: src/container/index.ts::launchSession --> <!-- @test: src/__tests__/container/session-stop.test.ts (settles %s while OAuth renewal is pending (%s)) -->
- In ordinary non-Enterprise human sessions, this is leakage hygiene, not containment: the agent can read its own user's token.
- Restricted Operators never receive the real token in any mode; outbound substitution remains owner-bound. A disconnected session's next start omits `GH_TOKEN`; this does not rewrite a running process environment.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-GITHUB-003](#req-github-003-enterprise-egress-injected-github-credentials)

**Verification:** Automated: [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [startup route tests](../../src/__tests__/routes/container/lifecycle.test.ts), [native launch tests](../../src/__tests__/container/session-stop.test.ts), [entrypoint credential tests](../../host/__tests__/entrypoint-credentials.test.js)

**Status:** Implemented

---

### REQ-GITHUB-007: Broaden the panel gate beyond enterprise

<!-- Title retains "Broaden ... beyond enterprise" for anchor stability; the gate is now
     broadened all the way — the GitHub panel renders in Code whenever GitHub is enabled, with no
     session-tier (advanced) entitlement. Originally enterprise-only, then advanced-in-any-mode
     (REQ-GITHUB-007 v1), now enabled-in-any-mode. -->

**Intent:** Make the GitHub repository panel + Storage browser available in every mode whenever GitHub is enabled — GitHub leads as the default Code browser face for every session, with **no session-tier gate**. Enterprise is unchanged.

**Applies To:** User

**Acceptance Criteria:**

1. The panel backend is available in every mode. <!-- @impl: src/routes/github.ts::githubFeatureEnabled --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-007: reports enabled outside enterprise too (panel available in every mode)) --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: reports enabled + not connected in enterprise with no token) --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-007: reports the same connection conflict in non-enterprise) -->
2. GitHub has **no session-tier entitlement**. When enabled it leads the Code Dashboard, connected or not. <!-- @impl: web-ui/src/components/Dashboard.tsx::effectiveFace --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (Dashboard / REQ-SUB-019 (session limit popup in frontend)) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (renders nothing when status.enabled is false) -->
3. Code uses panel flipping across deployment modes. Vibe follows [REQ-GITHUB-321](#req-github-321-vibe-dashboard-browser-disclosure); disabled GitHub leaves Storage alone. <!-- @impl: web-ui/src/components/Dashboard.tsx::effectiveFace --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (Dashboard / REQ-SUB-019 (session limit popup in frontend)) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing), [REQ-GITHUB-006](#req-github-006-other-mode-container-transport), [REQ-AUTH-015](authentication.md#req-auth-015-guided-onboarding-flow), [REQ-AGENT-018](agents.md#req-agent-018-push--deploy-credential-management-ui)

**Verification:** Automated: [github.test.ts](../../src/__tests__/routes/github.test.ts), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx)

**Status:** Implemented

---

### REQ-GITHUB-317: Additive GitHub connection and scope contract

**Intent:** Keep the OAuth connect/disconnect capability decoupled from the dashboard panel so a user can also connect GitHub from Guided Setup and the Settings accordion. Connect stays the additive OAuth flow ([REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage)) — never a login-scope escalation, never a manually-pasted PAT. Enterprise is unchanged.

**Applies To:** User

**Acceptance Criteria:**

1. Connect, callback, and disconnect require authentication but not enabled GitHub, allowing Guided Setup and Settings access without the dashboard panel; only status, repos, and clone require enablement. <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-317 AC1+AC3: %s nonadvanced connection is additive and authentication guards every connection action) --> <!-- @impl: src/routes/github.ts::REPOS_PER_PAGE --> <!-- @test: src/__tests__/routes/github.test.ts (is reachable for a non-advanced authed user in non-enterprise (connect is not panel-gated)) -->
2. Dashboard, Guided Setup, and Settings use the same OAuth connect/disconnect interaction contract while retaining surface-specific visual chrome; the reusable card accepts surface styling without changing navigation or disconnect behavior. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/connect/OAuthConnectCard.test.tsx (OAuthConnectCard) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (GitHubPanel Component) -->
3. GitHub uses additive OAuth and existing per-user token transport; enterprise retains egress injection ([REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-GITHUB-003](#req-github-003-enterprise-egress-injected-github-credentials), [REQ-GITHUB-006](#req-github-006-other-mode-container-transport)). <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-317 AC1+AC3: %s nonadvanced connection is additive and authentication guards every connection action) --> <!-- @test: src/__tests__/github-interceptor.test.ts (REQ-GITHUB-317 AC3: restricted Operator keeps GitHub credentials mediated in enterprise=%s) --> <!-- @impl: src/lib/github-token.ts::connectGithub --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (buildEnvVars (REQ-SESSION-016 AC3) / REQ-MEM-010 AC4 (USER_TIMEZONE feeds capture pipeline)) -->
4. With custom scopes off, the server maps the connect URL's `tier` to the OAuth-App scope catalog. GitHub Apps use fixed permissions. <!-- @impl: src/lib/oauth-scopes.ts::githubScopeForTier --> <!-- @test: src/__tests__/routes/github.test.ts (feeds the scope tier into the OAuth-App authorize scope param) -->
5. Every OAuth App connection tier requests `read:user` so GitHub can return account-owned repository counters. Existing grants are not modified automatically. <!-- @impl: src/lib/oauth-scopes.ts::githubScopeForTier --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-317 AC5: requests read:user for the %s OAuth-App connection) -->
6. With custom scopes enabled, the GitHub OAuth App authorization redirect requests exactly the saved list, ignoring `tier` and `scope` query parameters. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-SETUP-030: uses only saved scopes for GitHub OAuth Apps and never for GitHub Apps) -->
7. GitHub connection status reports when custom scopes apply without returning the saved list. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-SETUP-030: uses only saved scopes for GitHub OAuth Apps and never for GitHub Apps) -->

**Constraints:**

- Ordinary non-enterprise human sessions carry the real token in the container env (leakage-hygiene only, not agent-containment); restricted operators retain the non-secret placeholder regardless of Enterprise mode, as in [REQ-GITHUB-006](#req-github-006-other-mode-container-transport).
- The scope catalog lives server-side; the client sends only the tier name (untrusted, normalized to a known tier, default `recommended`). [REQ-SETUP-030](setup.md#req-setup-030-custom-integration-oauth-scopes) governs custom lists.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing), [REQ-GITHUB-006](#req-github-006-other-mode-container-transport), [REQ-AUTH-015](authentication.md#req-auth-015-guided-onboarding-flow), [REQ-AGENT-018](agents.md#req-agent-018-push--deploy-credential-management-ui)

**Verification:** Automated: [github.test.ts](../../src/__tests__/routes/github.test.ts), [OAuthConnectCard.test.tsx](../../web-ui/src/__tests__/components/connect/OAuthConnectCard.test.tsx), [oauth-scopes.test.ts](../../src/__tests__/lib/oauth-scopes.test.ts), [github-interceptor.test.ts](../../src/__tests__/github-interceptor.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-008: Enterprise GitHub provider configuration via Setup

<!-- Title retains "Enterprise" for anchor stability; provider config is now admin-gated
     in every mode (see AC5). Originally enterprise-only, broadened with REQ-GITHUB-007. -->

**Intent:** Admins (in any deployment mode) configure the GitHub provider (GitHub App or OAuth App) and its credentials in the Setup wizard — persisted to KV — so GitHub integration works without GitHub-Actions or Cloudflare-secret access, mirroring the admin-global Browser Rendering token ([REQ-BROWSER-007](browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)).

**Applies To:** Admin

**Acceptance Criteria:**

1. The Setup wizard offers a GitHub App or OAuth App chooser, and selecting a provider reveals its Client ID and Client Secret inputs. <!-- @impl: web-ui/src/components/setup/GitHubProviderChooser.tsx::GitHubProviderChooser --> <!-- @test: web-ui/src/__tests__/components/GitHubProviderChooser.test.tsx (GitHubProviderChooser) -->
2. Switching providers preserves the inactive provider's saved credentials. <!-- @impl: src/lib/kv-keys.ts::SETUP_KEYS --> <!-- @manual: Configure both provider types, switch between them, and confirm each provider's saved values remain available. -->
3. On an admin save in any mode, provider type and client IDs remain non-secret and each client secret is encrypted at rest. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-GITHUB-008: persists the provider type + client id (plain) and the secret (encrypted)) -->
4. Blank secrets preserve stored values. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-SETUP-024: preserves saved OAuth secrets when replacements are blank in %j) --> <!-- @manual -->
5. In every mode, including non-enterprise, provider prefill returns the provider type, both client IDs and a `…ClientSecretSet` stored-secret-presence Boolean per provider, never a client secret. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (GET /prefill returns provider type + client ids + secret-set flags, never the secrets) --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (REQ-GITHUB-008: enterprise GitHub provider config prefill (masked)) -->
6. Provider config is **admin-gated in every mode** (the existing Setup admin gate), no longer behind the Enterprise-mode gate. <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-GITHUB-008 AC6: %s nonadmin GitHub provider save preserves all configuration) --> <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @impl: src/routes/setup/index.ts::createConditionalSetupAuth --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (persists the GitHub provider config in non-enterprise (no ENTERPRISE_MODE)) --> <!-- @test: src/__tests__/routes/setup-enterprise-groups.test.ts (REQ-AGENT-230: non-admin configure is rejected with the stored configuration unchanged) -->
7. Saving a secret without a server encryption key is rejected. <!-- @impl: src/lib/admin-configuration.ts::executeConfigurationTask --> <!-- @manual -->

**Constraints:**

- Removing a stored secret from the UI is not a v1 affordance (mirrors the browser-rendering token); re-registering with a new secret replaces it.
- This requirement covers provider credentials only; OAuth App scopes use the [default tiers](#req-github-317-additive-github-connection-and-scope-contract) or a [saved custom list](setup.md#req-setup-030-custom-integration-oauth-scopes).

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-BROWSER-007](browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token), [CON-GH-001](constraints.md#con-gh-001-github-token-encrypted-at-rest-and-never-returned-to-the-browser)

**Verification:** Automated: [setup/handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [setup-enterprise-groups.test.ts](../../src/__tests__/routes/setup-enterprise-groups.test.ts), [admin-configuration-runs.test.ts](../../src/__tests__/routes/admin-configuration-runs.test.ts); Manual: [GitHub provider credential acceptance](../../documentation/lanes/configuration.md#github-provider-credential-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-318: Runtime selection of the Setup GitHub provider

**Intent:** Resolve the active provider from admin-saved credentials before environment fallback in every deployment mode.

**Applies To:** Admin

**Acceptance Criteria:**

1. The active provider is resolved from the Setup KV values, decrypting the secret, before any env-var fallback; KV-first precedence follows [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage) AC5. <!-- @impl: src/lib/github-token.ts::getProviderFromKv --> <!-- @test: src/__tests__/lib/github-token.test.ts (REQ-GITHUB-318 AC1: encrypted Setup credentials take precedence over deployment credentials) -->
2. An unusable saved secret permits deployment fallback under [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage) AC5. A rejected KV read, including a JSON read of ciphertext without a key, stops resolution without fallback. <!-- @impl: src/lib/github-token.ts::getGithubProvider --> <!-- @impl: src/lib/kv-crypto.ts::readCredentialValue --> <!-- @test: src/__tests__/lib/github-token.test.ts (REQ-GITHUB-008 AC4: unreadable Setup ciphertext uses only an available environment provider (fallback=%s)) --> <!-- @test: src/__tests__/lib/github-token.test.ts (REQ-GITHUB-001 AC5: a non-string Setup secret uses the configured deployment fallback) --> <!-- @test: src/__tests__/lib/github-token.test.ts (REQ-GITHUB-008 AC4: encrypted Setup secret without a configured key propagates the KV JSON rejection without mutation) --> <!-- @manual: documentation/lanes/configuration.md#github-provider-credential-acceptance -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-GITHUB-008](#req-github-008-enterprise-github-provider-configuration-via-setup)

**Verification:** Automated: [github-token.test.ts](../../src/__tests__/lib/github-token.test.ts); Manual: [GitHub provider credential acceptance](../../documentation/lanes/configuration.md#github-provider-credential-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-009: GitHub repository list viewport and empty states

**Intent:** Repository lists stay searchable and scrollable without hiding fetched repositories.

**Applies To:** User

**Acceptance Criteria:**

1. A connected account with zero repositories shows the repository-panel empty state. <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: shows the no-repositories empty state only when the account has no repos) -->
2. Search with no matching repositories shows the search-empty state. <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: keeps search-empty results distinct from the no-repositories empty state) -->
3. The repo list renders every fetched repository inside a scroll container. <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: renders every repo inside the scroll container (the row cap is a CSS viewport, not truncation)) -->
4. The repository list sizes to content up to the [browser viewport cap](#req-github-012-responsive-github-and-storage-panel-allocation) and scrolls the overflow without truncating results. <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance --> <!-- @impl: web-ui/src/styles/github-panel.css::.github-repo-rows --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard -->
5. Missing or rejected GitHub credentials offer the existing connection flow instead of retrying the repository read. <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: rejected credentials offer reconnect instead of retry) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: a missing list credential offers Connect GitHub) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: a rejected continuation asks for reconnection instead of paging again) -->
6. A temporary first-page failure explains the error and offers first-page retry. A continuation failure retains loaded rows; that page is retried only when explicitly requested with an unfiltered list. <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList --> <!-- @impl: web-ui/src/stores/github.ts::loadMore --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: a temporary list failure can be retried) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: a failed append retains rows and permits same-page retry only after clearing search) --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-009: continuation retry cannot fetch under a nonblank search) -->
7. When the end of the visible unfiltered list is in reach, append the next available page without a Load more button or scroll reset, even if the list already fits. <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009 AC7: appends at the visible list end without Load more) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009 AC7: a queued intersection cannot page after flipping to Storage) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->

**Constraints:**

- The list never truncates fetched repos; its height is an adaptive viewport set by the split allocation, not a data limit; The pixel allocation is flex/CSS, not unit-asserted in jsdom; rendered layout is checked manually.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [GitHubPanel.test.tsx](../../web-ui/src/__tests__/components/GitHubPanel.test.tsx), [GitHub store](../../web-ui/src/__tests__/stores/github.test.ts); Manual: [GitHub panel geometry](../../documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance)

**Status:** Implemented

---

<a id="req-github-329-recent-update-label-in-repository-browser"></a>

### REQ-GITHUB-329: Repository browser row metadata

**Intent:** Let users open or clone a repository from one compact browser row without extra metadata requests.

**Applies To:** User

**Acceptance Criteria:**

1. Each GitHub Browser row keeps the branch icon, repository link and actionable visibility on one 44 px line without subtitle, timestamp or clone icon. If size is absent, show visibility alone without a separator. <!-- @impl: web-ui/src/components/github/RepoRow.tsx::RepoRow --> <!-- @impl: web-ui/src/styles/github-panel.css::.github-repo-row = min-height: 44px --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @test: web-ui/src/__tests__/components/RepoRow.test.tsx (REQ-GITHUB-329 AC1: omits the update age and keeps visibility actionable without a size or separator) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-329: private rows show the repository name and clone metadata without an age) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
2. Present `visibility | size` as one keyboard-accessible [clone control](#req-github-004-clone-a-repository-into-a-session). Preserve reported zero (`0 B`), use 1024-based units and describe the metadata accessibly without reading the separator. <!-- @impl: src/routes/github.ts::toRepoSummary --> <!-- @impl: web-ui/src/components/github/RepoRow.tsx::RepoRow --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-002: passes through only valid GitHub size in KB from the authenticated list page) --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-002: validates optional GitHub size without losing legacy or malformed-size rows) --> <!-- @test: web-ui/src/__tests__/components/RepoRow.test.tsx (REQ-GITHUB-329 AC2: shows visibility and %i KB as %s in the clone control) -->
3. Only when the repository name will not fit, replace its beginning with `...` and keep the suffix visible. Preserve the [full link identity](#req-github-002-github-panel-and-repository-listing). <!-- @impl: web-ui/src/styles/github-panel.css::.github-repo-name = text-overflow: ellipsis --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
4. Accent `private` and `internal` at rest; keep `public`, separators and sizes muted. <!-- @impl: web-ui/src/styles/github-panel.css::.github-repo-clone-btn --> <!-- @impl: web-ui/src/components/github/RepoRow.tsx::RepoRow --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) -->

**Constraints:**

- Follow the [shared row alignment](#req-github-323-responsive-vibe-dashboard-layout).
- [GitHub Latest](#req-github-327-vibe-repository-shortcuts) keeps its timestamps and actions.
- Use only the authenticated repository list’s optional nonnegative size in KB, never a repository tree request.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing)

**Verification:** Automated: [RepoRow](../../web-ui/src/__tests__/components/RepoRow.test.tsx), [GitHub panel](../../web-ui/src/__tests__/components/GitHubPanel.test.tsx), [GitHub routes](../../src/__tests__/routes/github.test.ts), [GitHub store](../../web-ui/src/__tests__/stores/github.test.ts), [Browser geometry](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Browser rows and picker](../../documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-010: Mobile GitHub and storage face switching

**Intent:** In Code, put GitHub first alongside Storage on larger screens, or switch between them in place on mobile.

**Applies To:** User

**Acceptance Criteria:**

1. In mobile Code, GitHub is the default Code browser face and the header flip control swaps to the R2 storage browser (and back) in place on the first tap whenever GitHub is enabled. <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @impl: web-ui/src/components/Dashboard.tsx::effectiveFace --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: flips GitHub <-> storage when enabled and the flip controls are used) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::endTap --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: switches on the first mobile tap without a browser-generated click) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: leaves scrolling and cancelled touches on the flip control alone) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-workspace-manual-acceptance -->
2. Flip controls appear only in the mobile layout. Desktop and tablet show both browsers without flip controls. <!-- @manual: documentation/lanes/terminal-and-ide.md#github-workspace-manual-acceptance --> <!-- @impl: web-ui/src/components/Dashboard.tsx::flipBrowsers --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: keeps both Code browsers without flip controls on %s) -->
3. If GitHub is disabled, R2 storage is the sole Code browser face. <!-- @impl: web-ui/src/components/Dashboard.tsx::effectiveFace --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: forces the storage face active when GitHub is disabled so the empty GitHub panel cannot cover R2) -->
4. In Code, when GitHub is enabled, the storage panel carries a matching header. The flip-back control appears only on mobile. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: defaults to the GitHub face and offers the storage back-button when GitHub is enabled) -->
5. In mobile Code, flipping either way moves keyboard focus to the incoming panel’s flip control. <!-- @impl: web-ui/src/components/Dashboard.tsx::flipTo --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: flips GitHub <-> storage when enabled and the flip controls are used) -->
6. When the layout narrows to one browser, keep the focused browser visible without moving focus from the overview. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: narrowing keeps the focused browser visible without taking overview focus) -->

**Constraints:**

- The flip transition honors `prefers-reduced-motion: reduce` with an instant CSS-only swap.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing), [REQ-GITHUB-007](#req-github-007-broaden-the-panel-gate-beyond-enterprise)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [GitHubPanel.test.tsx](../../web-ui/src/__tests__/components/GitHubPanel.test.tsx); Manual: [GitHub workspace acceptance](../../documentation/lanes/terminal-and-ide.md#github-workspace-manual-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-321: Vibe Dashboard browser disclosure

**Intent:** Keep one overview in both workspace modes. Only Code expands it with browsers.

**Applies To:** User

**Acceptance Criteria:**

1. Vibe offers neither browser to pointer, touch or keyboard users. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-321: Code appends browsers without replacing the shared overview on %s) -->
2. Code adds the browser band after the overview, with GitHub first when enabled. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
3. Returning to Vibe removes browser actions and focus targets without hiding the summaries. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-321: leaving Code restores browser focus without stealing overview focus or clearing search) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-321: leaving Code dismisses the browser %s portal) -->
4. GitHub Latest shows [repository shortcuts](#req-github-327-vibe-repository-shortcuts) instead of owned counts. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
5. GitHub Latest and GitHub Browser show the same 16px GitHub icon in the selected accent before the regular-weight uppercase login without `@`. Both links preserve the original login and open its profile in a new tab. <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-009: initial loading and timeout never imply an empty or disconnected account) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-321: GitHub Latest links the %s account without owned counts in either mode) --> <!-- @impl: web-ui/src/styles/dashboard.css::.stat-card__icon --> <!-- @impl: web-ui/src/styles/github-panel.css::.github-connected-login svg --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (connected login links out to the GitHub profile in a new tab) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) -->
6. Both modes keep Profile icon-only and the email inside its menu. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (shows the Profile email only at the top of the open Dashboard menu in %s) -->
7. Desktop and tablet provide no separate drawer or disclosure control. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->

**Constraints:** Switching workspace mode is the only way to expose the browsers from Vibe.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-012](#req-github-012-responsive-github-and-storage-panel-allocation)

**Verification:** Automated: [Dashboard component tests](../../web-ui/src/__tests__/components/Dashboard.test.tsx); Manual: [Dashboard acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-323: Responsive Vibe Dashboard layout

**Intent:** Fit the shared overview to the Pi workspace frame without crowding the summaries.

**Applies To:** User

**Acceptance Criteria:**

1. Desktop and tablet show the two Code browsers side by side below the overview. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
2. On mobile Code, only the active browser is visible and keyboard-reachable. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
3. On mobile Code, flipping moves focus to the destination flip control. <!-- @impl: web-ui/src/components/Dashboard.tsx::flipTo --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: flips GitHub <-> storage when enabled and the flip controls are used) -->
4. The borderless 44 px mobile flip control has visible keyboard focus and switches instantly with reduced motion. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
5. The borderless Dashboard aligns its logo and Settings icon with the centered card grid (up to 60rem), with an edge-to-edge panel on phones. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.dashboard-panel-wrapper --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
6. GitHub Latest and Storage Usage have matching dimensions, 1rem insets, 1.25rem heading-to-content gaps and 2.25rem row pitch below Recent Sessions. Allow 1.5rem between stacked sections and 0.75rem below titles. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-summaries = --summary-pitch: 2.25rem --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
7. Show the shuffling title at the GitHub Latest heading size, centered vertically on any uploaded icon. Without branding show CODEFLARE alone. <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-SETUP-034: shows the configured title and only an uploaded Dashboard icon) --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-panel-header .header-logo-text --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-323: renders the shuffling CODEFLARE title in uppercase) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->

**Constraints:**

- At the [deployment scale](setup.md#req-setup-037-workspace-ui-scale), use the deployment font (default JetBrains Mono) for 1rem semibold uppercase headings and 0.875rem regular names, values and tips. <!-- @impl: web-ui/src/index.css::html = font-size: 90% --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardHover) --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browser-heading --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->
- `#E8E8E8`: titles, names, profiles, buckets, Files/Folders/Storage/Transcript/Repos labels, and CPU/MEM/HDD labels and icons on stopped Dashboard and switcher cards. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card[data-status="stopped"] .stat-card__metric-label --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-container --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkInk) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->
- Preserve semantic indicators and contrasting accent-fill text. <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card.session-stat-card --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->
- `#BCBCBC`: values including stopped readings, counts, metadata, tips and guides. <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-container --> <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__details --> <!-- @impl: web-ui/src/styles/dashboard-card.css::.tips-card --> <!-- @impl: web-ui/src/styles/github-panel.css::.github-repo-clone-btn --> <!-- @impl: web-ui/src/styles/storage-browser.css::.storage-folder-totals --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkInk) -->
- Uppercase session, account and bucket titles. <!-- @impl: web-ui/src/styles/dashboard.css::.stat-card__title --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->
- Right-align [guides](agents.md#req-agent-300-dashboard-tip-rotation): two lines by default, 1rem insets, 1.25rem leading, no icon or gradient fill. <!-- @impl: web-ui/src/components/DashboardGuide.tsx::DashboardGuide --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-guide --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkGuide) -->
- All guides, including Storage Browser, fade the selected accent to gray across the border’s unclipped rightmost 53.2%. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-guide::before = 53.2% --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->
- Right-align browser metadata 1rem in, with 4 px gaps around `|`. <!-- @impl: web-ui/src/styles/github-panel.css::.github-repo-clone-btn = gap: 4px --> <!-- @impl: web-ui/src/styles/storage-browser.css::.storage-folder-totals = gap: 4px --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkMetadata) -->
- Fit metadata to its text so names use the remaining space, even in side-by-side tablet panels. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkCompactMetadata) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
- Keep 44px targets and visible keyboard focus. <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
- Hover shades whole browser rows, summary rows and selectable sessions 50% gray without cell shading or underlines. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-summaries --> <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__selector --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardHover) -->
- Preserve actions and noninteractive totals. <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->
- [REQ-GITHUB-338](#req-github-338-storage-navigation-in-code) owns Storage control visibility.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-321](#req-github-321-vibe-dashboard-browser-disclosure)

**Verification:** Automated: [Dashboard geometry and hover](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Dashboard component tests](../../web-ui/src/__tests__/components/Dashboard.test.tsx); Manual: [Hover](../../documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance), [Dashboard acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance), [Guides](../../documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance), [Browser metadata](../../documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance)

**Status:** Implemented

---

<a id="req-github-338-storage-navigation-in-the-vibe-drawer"></a>

### REQ-GITHUB-338: Storage navigation in Code

**Intent:** Keep Storage actions and nested folder navigation usable in the Code browser band.

**Applies To:** User

**Acceptance Criteria:**

1. In the desktop or tablet Code browser, all Storage toolbar controls are fully visible. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browsers --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStorageBrowserControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->
2. In the desktop or tablet Code browser, a current folder name that fits the rail is fully visible at its scroll end. <!-- @impl: web-ui/src/styles/storage-browser.css::.storage-breadcrumbs --> <!-- @impl: web-ui/src/components/storage/StorageBreadcrumbs.tsx::StorageBreadcrumbs --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStorageBrowserControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->
3. In the desktop or tablet Code browser, users can scroll the breadcrumb rail when a folder name exceeds its width. <!-- @impl: web-ui/src/styles/storage-browser.css::.storage-breadcrumbs --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStorageBrowserControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->

**Constraints:** Preserve the independent in-session Storage panel.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-323](#req-github-323-responsive-vibe-dashboard-layout), [REQ-STOR-261](storage.md#req-stor-261-storage-breadcrumb-navigation)

**Verification:** Manual: [Narrow-tablet and nested-folder checks](../../documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-334: Recent Sessions in the Vibe summary

**Intent:** Keep session cards usable without letting a long list dominate the Dashboard.

**Applies To:** User

**Acceptance Criteria:**

1. In both modes, grow a scrollable list above the summaries. Above 640 CSS px with side-by-side summaries, show up to four cards in two columns in reading order. Otherwise show up to three in one column. Preview 42 px of any next row. <!-- @impl: web-ui/src/styles/session-stat-card.css::.dashboard-session-list:has( = grid-template-columns: repeat(2, minmax(0, 1fr)); --> <!-- @impl: web-ui/src/lib/session-presentation.ts::fitRecentSessions --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-session-list --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->
2. Omit the scroll hint at all card counts and widths, in both modes with tips on or off. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-334: no scroll hint; only overflow adds a keyboard stop in %s) -->
3. Fit the frame to existing cards. In paired layouts, align a lone card with the left summary without outlining an empty cell. Start the third card on the left. <!-- @impl: web-ui/src/styles/session-stat-card.css::.dashboard-session-frame:has(.dashboard-session-list = inline-size: calc((100% - var(--summary-gap, 1rem)) / 2); --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-session-frame --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
4. Center both Dashboard modes on desktop and tablet; on phones, center header and sections together within safe areas when they fit, otherwise top-align the header and allow scrolling to the last item. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.dashboard-panel-wrapper --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
5. Omit the session section when empty. Keep the launcher and place both available summaries side by side at desktop width. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-334: zero sessions omit the track without hiding launch, tips or populated summaries in %s) -->
6. Keep the selected action accent with contrasting text and controls while running and through consolidation and shutdown. Remove the fill once stopped with no active shutdown phase. <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card.session-stat-card --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->
7. List running sessions first by earliest start, then other sessions by most recent activity, including a restart newer than the previous stop. <!-- @impl: web-ui/src/lib/session-presentation.ts::orderedSessionCards --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-334: running cards lead by start, then remaining cards by latest activity) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-SESSION-243: uses start order for live work and recent activity for the rest) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->

**Constraints:**

- Within the existing row pitch, use a 3 px dark strip between consecutive accented rows (including consolidation and shutdown) and ordinary dividers elsewhere. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card::before --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkDivider) -->
- On every fill, including yellow, show dark-rimmed green for ACTIVE, blue for IDLE and amber for active shutdown. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkSessionCard) --> <!-- @impl: web-ui/src/lib/session-presentation.ts::sessionCardIndicator --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->
- Only actual list overflow adds a keyboard scroll stop. <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-334: no scroll hint; only overflow adds a keyboard stop in %s) -->
- At desktop reference size, show two contiguous 7.75rem rows of ordinary cards before the preview. <!-- @impl: web-ui/src/styles/session-stat-card.css::.stat-card.session-stat-card = min-block-size: 7.75rem -->
- Tips stay above the scrolling cards without changing how many sessions are previewed. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
- Keep the final card reachable by scrolling. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance -->
- Allow taller rows for wrapped content.
- Preserve lifecycle actions.
- Keep inactive card backgrounds clear.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-323](#req-github-323-responsive-vibe-dashboard-layout)

**Verification:** Manual: [Recent Sessions acceptance](../../documentation/lanes/terminal-and-ide.md#recent-sessions-acceptance)

**Status:** Implemented

---

<a id="req-github-331-vibe-drawer-motion"></a>

### REQ-GITHUB-331: Dashboard launcher across modes

**Intent:** Keep the Dashboard launcher readable and steady when switching workspace modes.

**Applies To:** User

**Acceptance Criteria:**

1. At the top, [switching modes](#req-github-321-vibe-dashboard-browser-disclosure) keeps the launcher in place except for [phone recentering](#req-github-334-recent-sessions-in-the-vibe-summary). <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
2. When [tips](agents.md#req-agent-300-dashboard-tip-rotation) are on, place the 4rem strip 12 px above New Session on phones. Above 640 CSS px, center the 3.125rem strip vertically to the left of the button with a 1rem gap. Reserve room for two lines at intermediate widths. <!-- @impl: web-ui/src/styles/dashboard-card.css::.tips-card = min-height: max(44px, 3.125rem) --> <!-- @impl: web-ui/src/styles/dashboard-card.css::.tips-card = min-height: max(44px, 4rem) --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-launch = gap: var(--space-4) --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-launch = gap: 12px --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
3. The launcher uses white ink on deep blue by default and contrasting black or white ink on custom fills (at least 4.5:1). <!-- @impl: web-ui/src/lib/settings.ts::applyAccentColor --> <!-- @test: web-ui/src/__tests__/lib/settings.test.ts (keeps the Dashboard launch action readable for %s and restores the theme on reset) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
4. Use one line when the measured final tip fits at the current width and text scale, otherwise balance two lines. <!-- @impl: web-ui/src/lib/tip-layout.ts::fitTip --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (keeps fitting tips on one line and balances overflow by final glyph widths) --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (fits a narrow or enlarged tip in two complete lines without dropping glyphs) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
5. Vertically center the New Session capitals. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-label --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
6. The overview starts 1.5rem below the launcher. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-shared = gap: var(--dashboard-section-gap) --> <!-- @impl: web-ui/src/styles/design-tokens.css::--dashboard-section-gap = var(--space-6) --> <!-- @impl: web-ui/src/styles/design-tokens.css::--space-6 = 1.5rem --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
7. In Code the 90%-opaque picker wraps descriptions and scrolls the choices within the Dashboard. It opens as a phone bottom sheet or aligns to the launcher’s right edge where space allows. <!-- @impl: web-ui/src/lib/overlay-position.ts::createOverlayPosition --> <!-- @test: web-ui/src/__tests__/components/CreateSessionDialog.test.tsx (closes the phone sheet at 640px without launching an agent) --> <!-- @impl: web-ui/src/components/CreateSessionDialog.tsx::CreateSessionDialog --> <!-- @test: web-ui/src/__tests__/components/CreateSessionDialog.test.tsx (opens wider than the compact launcher and tracks its lower right edge without losing focus or selecting) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->

**Constraints:**

- The button is at least 3.125rem tall (minimum 44px), full-width on phones and 10.125rem wide on tablets and desktops. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-btn:not(.dashboard-recovery-btn) = min-height: max(44px, 3.125rem) --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-btn:not(.dashboard-recovery-btn) = width: 10.125rem --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
- Hiding tips keeps New Session available without reserving space for the strip. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-331: one preference controls the strip and all five guides without hiding actions) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
- Reduced motion skips the transition. <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
- Render `+ NEW SESSION` and all replacement labels in uppercase without changing accessible names. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-btn:not(.dashboard-recovery-btn) = text-transform: uppercase --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkLaunchLabels) -->
- New Session never underlines on hover and retains a visible keyboard focus outline. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-btn --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardHover) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance -->
- Flank the tip with a 19 px outline bulb and an 18 px multiple-circle outline, without a heading or chevron. <!-- @impl: web-ui/src/components/TipsRotator.tsx::TipsRotator --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (REQ-AGENT-300: one Next tip button describes the current tip between the bulb and circles) -->
- Use the regular 0.875rem deployment font on 1.25rem lines, inset 46 px from the left and clear of both icons. <!-- @impl: web-ui/src/styles/dashboard-card.css::.tips-card --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkLaunch) -->
- Keep shuffled glyphs in their final slots without clipping or a third line. <!-- @impl: web-ui/src/components/TipsRotator.tsx::RotatingText --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->
- Keep the launcher and overview stationary during tip rotation. <!-- @impl: web-ui/src/styles/dashboard-card.css::.dashboard-card__content --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->
- Target 80–100% of the reserved text measure, not the outer strip width. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkRotation) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->

**Priority:** P2

**Dependencies:** [REQ-GITHUB-323](#req-github-323-responsive-vibe-dashboard-layout)

**Verification:** Automated: [Dashboard geometry](../../scripts/ci/smoke-pi-web-system-rows.mjs), [agent picker](../../web-ui/src/__tests__/components/CreateSessionDialog.test.tsx), [Dashboard preference](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Tip layout](../../web-ui/src/__tests__/components/TipsRotator.test.tsx), [Launch contrast](../../web-ui/src/__tests__/lib/settings.test.ts); Manual: [Dashboard acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance), [Launcher presentation](../../documentation/lanes/terminal-and-ide.md#unified-dashboard-acceptance), [Strip and rotation](../../documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-324: Dashboard repository loading during GitHub token renewal

**Intent:** Return only account-matched counts without competing with repository renewal.

**Applies To:** User

**Acceptance Criteria:**

1. When a GitHub App or OAuth App grant needs renewal, optional owned counts report unavailable without starting an exchange; a repository request can renew the grant and later counts can use it. <!-- @impl: src/lib/github-token.ts::readGithubProfileGrant --> <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-324: counts do not renew an expiring grant; repositories can renew it (%s)) -->
2. The counts endpoint reports only the matching account’s totals, omitting unavailable private and total counts. <!-- @impl: src/routes/github.ts::app --> <!-- @test: src/__tests__/routes/github.test.ts (returns only account-owned totals from the authenticated profile) --> <!-- @test: src/__tests__/routes/github.test.ts (returns public counts without inventing private totals for GitHub App profiles) -->

**Constraints:** Optional counts never use a grant that needs renewal.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage)

**Verification:** Automated: [GitHub route tests](../../src/__tests__/routes/github.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-325: Mobile Vibe browser disclosure gestures

**Intent:** Keep ordinary touch navigation available without opening any browser in Vibe.

**Applies To:** User

**Acceptance Criteria:**

1. Vibe has no mobile browser-opening chevron. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
2. Edge pulls do not open browsers or intercept scrolling in Vibe. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-325: mobile Vibe leaves edge swipes and wheel scrolling to the page) -->

**Constraints:** Ordinary scroll and horizontal or multi-touch gestures must not toggle the browsers.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-321](#req-github-321-vibe-dashboard-browser-disclosure)

**Verification:** Manual: [Dashboard acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-012: Responsive GitHub and storage panel allocation

**Intent:** Size each Code browser to its own contents with a bounded scrollable list.

**Applies To:** User

**Acceptance Criteria:**

1. On desktop and tablet, both Code browsers align at the top and each list grows independently up to 264 CSS px. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browsers --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->
2. In Code, use one browser face with a flip control on mobile. Desktop and tablet stay in split mode regardless of column height. Vibe follows [REQ-GITHUB-321](#req-github-321-vibe-dashboard-browser-disclosure). <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-010: keeps both Code browsers without flip controls on %s) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-002 AC5: flips one GitHub/storage face at a time on mobile) -->
3. In mobile Code, the active face fits its own contents up to 75% of viewport height, including its heading and controls. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browsers --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
4. Switching mobile faces uses the incoming content height without a fixed minimum or extra spacer. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browsers --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
5. The mobile cap tracks viewport height changes without requiring a face or content change. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browsers --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
6. The mobile browser follows the overview in normal scroll order. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browsers --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance -->
7. Overflow scrolls inside each list; short lists end at normal card padding. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-browsers --> <!-- @manual: documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyResponsiveDashboard) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-010](#req-github-010-mobile-github-and-storage-face-switching), [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing), [REQ-GITHUB-007](#req-github-007-broaden-the-panel-gate-beyond-enterprise)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx); Manual: [GitHub panel geometry acceptance](../../documentation/lanes/terminal-and-ide.md#github-panel-geometry-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-011: Mobile search disclosure with autofocus

<!-- Title retains "Mobile ..." for anchor stability; the disclosure now applies on
     EVERY breakpoint (desktop included), not only touch. -->

**Intent:** The GitHub panel's repository search is disclosed on demand on every breakpoint — hidden behind a magnify toggle so the repository list keeps its available-height viewport, revealed (and focused) on tap/click and hidden again on a second tap. The only touch-specific behaviour is scrolling the field above the on-screen keyboard once it opens.

**Applies To:** User

**Acceptance Criteria:**

1. On every breakpoint, the connected panel hides the search input by default and renders a magnify toggle to the left of the refresh control in the connected header. <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-011 AC1: on touch, hides the search input behind a magnify toggle placed left of refresh) -->
2. Tapping the magnify toggle reveals the search input and reflects the open state on the toggle. <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @impl: web-ui/src/components/github/RepoSearch.tsx::RepoSearch --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-011 AC2: tapping the toggle reveals the search input, focuses it, and reflects the open state) -->
3. Tapping the toggle again hides the search input. <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-011 AC3: tapping the toggle again hides the search and clears the active filter) -->
4. Desktop discloses the search the same way as touch — the magnify toggle renders and the search input stays hidden until the toggle is clicked (there is no always-on desktop search bar). <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-011 AC4: on desktop the search is ALSO disclosed behind the magnify toggle (consistent with touch)) -->
5. On a touch device, revealing the search scrolls the input above the on-screen keyboard once it opens, so the field stays visible while typing. <!-- @manual: GitHub workspace manual acceptance in documentation/lanes/terminal-and-ide.md; observe actual OS keyboard and field visibility on a touch device. --> <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @impl: web-ui/src/lib/mobile.ts::scrollFieldAboveKeyboard --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (scrollFieldAboveKeyboard / REQ-GITHUB-011 (reveal the touch search field above the on-screen keyboard)) -->
6. Opening search moves focus to the input, allowing the on-screen keyboard to open. <!-- @impl: web-ui/src/components/github/RepoSearch.tsx::RepoSearch --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-011 AC2: tapping the toggle reveals the search input, focuses it, and reflects the open state) -->
7. Closing search clears the active search filter. <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::GitHubPanel --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-011 AC3: tapping the toggle again hides the search and clears the active filter) -->

**Constraints:**

- Adapt list scrolling to available height per [REQ-GITHUB-009](#req-github-009-github-repository-list-viewport-and-empty-states) AC4, without a fixed complete-row cap.
- Revealed search stays visible and reachable; every fetched repository remains accessible by scrolling.
- Search filters only loaded pages. Clearing the query resumes [automatic continuation](#req-github-009-github-repository-list-viewport-and-empty-states), or restores [explicit same-page retry after a temporary append failure](#req-github-009-github-repository-list-viewport-and-empty-states) (AC6). This does not gate first-page refresh or retry. <!-- @impl: web-ui/src/stores/github.ts::filteredRepos --> <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-GITHUB-011: narrowing to a short match never pages until the filter is cleared) -->
- The on-screen keyboard opens.
- Touch detection uses `isTouchDevice()` (touch hardware + coarse pointer), the same gate as the rest of the mobile UI; capability is read once and never changes mid-session.
- Reuses the shared `IconButton` primitive (magnify face, `active` state); no new control primitive.

**Priority:** P2

**Dependencies:** [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing), [REQ-GITHUB-009](#req-github-009-github-repository-list-viewport-and-empty-states)

**Verification:** Automated: [GitHubPanel.test.tsx](../../web-ui/src/__tests__/components/GitHubPanel.test.tsx), [mobile.test.ts](../../web-ui/src/__tests__/lib/mobile.test.ts); Manual: [Touch search acceptance](../../documentation/lanes/terminal-and-ide.md#github-workspace-manual-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-013: Connected GitHub tokens grant gist access

**Intent:** All default OAuth App tiers request the `gist` capability required by GitHub CLI and agent workflows.

**Applies To:** User

**Acceptance Criteria:**

1. The OAuth App authorization redirect includes `gist` as a discrete scope for the minimal, recommended, and advanced connection tiers. <!-- @impl: src/lib/oauth-scopes.ts::githubScopeForTier --> <!-- @test: src/__tests__/routes/github.test.ts (REQ-GITHUB-013: requests gist access for every OAuth-App connection tier) -->

**Constraints:**

- The existing tier-specific repository, organization, workflow, and hook scopes remain unchanged; `read:user` applies to all tiers under [REQ-GITHUB-317](#req-github-317-additive-github-connection-and-scope-contract) AC5.
- GitHub App permissions remain fixed at registration and do not receive an OAuth `scope` parameter.
- Direct GitHub login remains an identity-only flow and does not own connection capabilities.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-001](#req-github-001-github-token-capture-and-storage), [REQ-GITHUB-007](#req-github-007-broaden-the-panel-gate-beyond-enterprise)

**Verification:** Automated: [github.test.ts](../../src/__tests__/routes/github.test.ts)

**Status:** Implemented

---

### REQ-GITHUB-327: Vibe repository shortcuts

**Intent:** Offer the three most recently active accessible repositories in both workspace modes.

**Applies To:** User

**Acceptance Criteria:**

1. Unless reconnect takes precedence, GitHub Latest shows up to three loaded accessible repositories newest first by valid last push, falling back to update time. The age uses the same timestamp. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: shows the three latest valid repository shortcuts with their relative ages and no Start Chat action) -->
2. A repository link opens that repository on GitHub without starting a session. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: shows the three latest valid repository shortcuts with their relative ages and no Start Chat action) -->
3. In Vibe with no eligible running Pi session, the age control creates a fresh Chat session with that repository selected for cloning. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-327: the age control starts a fresh Vibe session with the selected clone target) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
4. With an eligible Pi session in Vibe, or always in Code, the age control opens the existing mode-specific clone picker without starting a session. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: the age action offers live and new sessions and clones into the selected live session) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: Code age opens the browser picker with policy-allowed targets (%s)) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: cancels the %s age picker and drops stale choices on mode change) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: appending older repositories preserves the open picker and its return target) -->
5. Keyboard focus visibly outlines the repository age control. <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
6. Only a confirmed empty list shows **NOTHING TO SHOW.** and **GO BUILD SOMETHING.** on two lines. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: only a settled empty repository list shows both empty-state lines (%#)) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: retries an unavailable list after Dashboard return and restores both empty lines) -->
7. Hovering the name or age highlights the same full repository row, not an individual cell or the entire card. Keep their actions separate. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-summaries --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->

**Constraints:**

- An appended page that leaves the shortcuts unchanged preserves the open picker and its focus return target.
- Shortcuts reuse the loaded list without fetching repositories or inferring an owned count.
- The age control is labeled **Clone into a session**; a successful fresh shortcut clone checks out the default branch. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
- Links show only the repository name while using the owner-qualified name for the tooltip and accessible name. <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: shows the three latest valid repository shortcuts with their relative ages and no Start Chat action) -->
- Connected GitHub Latest keeps the Storage Usage card’s dimensions and styling for repository and empty states. <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->

**Priority:** P1

**Dependencies:** [REQ-GITHUB-321](#req-github-321-vibe-dashboard-browser-disclosure), [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session), [REQ-AGENT-275](agents.md#req-agent-275-classic-pi-chat-startup)

**Verification:** Automated: [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Dashboard and clone acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance)

**Status:** Implemented

---

<a id="req-github-335-quiet-vibe-github-details-refresh"></a>

### REQ-GITHUB-335: Quiet GitHub Latest refresh

**Intent:** Keep the GitHub card readable while its data refreshes after returning to Dashboard.

**Applies To:** User

**Acceptance Criteria:**

1. Returning to either mode keeps shortcuts or a confirmed empty result visible during a quiet refresh. <!-- @impl: web-ui/src/stores/github.ts::loadStatus --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-002 AC7: reuses fresh repositories and quietly refreshes stale results without clearing search) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-335: keeps cached shortcuts through refresh and transient failure in %s) -->
2. A transient refresh failure retains the last confirmed repositories for the same connection. <!-- @impl: web-ui/src/stores/github.ts::loadStatus --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-002 AC7: a failed background refresh leaves rows visible and does not retry on the next return) -->
3. Changing connections clears previous repositories and prevents stale reads from replacing new results. <!-- @impl: web-ui/src/stores/github.ts::loadStatus --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-002 AC7: preserves loaded pages until manual reload or account change) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-GITHUB-335: Latest shares pages with Code, ignores hidden continuation and clears stale account actions) -->
4. Credential rejection takes priority over cached shortcuts without deleting the stored connection. <!-- @impl: web-ui/src/stores/github.ts::loadStatus --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (surfaces a rejected credential during a quiet refresh after a successful list) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-332: shows reconnect over cached shortcuts after credential rejection in %s) -->
5. The first valid list displays without waiting for owned counts. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-321: GitHub Latest links the %s account without owned counts in either mode) -->

**Constraints:**

- Cache is in memory only.
- Repository list freshness follows [REQ-GITHUB-002](#req-github-002-github-panel-and-repository-listing).
- Initial loading and reconnection states remain available.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-327](#req-github-327-vibe-repository-shortcuts), [REQ-GITHUB-332](#req-github-332-vibe-repository-list-recovery)

**Verification:** Automated: [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [GitHub store](../../web-ui/src/__tests__/stores/github.test.ts); Manual: [Dashboard acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-332: Vibe repository list recovery

**Intent:** Explain list failures without presenting them as empty accounts.

**Applies To:** User

**Acceptance Criteria:**

1. With no shortcuts to show, a transient initial-list failure and its pending retries show **CONNECTION TO GITHUB** and **FAILED. RETRYING.** on two centered lines in the empty-card style. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: retries an unavailable list after Dashboard return and restores both empty lines) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
2. While the Dashboard is open, transient initial-list failures retry automatically. Explicit credential rejection skips timed retry. <!-- @test: web-ui/src/__tests__/stores/github.test.ts (does not offer automatic first-page retry for a rejected GitHub credential) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/stores/github.ts::retryInitialRepos --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: retries an unavailable list after Dashboard return and restores both empty lines) -->
3. A list response requiring reconnection offers the existing GitHub connection action and stops automatic list retry. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-332: offers reconnection instead of retrying a disconnected repository list) --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-332: preserves reconnect-required status without retrying the list) -->
4. A failed continuation retains already loaded pages. <!-- @impl: web-ui/src/stores/github.ts::loadMore --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (REQ-GITHUB-332: initial-page retry does not replace loaded pages after a failed continuation) -->
5. A connected card shows **CLICK HERE TO** and **RECONNECT GITHUB** on two centered black strips when the repository list reports credential rejection, or when another non-retryable list failure leaves no shortcuts to show. Activating it starts the existing connection flow. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/stores/github.ts::loadRepos --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-332: offers the existing reconnect flow for a non-retryable list failure) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-332: shows reconnect over cached shortcuts after credential rejection in %s) --> <!-- @test: web-ui/src/__tests__/stores/github.test.ts (surfaces a rejected credential during a quiet refresh after a successful list) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->
6. With no shortcuts to show, the card shows loading while the initial request is pending. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-327: retries an unavailable list after Dashboard return and restores both empty lines) -->
7. When status is disconnected or the list reports `NOT_CONNECTED`, GitHub Latest offers **NOT CONNECTED** and **CONNECT GITHUB** on two lines centered horizontally and vertically in the card space below any guide. Activating it starts the existing connection flow. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-332: offers the stock connection flow in GitHub Latest in %s) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance -->

**Constraints:** Never infer an empty account from a failed or pending request.

**Priority:** P1

**Dependencies:** [REQ-GITHUB-327](#req-github-327-vibe-repository-shortcuts)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [github.test.ts](../../web-ui/src/__tests__/stores/github.test.ts); Manual: [Dashboard and clone acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance)

**Status:** Implemented

---

### REQ-GITHUB-330: Workspace mode clone destinations

**Intent:** Offer clone destinations that match the active workspace mode.

**Applies To:** User

**Acceptance Criteria:**

1. The Vibe shortcut offers only compatible running Pi sessions. <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance --> <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (Vibe offers only Pi destinations and never retries a non-Pi Code clone) -->
2. The Vibe picker offers exactly one new Pi destination only when the authenticated profile enables Pi. <!-- @impl: web-ui/src/components/github/ClonePickerNewSession.tsx::ClonePickerNewSession --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (Vibe offers only Pi destinations and never retries a non-Pi Code clone) --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (offers no new Vibe destination when the profile excludes Pi) -->
3. Code retains the authenticated profile’s enabled-agent choices for a new clone. <!-- @impl: web-ui/src/components/github/ClonePickerNewSession.tsx::agentOptions --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (renders only the wizard-activated agents delivered by /api/user in enterprise mode) -->
4. A failed or cancelled Vibe clone that returns to Dashboard restores the Dashboard URL only if it still owns the current route. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (navigates to the new Vibe clone from the %s picker (%s)) -->
5. Selecting the new Vibe destination starts the clone in Chat at its session URL. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (navigates to the new Vibe clone from the %s picker (%s)) --> <!-- @test: web-ui/src/__tests__/components/GitHubCloneFlow.test.tsx (Vibe creates and starts a Pi Chat clone without choosing an agent) -->

**Constraints:** Saved launch recovery follows [REQ-GITHUB-322](#req-github-322-clone-launch-recovery).

**Priority:** P1

**Dependencies:** [REQ-GITHUB-004](#req-github-004-clone-a-repository-into-a-session)

**Verification:** Automated: [ClonePicker](../../web-ui/src/__tests__/components/ClonePicker.test.tsx), [GitHub clone flow](../../web-ui/src/__tests__/components/GitHubCloneFlow.test.tsx), [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Dashboard acceptance](../../documentation/lanes/terminal-and-ide.md#vibe-drawer-acceptance)

**Status:** Implemented

---
